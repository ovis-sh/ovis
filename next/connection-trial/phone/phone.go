// Package phone is the phone's half of the connection trial: scan once, connect, stay connected, send answers. It is
// built into the Android and the iPhone test app with gomobile, so its exported API has only strings, ints and one
// interface.
//
// There is one way to (re)connect: throw the tunnel away and build a new one with the same key. Opening the app, a
// changed network and a silent PC all take it, so there is no half-dead state to repair.
package phone

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"tailscale.com/types/key"
)

const (
	checkEvery  = 5 * time.Second // how often an open app asks the PC whether it is still there
	replyWithin = 4 * time.Second // a PC that takes longer over a standing tunnel is taken for gone
)

// attemptTimes is how long a first and a later attempt may take. A connection takes about eight round trips, so giving
// up after 4 s threw away every fourth good attempt on a slow network (300 ms more, 5 % loss each way).
var attemptTimes = []time.Duration{8 * time.Second, 12 * time.Second}

// Screen is the app's page. Show gets the whole state as JSON whenever it changes.
type Screen interface{ Show(state string) }

type outgoing struct {
	ID, Choice string
	Tapped     time.Time
	Sends      int
}

// saved outlives the app. Key is what the PC knows this phone by.
type saved struct {
	Key     key.NodePrivate
	Way     string // the first part of the code
	Address string // the second
	Secret  string `json:",omitempty"` // of a scanned code, until the PC took it
	Name    string
	PC      string
	Outbox  []outgoing
	LogSent int64
}

type Step struct {
	Name string
	Ms   int64
}

type state struct {
	Phase    string // "unpaired", "off", "connecting", "connected"
	PC       string
	Relay    string
	Path     string // "relay", "lan", "internet", "tailscale"
	Rtt      int64
	Steps    []Step
	Attempt  int
	Problem  string
	Unsent   int
	Trial    string
	Resumes  Numbers
	Answers  Numbers
	LastSent string
}

type Phone struct {
	dir    string
	screen Screen
	wake   chan struct{} // something for run to look at

	mu       sync.Mutex
	saved    saved
	state    state
	open     bool // the app is on the screen
	trial    bool // Trial is running
	pushing  int  // answers being sent from the lock screen
	reason   string
	needed   time.Time // since when a connection is wanted and missing
	drop     context.CancelFunc
	network  string
	resumes  []int64
	answered []int64
}

func New(dir string, screen Screen) *Phone {
	p := &Phone{dir: dir, screen: screen, wake: make(chan struct{}, 1)}
	b, err := os.ReadFile(filepath.Join(dir, "phone.json"))
	if err != nil || json.Unmarshal(b, &p.saved) != nil {
		p.saved = saved{Key: key.NewNode()}
		p.save()
	}
	p.readLog()
	p.state.Phase = "off"
	if p.saved.Address == "" {
		p.state.Phase = "unpaired"
	}
	go p.run()
	return p
}

// Scan takes a scanned code. It replaces the PC this phone knew.
func (p *Phone) Scan(code, name string) string {
	parts := strings.Split(strings.TrimSpace(code), ".")
	if len(parts) != 3 {
		return "not a code of this trial"
	}
	mine := key.NewNode()
	if _, err := newTunnel(parts[0], parts[1], mine); err != nil {
		return err.Error()
	}
	p.mu.Lock()
	p.saved = saved{Key: mine, Way: parts[0], Address: parts[1], Secret: parts[2], Name: name}
	p.save()
	p.needLocked("scan")
	p.mu.Unlock()
	p.show()
	return ""
}

func (p *Phone) Forget() {
	p.mu.Lock()
	p.saved = saved{Key: key.NewNode()}
	p.save()
	p.needLocked("forget")
	p.mu.Unlock()
	p.show()
}

// Resume says that the app came to the screen, Pause that it left it. Nothing stays connected in between.
func (p *Phone) Resume() {
	p.mu.Lock()
	p.open = true
	p.needLocked("resume")
	p.mu.Unlock()
	p.show()
}

