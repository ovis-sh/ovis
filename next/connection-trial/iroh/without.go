//go:build !iroh

// Package iroh is left out of this program: build with the tag "iroh" and the library that build.sh makes.
package iroh

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"time"
)

const Built = false

var errLeftOut = errors.New("this program was built without iroh")

type (
	ID       [32]byte
	Endpoint struct{}
	Conn     struct{ Remote ID }
)

func Bind([32]byte, string) (*Endpoint, error)                       { return nil, errLeftOut }
func (*Endpoint) Online(context.Context) (string, error)             { return "", errLeftOut }
func (*Endpoint) ID() ID                                             { return ID{} }
func (*Endpoint) Close()                                             {}
func (*Endpoint) Connect(context.Context, ID, string) (*Conn, error) { return nil, errLeftOut }
func (*Endpoint) Accept() (*Conn, error)                             { return nil, errLeftOut }
func (*Conn) Close()                                                 {}
func (*Conn) Open() (net.Conn, error)                                { return nil, errLeftOut }
func (*Conn) Next() (net.Conn, error)                                { return nil, errLeftOut }
func (*Conn) Path() (netip.AddrPort, time.Duration, error)           { return netip.AddrPort{}, 0, errLeftOut }
