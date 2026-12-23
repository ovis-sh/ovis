// Package test holds what the connection promises about who gets in and what arrives, over a relay started here.
package test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/tailscale/tailcat"
	"ovis.sh/connection-trial/pc"
	"ovis.sh/connection-trial/phone"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

type screen struct{}

func (screen) Show(string) {}

func relay(t *testing.T) *tailcfg.DERPRegion {
	return integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1").Regions[1]
}

func start(t *testing.T, dir string, region *tailcfg.DERPRegion, target string) *pc.PC {
	t.Helper()
	p, err := pc.Start(context.Background(), pc.Options{Dir: dir, Region: region, Target: target})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

func newPhone(t *testing.T, code string) *phone.Phone {
	t.Helper()
	p := phone.New(t.TempDir(), screen{})
	if problem := p.Scan(code, "phone"); problem != "" {
		t.Fatal(problem)
	}
	p.Resume()
	t.Cleanup(p.Pause)
	return p
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(15 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never: " + what)
		}
	}
}

func phase(p *phone.Phone, want string) func() bool {
	return func() bool {
		var s struct{ Phase string }
		json.Unmarshal([]byte(p.State()), &s)
		return s.Phase == want
	}
}

func TestACodeIsGoodForOnePhone(t *testing.T) {
	t.Parallel()
	p := start(t, t.TempDir(), relay(t), "")
	code := p.Code()
	first := newPhone(t, code)
	eventually(t, "the first phone connects", phase(first, "connected"))
	thief := newPhone(t, code)
	time.Sleep(3 * time.Second)
	if phase(thief, "connected")() || len(p.Devices()) != 1 {
		t.Fatal("a used code let a second phone in")
	}
}

func TestAKnownAddressWithoutTheSecretDoesNotPair(t *testing.T) {
	t.Parallel()
	p := start(t, t.TempDir(), relay(t), "")
	parts := strings.Split(p.Code(), ".")
	newPhone(t, parts[0]+"."+parts[1]+".wrong")
	time.Sleep(2 * time.Second)
	if len(p.Devices()) != 0 {
		t.Fatal("paired without the secret")
	}
}

func TestARemovedPhoneIsOutAtOnceAndStaysOut(t *testing.T) {
	t.Parallel()
	p := start(t, t.TempDir(), relay(t), "")
	ph := newPhone(t, p.Code())
	eventually(t, "connected", phase(ph, "connected"))
	p.Remove("phone")
	if ph.Answer("yes", 3) == "" {
		t.Fatal("a removed phone's answer was taken")
	}
	p.Code() // a new code for another phone does not bring the old one back
	time.Sleep(2 * time.Second)
	if len(p.Devices()) != 0 {
		t.Fatal("came back")
	}
}

func TestEveryAnswerArrivesOnceThroughARestart(t *testing.T) {
	t.Parallel()
	dir, region := t.TempDir(), relay(t)
	p := start(t, dir, region, "")
	ph := newPhone(t, p.Code())
	eventually(t, "connected", phase(ph, "connected"))
	for i := range 20 {
		ph.Send(fmt.Sprint(i))
		if i == 10 {
			p.Close()
			start(t, dir, region, "")
		}
	}
	eventually(t, "the outbox is empty", func() bool { return strings.Contains(ph.State(), `"Unsent":0`) })
	b, _ := os.ReadFile(dir + "/answers.jsonl")
	var got []string
	for l := range strings.Lines(string(b)) {
		var r pc.Receipt
		json.Unmarshal([]byte(l), &r)
		got = append(got, r.Choice)
	}
	if want := "0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19"; strings.Join(got, " ") != want {
		t.Fatalf("typed %v", got)
	}
}

// Ovis learns from the tunnel which phone is asking. Something the phone writes itself must not pass for that.
func TestThePCNamesTheDeviceAndNotThePhone(t *testing.T) {
	t.Parallel()
	seen := make(chan []string, 1)
	ovis := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen <- r.Header.Values("Ovis-Device") }))
	t.Cleanup(ovis.Close)
	p := start(t, t.TempDir(), relay(t), ovis.Listener.Addr().String())

	parts := strings.Split(p.Code(), ".")
	mine := key.NewNode()
	c := &tailcat.Client{Server: tailcat.Addr(parts[1]), Key: mine, Logf: logger.Discard}
	t.Cleanup(func() { c.Close() })
	web := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return c.DialTCPPort(ctx, 80) }}}
	do := func(path, body string) int {
		req, _ := http.NewRequest("POST", "http://pc"+path, strings.NewReader(body))
		req.Header.Set("Ovis-Device", "somebody else")
		res, err := web.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		return res.StatusCode
	}
	if got := do("/", ""); got != http.StatusForbidden {
		t.Fatalf("before pairing: %d", got)
	}
	if got := do("/_trial/pair", `{"Secret":"`+parts[2]+`","Name":"me"}`); got != http.StatusOK {
		t.Fatalf("pairing: %d", got)
	}
	do("/", "")
	if got := <-seen; len(got) != 1 || got[0] != mine.Public().String() {
		t.Fatalf("Ovis saw %v", got)
	}
}

// The button "a hundred times" runs for minutes. Leaving the app in the middle has to end it, not go on in the pocket.
func TestTheTrialEndsWhenTheAppLeavesTheScreen(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	p := start(t, dir, relay(t), "")
	ph := newPhone(t, p.Code())
	ended := make(chan struct{})
	go func() { ph.Trial(50); close(ended) }()
	time.Sleep(1500 * time.Millisecond)
	ph.Pause()
	select {
	case <-ended:
	case <-time.After(3 * time.Second):
		t.Fatal("the trial goes on")
	}
	time.Sleep(1500 * time.Millisecond)
	if s := ph.State(); !strings.Contains(s, `"Phase":"off"`) {
		t.Fatalf("still connected: %s", s)
	}
}
