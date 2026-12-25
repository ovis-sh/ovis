package tunnel

import (
	"context"
	"net"
	"net/netip"
	"time"

	"github.com/tailscale/tailcat"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/tsaddr"
	"tailscale.com/types/logger"
)

// Way is a phone's tunnel to one PC. It is never mended: whoever doubts it closes it and dials again with the same
// secret, so there is no half-dead state to know about.
type Way struct{ client *tailcat.Client }

func Dial(address string, mine Secret) (*Way, error) {
	if _, err := tailcat.ParseAddr(tailcat.Addr(address)); err != nil {
		return nil, err
	}
	return &Way{&tailcat.Client{Server: tailcat.Addr(address), Key: mine.private(), Logf: logger.Discard}}, nil
}

// Reach returns when the PC has answered through the relay.
func (w *Way) Reach(ctx context.Context) error {
	_, err := w.client.Ping(ctx)
	return err
}

func (w *Way) Open(ctx context.Context) (net.Conn, error) { return w.client.DialTCPPort(ctx, port) }

// Heard counts the bytes that have come from the PC, also the small ones that only say "got it". It grows as long as the
// PC is there and something is on its way in either direction. Only after Reach.
func (w *Way) Heard() (n int64) {
	var all ipnstate.StatusBuilder
	all.WantPeers = true
	inside(w.client).Engine.Get().UpdateStatus(&all)
	for _, peer := range all.Status().Peer {
		n += peer.RxBytes
	}
	return n
}

// Path says how the packets go ("relay", "lan", "tailscale", "internet") and how long there and back takes. Asking also
// makes both ends look for a direct way.
func (w *Way) Path(ctx context.Context) (string, time.Duration, error) {
	r, err := w.client.DiscoPing(ctx)
	if err != nil {
		return "", 0, err
	}
	at, _ := netip.ParseAddrPort(r.Endpoint)
	return kind(at.Addr().Unmap()), time.Duration(r.LatencySeconds * float64(time.Second)), nil
}

func kind(a netip.Addr) string {
	switch {
	case !a.IsValid():
		return "relay"
	case tsaddr.IsTailscaleIP(a):
		return "tailscale"
	case a.IsPrivate(), a.IsLinkLocalUnicast(), a.IsLoopback():
		return "lan"
	}
	return "internet"
}

func (w *Way) Close() { w.client.Close() }
