package main

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"
)

// closeLeftAfter lets the answer to the request that asked for the move reach
// its browser before connections to an address no longer listened on end.
const closeLeftAfter = time.Second

// listener is the address the HTTP server answers on. It can move to another
// one while the server runs: open connections stay, so nobody loses a reply or
// a session.
type listener struct {
	srv    *http.Server
	logger *slog.Logger
	// failed gets the error of a listener that stopped by itself.
	failed chan error

	mu        sync.Mutex
	ln        net.Listener
	requested string

	connMu sync.Mutex
	conns  map[net.Conn]bool
}

func newListener(srv *http.Server, logger *slog.Logger) *listener {
	l := &listener{srv: srv, logger: logger, failed: make(chan error, 1), conns: map[net.Conn]bool{}}
	srv.ConnState = l.track
	return l
}

func (l *listener) track(c net.Conn, state http.ConnState) {
	l.connMu.Lock()
	defer l.connMu.Unlock()
	switch state {
	case http.StateNew:
		l.conns[c] = true
	case http.StateClosed, http.StateHijacked:
		delete(l.conns, c)
	}
}

// bind takes the address without answering on it yet.
func (l *listener) bind(address string) (net.Addr, error) {
	ln, err := net.Listen("tcp", address)
	if err != nil {
		return nil, fmt.Errorf("listen %s: %w", address, err)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.ln, l.requested = ln, address
	return ln.Addr(), nil
}

// serve starts answering on the bound address.
func (l *listener) serve() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.serveLocked()
}

func (l *listener) serveLocked() {
	ln := l.ln
	go func() {
		err := l.srv.Serve(ln)
		if errors.Is(err, http.ErrServerClosed) {
			return
		}
		l.mu.Lock()
		moved := l.ln != ln
		l.mu.Unlock()
		if !moved {
			l.failed <- err
		}
	}()
}

// move answers on another address from now on. When that address cannot be
// taken, the old one is used again and the error says why.
func (l *listener) move(address string) (net.Addr, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if address == l.requested {
		return l.ln.Addr(), nil
	}
	old, oldAddress := l.ln, l.ln.Addr().String()
	// The old one goes first: both may be the same port.
	l.ln = nil
	_ = old.Close()
	ln, err := net.Listen("tcp", address)
	if err != nil {
		back, backErr := net.Listen("tcp", oldAddress)
		if backErr != nil {
			l.failed <- errors.Join(err, backErr)
			return nil, fmt.Errorf("listen %s: %w", address, errors.Join(err, backErr))
		}
		l.ln = back
		l.serveLocked()
		return back.Addr(), fmt.Errorf("listen %s: %w", address, err)
	}
	l.ln, l.requested = ln, address
	l.serveLocked()
	l.logger.Info("chronicles server listening on another address", "addr", ln.Addr().String())
	time.AfterFunc(closeLeftAfter, func() { l.closeLeft(ln.Addr()) })
	return ln.Addr(), nil
}

// closeLeft ends the connections that came in through an address the server no
// longer listens on, such as those of other devices.
func (l *listener) closeLeft(now net.Addr) {
	l.mu.Lock()
	current := l.ln != nil && l.ln.Addr() == now
	l.mu.Unlock()
	tcp, ok := now.(*net.TCPAddr)
	if !current || !ok || tcp.IP.IsUnspecified() {
		return
	}
	l.connMu.Lock()
	left := []net.Conn{}
	for c := range l.conns {
		if local, ok := c.LocalAddr().(*net.TCPAddr); ok && (!local.IP.Equal(tcp.IP) || local.Port != tcp.Port) {
			left = append(left, c)
		}
	}
	l.connMu.Unlock()
	for _, c := range left {
		_ = c.Close()
	}
}
