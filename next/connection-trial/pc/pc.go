// Package pc is the PC's half of the connection trial. It offers one local address (or a built-in test page's
// answers) through a Tailcat tunnel, to phones that scanned this PC's code and to nobody else.
package pc

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tailscale/tailcat"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

const (
	pairingTime  = 10 * time.Minute // how long a shown code can be used
	pairingTries = 5                // wrong secrets before the code dies
)

type device struct {
	Key   key.NodePublic
	Name  string
	Added time.Time
}

// saved is what has to outlive a restart: the address in a scanned code stays good only with the same key, pre-shared
// key and relay.
type saved struct {
	Key     key.NodePrivate
	PSK     tailcat.PresharedKey
	Region  *tailcfg.DERPRegion
	Devices []device
}

type Options struct {
	Dir     string              // where the key, the paired phones and the answers are kept
	Target  string              // "127.0.0.1:7317": the one local address offered; "" offers only the trial's own answers
	Region  *tailcfg.DERPRegion // relay to use; nil picks the nearest of Tailscale's
	Verbose bool
}

type PC struct {
	opt   Options
	proxy *httputil.ReverseProxy
	stop  context.CancelFunc

	mu          sync.Mutex
	server      *tailcat.Server
	saved       saved
	secret      string // of the code on the screen, "" when there is none
	secretUntil time.Time
	triesLeft   int
	receipts    map[string]Receipt
	answers     *os.File
}

// Receipt says that an answer arrived. The same answer sent again gets the first receipt again.
type Receipt struct {
	ID     string
	Choice string
	Device string
	At     time.Time
	Again  bool `json:",omitempty"`
}

func Start(ctx context.Context, opt Options) (*PC, error) {
	p := &PC{opt: opt, receipts: map[string]Receipt{}}
	if err := os.MkdirAll(opt.Dir, 0o700); err != nil {
		return nil, err
	}
	if err := p.load(ctx); err != nil {
		return nil, err
	}
	if opt.Target != "" {
		p.proxy = httputil.NewSingleHostReverseProxy(&url.URL{Scheme: "http", Host: opt.Target})
	}
	if err := p.open(ctx); err != nil {
		return nil, err
	}
	ctx, p.stop = context.WithCancel(context.Background())
	go p.reopenAfterSleep(ctx)
	return p, nil
}

// open puts the PC on its relay. The address stays the same, because key and relay do.
func (p *PC) open(ctx context.Context) error {
	logf := logger.Discard
	if p.opt.Verbose {
		logf = func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }
	}
	server := &tailcat.Server{
		Key: p.saved.Key, PresharedKey: p.saved.PSK, Region: p.saved.Region,
		AllowClient: p.allow, Logf: logf,
	}
	ln, err := server.Listen(ctx, "tcp", ":80")
	if err != nil {
		return err
	}
	web := &http.Server{
		Handler: http.HandlerFunc(p.serve),
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			k, _ := server.PeerKey(c.RemoteAddr()) // WireGuard proved this key; nothing a phone sends can change it
			return context.WithValue(ctx, deviceKey{}, k)
		},
	}
	go web.Serve(ln)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.server = server
	return nil
}

// reopenAfterSleep makes a new tunnel when the PC was asleep. Its connection to the relay is dead by then, and Tailcat
// finds out only when the relay has been silent for two minutes: it looks for sleep itself, but acts on it only after
// ten minutes of it.
func (p *PC) reopenAfterSleep(ctx context.Context) {
	for last := time.Now().Round(0); ; { // Round(0): the clock on the wall, which goes on while the PC sleeps
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
		now := time.Now().Round(0)
		slept := now.Sub(last) > 5*time.Second
		last = now
		if !slept {
			continue
		}
		p.tunnel().Close()
		if err := p.open(ctx); err != nil {
			fmt.Fprintln(os.Stderr, "opening the tunnel again:", err)
			last = time.Time{} // once more in a second
		}
	}
}

func (p *PC) tunnel() *tailcat.Server {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.server
}

type deviceKey struct{}

func (p *PC) Close() {
	p.stop()
	p.tunnel().Close()
}