func (p *Phone) Pause() {
	p.mu.Lock()
	p.trial = false // it must not go on connecting behind the person's back
	p.pauseLocked()
	p.mu.Unlock()
	p.Note("pause", "")
}

func (p *Phone) pauseLocked() {
	p.open = false
	if p.drop != nil && p.pushing == 0 {
		p.drop()
	}
}

// NetworkChanged says that the system moved to another network, named for the log ("wifi", "cellular").
func (p *Phone) NetworkChanged(name string) {
	p.mu.Lock()
	same := p.network == name || p.network == ""
	p.network = name
	if !same && name != "none" && (p.open || p.pushing > 0) {
		p.needLocked("network")
	}
	p.mu.Unlock()
	if !same {
		p.Note("network", name)
	}
}

// needLocked asks for a new tunnel.
func (p *Phone) needLocked(reason string) {
	p.reason, p.needed = reason, time.Now()
	if p.drop != nil {
		p.drop()
	}
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

// Send puts an answer into the outbox and returns at once. It stays there until the PC has confirmed it.
func (p *Phone) Send(choice string) string {
	id := rand.Text()
	p.mu.Lock()
	p.saved.Outbox = append(p.saved.Outbox, outgoing{ID: id, Choice: choice, Tapped: time.Now()})
	p.save()
	p.mu.Unlock()
	select {
	case p.wake <- struct{}{}:
	default:
	}
	p.show()
	return id
}

// Answer sends an answer with the app closed, as from a button on the lock screen: connect, send, wait for the PC to
// confirm, disconnect. It returns "" once confirmed. An answer that did not make it in time stays in the outbox.
func (p *Phone) Answer(choice string, seconds int) string {
	p.mu.Lock()
	p.pushing++
	if !p.open {
		p.needLocked("lock screen")
	}
	p.mu.Unlock()
	id := p.Send(choice)
	ok := p.wait(time.Duration(seconds)*time.Second, func() bool { return !p.unsentLocked(id) })
	p.mu.Lock()
	p.pushing--
	if p.pushing == 0 && !p.open && p.drop != nil {
		p.drop()
	}
	p.mu.Unlock()
	if !ok {
		return "not confirmed"
	}
	return ""
}

func (p *Phone) unsentLocked(id string) bool {
	for _, o := range p.saved.Outbox {
		if o.ID == id {
			return true
		}
	}
	return false
}

func (p *Phone) wait(limit time.Duration, done func() bool) bool {
	for end := time.Now().Add(limit); ; time.Sleep(20 * time.Millisecond) {
		p.mu.Lock()
		ok := done()
		p.mu.Unlock()
		if ok || time.Now().After(end) {
			return ok
		}
	}
}

// Trial closes and opens the connection so many times, with an answer each time, and measures. It ends early when the
// app leaves the screen.
func (p *Phone) Trial(times int) {
	p.mu.Lock()
	running := p.trial
	p.trial = true
	p.mu.Unlock()
	if running {
		return
	}
	for i := 1; i <= times; i++ {
		if !p.ifTrial(p.pauseLocked) {
			break
		}
		time.Sleep(time.Second)
		if !p.ifTrial(func() {
			p.state.Trial = fmt.Sprintf("%d / %d", i, times)
			p.open = true
			p.needLocked("trial")
		}) {
			break
		}
		p.show()
		id := p.Send("trial")
		p.wait(30*time.Second, func() bool { return !p.trial || !p.unsentLocked(id) })
	}
	p.mu.Lock()
	p.trial, p.state.Trial = false, ""
	p.mu.Unlock()
	p.show()
}

// ifTrial does something unless the app has left the screen since the trial began.
func (p *Phone) ifTrial(do func()) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.trial {
		do()
	}
	return p.trial
}

