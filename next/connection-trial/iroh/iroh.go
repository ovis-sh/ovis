//go:build iroh

// Package iroh is the little of iroh that the connection trial needs, as Go, for comparing it with Tailcat on Linux.
// build.sh makes the library it links. The phone apps are built without it: on Android iroh first needs the app to
// register itself through JNI, which the official Kotlin package is for.
package iroh

/*
#cgo LDFLAGS: ${SRCDIR}/lib/libovis_iroh.a -lm
#include <stdint.h>
#include <stdlib.h>
int64_t ovis_iroh_bind(const uint8_t *key, const char *relay, char *error);
void ovis_iroh_id(int64_t e, uint8_t *id);
int ovis_iroh_online(int64_t e, char *relay, char *error);
void ovis_iroh_close(int64_t e);
int64_t ovis_iroh_connect(int64_t e, const uint8_t *id, const char *relay, char *error);
int64_t ovis_iroh_accept(int64_t e);
void ovis_iroh_remote(int64_t c, uint8_t *id);
void ovis_iroh_drop(int64_t c);
int ovis_iroh_open(int64_t c);
int ovis_iroh_next(int64_t c);
int64_t ovis_iroh_path(int64_t c, char *address);
*/
import "C"

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"sync"
	"time"
	"unsafe"
)

const Built = true

type ID [32]byte

type Endpoint struct {
	n    C.int64_t
	once sync.Once
}

type Conn struct {
	n      C.int64_t
	Remote ID // proved in the handshake
}

type text [256]C.char

func (t *text) err() error { return errors.New(C.GoString(&t[0])) }

// Bind makes an endpoint on this relay, or on the nearest of n0's when relay is "".
func Bind(key [32]byte, relay string) (*Endpoint, error) {
	r := C.CString(relay)
	defer C.free(unsafe.Pointer(r))
	var bad text
	n := C.ovis_iroh_bind((*C.uint8_t)(&key[0]), r, &bad[0])
	if n == 0 {
		return nil, bad.err()
	}
	return &Endpoint{n: n}, nil
}

func (e *Endpoint) ID() (id ID) {
	C.ovis_iroh_id(e.n, (*C.uint8_t)(&id[0]))
	return id
}

// Online waits until the endpoint is on its relay and returns the relay's URL.
func (e *Endpoint) Online(ctx context.Context) (string, error) {
	defer context.AfterFunc(ctx, e.Close)()
	var relay, bad text
	if C.ovis_iroh_online(e.n, &relay[0], &bad[0]) == 0 {
		return "", errors.Join(ctx.Err(), bad.err())
	}
	return C.GoString(&relay[0]), nil
}

// Close ends everything that waits on the endpoint or its connections.
func (e *Endpoint) Close() { e.once.Do(func() { C.ovis_iroh_close(e.n) }) }

// Connect closes the endpoint when ctx ends first.
func (e *Endpoint) Connect(ctx context.Context, id ID, relay string) (*Conn, error) {
	defer context.AfterFunc(ctx, e.Close)()
	r := C.CString(relay)
	defer C.free(unsafe.Pointer(r))
	var bad text
	n := C.ovis_iroh_connect(e.n, (*C.uint8_t)(&id[0]), r, &bad[0])
	if n == 0 {
		return nil, errors.Join(ctx.Err(), bad.err())
	}
	return &Conn{n, id}, nil
}

func (e *Endpoint) Accept() (*Conn, error) {
	c := &Conn{n: C.ovis_iroh_accept(e.n)}
	if c.n == 0 {
		return nil, net.ErrClosed
	}
	C.ovis_iroh_remote(c.n, (*C.uint8_t)(&c.Remote[0]))
	return c, nil
}

func (c *Conn) Close()                  { C.ovis_iroh_drop(c.n) }
func (c *Conn) Open() (net.Conn, error) { return stream(C.ovis_iroh_open(c.n)) }
func (c *Conn) Next() (net.Conn, error) { return stream(C.ovis_iroh_next(c.n)) }

func stream(fd C.int) (net.Conn, error) {
	if fd < 0 {
		return nil, net.ErrClosed
	}
	f := os.NewFile(uintptr(fd), "iroh")
	defer f.Close()
	return net.FileConn(f)
}

// Path is the other side's address when packets go there directly; it is not valid while they go through the relay.
func (c *Conn) Path() (netip.AddrPort, time.Duration, error) {
	var address text
	ms := C.ovis_iroh_path(c.n, &address[0])
	if ms < 0 {
		return netip.AddrPort{}, 0, net.ErrClosed
	}
	at, _ := netip.ParseAddrPort(C.GoString(&address[0]))
	return at, time.Duration(ms) * time.Millisecond, nil
}