func (p *PC) load(ctx context.Context) error {
	b, err := os.ReadFile(filepath.Join(p.opt.Dir, "pc.json"))
	switch {
	case errors.Is(err, os.ErrNotExist):
		p.saved = saved{Key: key.NewNode(), PSK: tailcat.NewPresharedKey()}
	case err != nil:
		return err
	default:
		if err := json.Unmarshal(b, &p.saved); err != nil {
			return fmt.Errorf("pc.json is damaged, nobody is let in: %w", err)
		}
	}
	if p.opt.Region != nil {
		p.saved.Region = p.opt.Region
	}
	if p.saved.Region == nil {
		info := tailcat.ConnInfo{RegionID: -1}
		if err := info.Expand(ctx, tailcat.ExpandForServer); err != nil {
			return fmt.Errorf("choosing a relay: %w", err)
		}
		p.saved.Region = info.Region[0]
	}
	if err := p.save(); err != nil {
		return err
	}
	name := filepath.Join(p.opt.Dir, "answers.jsonl")
	if f, err := os.Open(name); err == nil {
		for s := bufio.NewScanner(f); s.Scan(); {
			var r Receipt
			if json.Unmarshal(s.Bytes(), &r) == nil {
				p.receipts[r.ID] = r
			}
		}
		f.Close()
	}
	p.answers, err = os.OpenFile(name, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	return err
}

func (p *PC) save() error {
	b, err := json.MarshalIndent(p.saved, "", " ")
	if err != nil {
		return err
	}
	name := filepath.Join(p.opt.Dir, "pc.json")
	if err := os.WriteFile(name+".new", b, 0o600); err != nil {
		return err
	}
	return os.Rename(name+".new", name)
}

// Code opens the door for one new phone and returns what the phone has to scan.
func (p *PC) Code() string {
	b := make([]byte, 16)
	rand.Read(b)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.secret = base64.RawURLEncoding.EncodeToString(b)
	p.secretUntil = time.Now().Add(pairingTime)
	p.triesLeft = pairingTries
	return "ovis1." + string(p.server.TailcatAddr()) + "." + p.secret
}

func (p *PC) pairingOpenLocked() bool {
	return p.secret != "" && time.Now().Before(p.secretUntil) && p.triesLeft > 0
}

func (p *PC) pairedLocked(k key.NodePublic) *device {
	for i := range p.saved.Devices {
		if p.saved.Devices[i].Key == k {
			return &p.saved.Devices[i]
		}
	}
	return nil
}

func (p *PC) allow(k key.NodePublic) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.pairedLocked(k) != nil || p.pairingOpenLocked()
}

// Devices lists the paired phones as "name key".
func (p *PC) Devices() (out []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, d := range p.saved.Devices {
		out = append(out, d.Name+" "+d.Key.String())
	}
	return out
}

// Remove shuts a phone out, also in the middle of a connection.
func (p *PC) Remove(keyOrName string) bool {
	p.mu.Lock()
	i := slices.IndexFunc(p.saved.Devices, func(d device) bool { return d.Name == keyOrName || d.Key.String() == keyOrName })
	if i < 0 {
		p.mu.Unlock()
		return false
	}
	k := p.saved.Devices[i].Key
	p.saved.Devices = slices.Delete(p.saved.Devices, i, i+1)
	p.save()
	p.mu.Unlock()
	p.tunnel().DisconnectClient(k)
	return true
}

func (p *PC) serve(w http.ResponseWriter, r *http.Request) {
	k, _ := r.Context().Value(deviceKey{}).(key.NodePublic)
	if k.IsZero() {
		http.Error(w, "unknown device", http.StatusForbidden)
		return
	}
	if r.URL.Path == "/_trial/pair" {
		p.pair(w, r, k)
		return
	}
	// Asked on every request, so a removed phone is out at once even if its tunnel still stands.
	p.mu.Lock()
	d := p.pairedLocked(k)
	var name string
	if d != nil {
		name = d.Name
	}
	p.mu.Unlock()
	if d == nil {
		http.Error(w, "not paired", http.StatusForbidden)
		return
	}
	switch r.URL.Path {
	case "/_trial/hello":
		host, _ := os.Hostname()
		reply(w, map[string]any{"PC": host, "Now": time.Now()})
	case "/_trial/answer":
		p.answer(w, r, name)
	case "/_trial/log":
		// Read whole and written at once: a phone that sends a piece again must not mix it with the first one.
		b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err == nil {
			var f *os.File
			name := strings.NewReplacer("/", "_", "+", "-").Replace(k.ShortString()[1:6])
			if f, err = os.OpenFile(filepath.Join(p.opt.Dir, "phone-"+name+".jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				_, err = f.Write(b)
				f.Close()
			}
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	default:
		if p.proxy == nil {
			http.NotFound(w, r)
			return
		}
		r.Header.Set("Ovis-Device", k.String()) // replaces whatever the phone sent under this name
		p.proxy.ServeHTTP(w, r)
	}
}

func (p *PC) pair(w http.ResponseWriter, r *http.Request, k key.NodePublic) {
	var in struct{ Secret, Name string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.pairedLocked(k) != nil { // the reply to the first try was lost
		reply(w, "paired")
		return
	}
	if !p.pairingOpenLocked() {
		http.Error(w, "this code is used up", http.StatusForbidden)
		return
	}
	if subtle.ConstantTimeCompare([]byte(in.Secret), []byte(p.secret)) != 1 {
		p.triesLeft--
		http.Error(w, "wrong code", http.StatusForbidden)
		return
	}
	p.secret = "" // one code, one phone
	name := strings.Join(strings.Fields(in.Name), " ")
	p.saved.Devices = append(p.saved.Devices, device{Key: k, Name: name, Added: time.Now()})
	if err := p.save(); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	fmt.Printf("paired: %s\n", name)
	reply(w, "paired")
}

func (p *PC) answer(w http.ResponseWriter, r *http.Request, name string) {
	var in struct{ ID, Choice string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil || in.ID == "" {
		http.Error(w, "bad answer", http.StatusBadRequest)
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if old, ok := p.receipts[in.ID]; ok {
		old.Again = true
		reply(w, old)
		return
	}
	rec := Receipt{ID: in.ID, Choice: in.Choice, Device: name, At: time.Now()}
	b, _ := json.Marshal(rec)
	_, err := p.answers.Write(append(b, '\n'))
	if err == nil {
		err = p.answers.Sync()
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	p.receipts[in.ID] = rec
	reply(w, rec)
}

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