func (p *Phone) wantedLocked() bool {
	return p.saved.Address != "" && (p.open || p.pushing > 0)
}

func (p *Phone) run() {
	for attempt := 0; ; {
		p.mu.Lock()
		if !p.wantedLocked() {
			p.state.Phase, p.state.Path, attempt = "off", "", 0
			if p.saved.Address == "" {
				p.state = state{Phase: "unpaired"}
			}
			p.mu.Unlock()
			p.show()
			<-p.wake
			continue
		}
		ctx, cancel := context.WithCancel(context.Background())
		p.drop = cancel
		p.state.Phase, p.state.Path, p.state.Steps = "connecting", "", nil
		p.state.Attempt = attempt + 1
		reason, needed := p.reason, p.needed
		p.mu.Unlock()
		p.show()

		limit := attemptTimes[min(attempt, len(attemptTimes)-1)]
		err := p.connection(ctx, limit, attempt+1, reason, needed)
		dropped := ctx.Err() != nil // by the app or a new network, not by a fault
		cancel()

		p.mu.Lock()
		p.drop = nil
		connected := p.state.Phase == "connected"
		p.state.Problem = ""
		if !dropped {
			p.state.Problem = err.Error()
			if connected {
				p.reason, p.needed = "silence", time.Now()
			}
		}
		p.mu.Unlock()
		if !dropped {
			p.Note("lost", err.Error())
		}
		if dropped || connected {
			attempt = 0
			continue
		}
		attempt++
		select {
		case <-p.wake:
		case <-time.After(min(time.Duration(attempt)*300*time.Millisecond, 3*time.Second)):
		}
	}
}

// connection makes one tunnel, uses it until it fails or ctx ends, and says why it ended.
func (p *Phone) connection(ctx context.Context, limit time.Duration, attempt int, reason string, needed time.Time) error {
	p.mu.Lock()
	t, err := newTunnel(p.saved.Way, p.saved.Address, p.saved.Key)
	secret, name := p.saved.Secret, p.saved.Name
	p.mu.Unlock()
	if err != nil {
		return err
	}
	defer t.Close()
	web := &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return t.Dial(ctx) },
	}}
	defer web.CloseIdleConnections()

	first, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	begin := time.Now()
	if err := t.Reach(first); err != nil {
		return fmt.Errorf("the PC does not answer through the relay: %w", err)
	}
	p.step("relay", begin)
	if secret != "" {
		if err := post(first, web, "pair", map[string]string{"Secret": secret, "Name": name}, nil); err != nil {
			var refused refusal
			if errors.As(err, &refused) {
				p.Forget() // the code was used or is too old: scanning again is the only way on
			}
			return err
		}
		p.mu.Lock()
		p.saved.Secret = ""
		p.save()
		p.mu.Unlock()
		p.step("pair", begin)
	}
	var hello struct{ PC string }
	if err := get(first, web, "hello", &hello); err != nil {
		return fmt.Errorf("the tunnel does not come up: %w", err)
	}
	p.step("answer", begin)
	took := time.Since(needed).Milliseconds()
	p.mu.Lock()
	p.state.Phase, p.state.Path, p.state.PC, p.state.Relay = "connected", "relay", hello.PC, t.Relay()
	if p.saved.PC != hello.PC {
		p.saved.PC = hello.PC
		p.save()
	}
	if reason == "resume" || reason == "trial" {
		p.resumes = append(p.resumes, took)
	}
	steps := append([]Step(nil), p.state.Steps...)
	p.mu.Unlock()
	p.show()
	p.log(map[string]any{"Kind": "connected", "Reason": reason, "Ms": took, "Attempt": attempt, "Steps": steps})

	go p.watchPath(ctx, t, begin)
	check := time.NewTicker(checkEvery)
	defer check.Stop()
	for {
		if err := p.flush(ctx, web); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-p.wake:
		case <-check.C:
			reply, cancel := context.WithTimeout(ctx, replyWithin)
			err := get(reply, web, "hello", &hello)
			cancel()
			if err != nil {
				return fmt.Errorf("the PC went silent: %w", err)
			}
		}
	}
}

