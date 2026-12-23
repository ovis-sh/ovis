package phone

import (
	"context"
	"encoding/base64"
	"errors"
	"net"
	"net/netip"
	"time"

	"github.com/tailscale/tailcat"
	"ovis.sh/connection-trial/iroh"
	"tailscale.com/net/tsaddr"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

// tunnel is one connection to the PC: over Tailcat for codes that begin with ovis1, over iroh for ovis2.
type tunnel interface {
	Reach(ctx context.Context) error // until the PC has answered through the relay
	Dial(ctx context.Context) (net.Conn, error)
	Path(ctx context.Context) (string, time.Duration, error) // which way the packets go, and the round trip
	Relay() string
	Close() error
}

var errDamaged = errors.New("damaged code")

func newTunnel(way, address string, mine key.NodePrivate) (tunnel, error) {
	switch way {
	case "ovis1":
		if _, err := tailcat.ParseAddr(tailcat.Addr(address)); err != nil {
			return nil, errDamaged
		}
		return overTailcat{&tailcat.Client{Server: tailcat.Addr(address), Key: mine, Logf: logger.Discard}}, nil
	case "ovis2":
		b, err := base64.RawURLEncoding.DecodeString(address)
		if err != nil || len(b) < 33 {
			return nil, errDamaged
		}
		return &overIroh{key: mine.Raw32(), pc: iroh.ID(b[:32]), relay: string(b[32:])}, nil
	}
	return nil, errors.New("not a code of this trial")
}

type overTailcat struct{ *tailcat.Client }

func (t overTailcat) Reach(ctx context.Context) error {
	_, err := t.Client.Ping(ctx)
	return err
}

func (t overTailcat) Dial(ctx context.Context) (net.Conn, error) { return t.DialTCPPort(ctx, 80) }

// Path also makes Tailcat look for a direct way.
func (t overTailcat) Path(ctx context.Context) (string, time.Duration, error) {
	r, err := t.DiscoPing(ctx)
	if err != nil {
		return "", 0, err
	}
	at, _ := netip.ParseAddrPort(r.Endpoint)
	return kind(at.Addr()), time.Duration(r.LatencySeconds * float64(time.Second)), nil
}

func (t overTailcat) Relay() string { return t.DERPRegion().Nodes[0].HostName }

type overIroh struct {
	key      [32]byte
	pc       iroh.ID
	relay    string
	endpoint *iroh.Endpoint
	conn     *iroh.Conn
}

func (t *overIroh) Reach(ctx context.Context) (err error) {
	if t.endpoint, err = iroh.Bind(t.key, t.relay); err != nil {
		return err
	}
	t.conn, err = t.endpoint.Connect(ctx, t.pc, t.relay)
	return err
}

func (t *overIroh) Dial(context.Context) (net.Conn, error) { return t.conn.Open() }

func (t *overIroh) Path(context.Context) (string, time.Duration, error) {
	at, rtt, err := t.conn.Path()
	return kind(at.Addr()), rtt, err
}

func (t *overIroh) Relay() string { return t.relay }

func (t *overIroh) Close() error {
	if t.conn != nil {
		t.conn.Close()
	}
	if t.endpoint != nil {
		t.endpoint.Close()
	}
	return nil
}

func kind(a netip.Addr) string {
	switch a = a.Unmap(); {
	case !a.IsValid():
		return "relay"
	case tsaddr.IsTailscaleIP(a):
		return "tailscale"
	case a.IsPrivate(), a.IsLinkLocalUnicast(), a.IsLoopback():
		return "lan"
	}
	return "internet"
}
