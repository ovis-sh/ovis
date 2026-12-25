// Package lab has what the tests of both ends need.
package lab

import (
	"crypto/sha256"
	"crypto/tls"
	"fmt"
	"net"
	"sync"
	"testing"

	"tailscale.com/tstest/integration"
	"tailscale.com/types/logger"
)

// Relay is a relay on this machine. Its lines can be made to go dead without an end, as when a router has forgotten them.
type Relay struct {
	Name string
	mu   sync.Mutex
	all  []*bool
}

func NewRelay(t *testing.T) *Relay {
	node := integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1").Regions[1].Nodes[0]
	behind := fmt.Sprintf("127.0.0.1:%d", node.DERPPort)
	c, err := tls.Dial("tcp", behind, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatal(err)
	}
	cert := sha256.Sum256(c.ConnectionState().PeerCertificates[0].Raw)
	c.Close()
	in, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { in.Close() })
	r := &Relay{Name: fmt.Sprintf("https://%s?stun=%d&cert=sha256-raw:%x", in.Addr(), node.STUNPort, cert)}
	go func() {
		for {
			a, err := in.Accept()
			if err != nil {
				return
			}
			b, err := net.Dial("tcp", behind)
			if err != nil {
				a.Close()
				continue
			}
			dead := new(bool)
			r.mu.Lock()
			r.all = append(r.all, dead)
			r.mu.Unlock()
			for _, way := range [][2]net.Conn{{a, b}, {b, a}} {
				go func() {
					defer way[0].Close()
					defer way[1].Close()
					for b := make([]byte, 32<<10); ; {
						n, err := way[0].Read(b)
						r.mu.Lock()
						forgotten := *dead
						r.mu.Unlock()
						if err != nil {
							return
						}
						if !forgotten {
							way[1].Write(b[:n])
						}
					}
				}()
			}
		}
	}()
	return r
}

// Forget makes the lines that stand now go dead. New ones work.
func (r *Relay) Forget() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, dead := range r.all {
		*dead = true
	}
}