// flush sends what waits in the outbox. An answer leaves it only with the PC's receipt; the PC knows it by its ID, so
// sending it again after a lost receipt does no harm.
func (p *Phone) flush(ctx context.Context, web *http.Client) error {
	for {
		p.mu.Lock()
		if len(p.saved.Outbox) == 0 {
			p.mu.Unlock()
			return p.sendLog(ctx, web)
		}
		p.saved.Outbox[0].Sends++
		o := p.saved.Outbox[0]
		p.save()
		p.mu.Unlock()
		reply, cancel := context.WithTimeout(ctx, replyWithin)
		err := post(reply, web, "answer", map[string]string{"ID": o.ID, "Choice": o.Choice}, nil)
		cancel()
		if err != nil {
			return fmt.Errorf("no receipt: %w", err)
		}
		took := time.Since(o.Tapped).Milliseconds()
		p.mu.Lock()
		p.saved.Outbox = p.saved.Outbox[1:]
		p.save()
		p.answered = append(p.answered, took)
		p.state.LastSent = o.Choice
		p.mu.Unlock()
		p.show()
		p.log(map[string]any{"Kind": "answered", "ID": o.ID, "Choice": o.Choice, "Ms": took, "Sends": o.Sends})
	}
}

// watchPath keeps asking which way the packets go.
func (p *Phone) watchPath(ctx context.Context, t tunnel, begin time.Time) {
	last := "relay"
	for ctx.Err() == nil {
		ping, cancel := context.WithTimeout(ctx, 2*time.Second)
		path, rtt, err := t.Path(ping)
		cancel()
		if err == nil {
			p.mu.Lock()
			if ctx.Err() == nil {
				p.state.Path, p.state.Rtt = path, rtt.Milliseconds()
			}
			p.mu.Unlock()
			if path != last {
				p.step("direct", begin)
				p.log(map[string]any{"Kind": "path", "Path": path, "Ms": time.Since(begin).Milliseconds()})
				last = path
			}
			p.show()
		}
		pause := time.Second
		if last != "relay" || time.Since(begin) > 30*time.Second {
			pause = checkEvery
		}
		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}
	}
}

func (p *Phone) step(name string, begin time.Time) {
	p.mu.Lock()
	p.state.Steps = append(p.state.Steps, Step{name, time.Since(begin).Milliseconds()})
	p.mu.Unlock()
	p.show()
}

// refusal is an answer the PC gave on purpose, unlike a failed connection.
type refusal string

func (r refusal) Error() string { return string(r) }

func get(ctx context.Context, web *http.Client, path string, out any) error {
	return call(ctx, web, "GET", path, nil, out)
}

func post(ctx context.Context, web *http.Client, path string, in, out any) error {
	b, _ := json.Marshal(in)
	return call(ctx, web, "POST", path, b, out)
}

func call(ctx context.Context, web *http.Client, method, path string, body []byte, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://pc/_trial/"+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	res, err := web.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK {
		return refusal(strings.TrimSpace(string(b)))
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(b, out)
}

// save needs p.mu, or a Phone nobody else has yet.
func (p *Phone) save() {
	b, _ := json.Marshal(p.saved)
	name := filepath.Join(p.dir, "phone.json")
	if os.WriteFile(name+".new", b, 0o600) == nil {
		os.Rename(name+".new", name)
	}
}

func (p *Phone) show() { p.screen.Show(p.State()) }

// State is what Show gets.
func (p *Phone) State() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.state
	if s.PC == "" {
		s.PC = p.saved.PC
	}
	s.Unsent = len(p.saved.Outbox)
	s.Resumes, s.Answers = numbers(p.resumes), numbers(p.answered)
	b, _ := json.Marshal(s)
	return string(b)
}
