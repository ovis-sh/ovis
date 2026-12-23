package pc

import (
	"context"
	"encoding/base64"
	"fmt"
	"net"
	"os"
	"sync"

	"github.com/tailscale/tailcat"
	"go4.org/mem"
	"ovis.sh/connection-trial/iroh"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

// tunnel is where phones come in.
type tunnel interface {
	net.Listener
	Address() string                  // what a code says before the secret
	Device(c net.Conn) key.NodePublic // whose connection it is; the tunnel has proved it, nothing a phone sends can change it
	Disconnect(k key.NodePublic)
}

// openTunnel puts the PC on its relay. The address stays the same, because key and relay do.
func (p *PC) openTunnel(ctx context.Context) (tunnel, error) {
	if p.saved.Iroh != nil {
		return p.openIroh(ctx)
	}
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
		return nil, err
	}
	return overTailcat{ln, server}, nil
}

type overTailcat struct {
	net.Listener
	server *tailcat.Server
}

func (t overTailcat) Address() string { return "ovis1." + string(t.server.TailcatAddr()) }
func (t overTailcat) Close() error    { return t.server.Close() }

func (t overTailcat) Disconnect(k key.NodePublic) { t.server.DisconnectClient(k) }

func (t overTailcat) Device(c net.Conn) key.NodePublic {
	k, _ := t.server.PeerKey(c.RemoteAddr())
	return k
}

type overIroh struct {
	*iroh.Endpoint
	address string
	streams chan net.Conn
	closed  chan struct{}

	mu      sync.Mutex
	devices map[*iroh.Conn]key.NodePublic
}

type irohStream struct {
	net.Conn
	device key.NodePublic
}

func (p *PC) openIroh(ctx context.Context) (tunnel, error) {
	e, err := iroh.Bind(p.saved.Key.Raw32(), p.saved.Iroh.Relay)
	if err != nil {
		return nil, err
	}
	if p.saved.Iroh.Relay, err = e.Online(ctx); err != nil {
		return nil, err
	}
	id := e.ID()
	t := &overIroh{
		Endpoint: e, streams: make(chan net.Conn), closed: make(chan struct{}), devices: map[*iroh.Conn]key.NodePublic{},
		address: "ovis2." + base64.RawURLEncoding.EncodeToString(append(id[:], p.saved.Iroh.Relay...)),
	}
	go func() {
		defer close(t.closed)
		for {
			c, err := e.Accept()
			if err != nil {
				return
			}
			if k := key.NodePublicFromRaw32(mem.B(c.Remote[:])); p.allow(k) {
				go t.streamsOf(c, k)
			} else {
				c.Close()
			}
		}
	}()
	return t, nil
}

func (t *overIroh) streamsOf(c *iroh.Conn, k key.NodePublic) {
	t.mu.Lock()
	t.devices[c] = k
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		delete(t.devices, c)
		t.mu.Unlock()
		c.Close()
	}()
	for {
		s, err := c.Next()
		if err != nil {
			return
		}
		select {
		case t.streams <- irohStream{s, k}:
		case <-t.closed:
			s.Close()
			return
		}
	}
}

func (t *overIroh) Accept() (net.Conn, error) {
	select {
	case s := <-t.streams:
		return s, nil
	case <-t.closed:
		return nil, net.ErrClosed
	}
}

func (t *overIroh) Address() string { return t.address }
func (t *overIroh) Addr() net.Addr  { return &net.UnixAddr{Name: "iroh"} }

func (t *overIroh) Close() error {
	t.Endpoint.Close()
	return nil
}

func (t *overIroh) Device(c net.Conn) key.NodePublic { return c.(irohStream).device }

func (t *overIroh) Disconnect(k key.NodePublic) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for c, whose := range t.devices {
		if whose == k {
			c.Close()
		}
	}
}
