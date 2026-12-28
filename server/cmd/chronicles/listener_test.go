package main

import (
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"runtime"
	"testing"
	"time"
)

func openListener(t *testing.T, address string, handler http.Handler) (*listener, net.Addr) {
	t.Helper()
	srv := newHTTPServer(handler)
	l := newListener(srv, slog.New(slog.NewTextHandler(io.Discard, nil)))
	addr, err := l.bind(address)
	if err != nil {
		t.Fatal(err)
	}
	l.serve()
	t.Cleanup(func() { _ = srv.Close() })
	return l, addr
}

func answers(t *testing.T, address string) bool {
	t.Helper()
	conn, err := net.DialTimeout("tcp", address, time.Second)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func port(a net.Addr) string {
	_, p, _ := net.SplitHostPort(a.String())
	return p
}

// needsEveryAddress skips a test that listens on every address of a Windows
// desktop: Windows asks its user about each new test program.
func needsEveryAddress(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" && os.Getenv("CI") == "" {
		t.Skip("listens on every address; set CI=1 to run it on Windows")
	}
}

func TestListenerMovesUnderARunningReply(t *testing.T) {
	needsEveryAddress(t)
	started, finish := make(chan struct{}), make(chan struct{})
	l, first := openListener(t, "127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-finish
		_, _ = io.WriteString(w, "whole")
	}))
	got := make(chan string, 1)
	go func() {
		resp, err := http.Get("http://" + first.String())
		if err != nil {
			got <- err.Error()
			return
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		got <- string(body)
	}()
	<-started
	// The same port on every address: the case of the setup page.
	wide, err := l.move("0.0.0.0:" + port(first))
	if err != nil {
		t.Fatal(err)
	}
	if port(wide) != port(first) || !answers(t, first.String()) {
		t.Fatalf("listening on %s, %s does not answer", wide, first)
	}
	time.Sleep(closeLeftAfter + 200*time.Millisecond)
	close(finish)
	if text := <-got; text != "whole" {
		t.Fatalf("the running reply got %q", text)
	}
	select {
	case err := <-l.failed:
		t.Fatalf("moving ended the server: %v", err)
	default:
	}
}

func TestListenerKeepsItsAddressWhenTheNewOneIsTaken(t *testing.T) {
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	l, first := openListener(t, "127.0.0.1:0", http.NotFoundHandler())
	now, err := l.move(taken.Addr().String())
	if err == nil || now == nil || now.String() != first.String() {
		t.Fatalf("now = %v, err = %v", now, err)
	}
	if !answers(t, first.String()) {
		t.Fatal("the old address no longer answers")
	}
	// The address it was asked for is still open: asking again tries again.
	_ = taken.Close()
	if _, err := l.move(taken.Addr().String()); err != nil {
		t.Fatal(err)
	}
}

func TestListenerEndsConnectionsOfTheLeftAddress(t *testing.T) {
	// Another loopback address stands for another device's way in.
	l, left := openListener(t, "127.0.0.2:0", http.NotFoundHandler())
	conn, err := net.Dial("tcp", left.String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	time.Sleep(100 * time.Millisecond)
	now, err := l.move("127.0.0.1:" + port(left))
	if err != nil {
		t.Fatal(err)
	}
	stays, err := net.Dial("tcp", now.String())
	if err != nil {
		t.Fatal(err)
	}
	defer stays.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := conn.Read(make([]byte, 1)); err == nil || isTimeout(err) {
		t.Fatalf("the connection of the left address stays open: %v", err)
	}
	_ = stays.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if _, err := stays.Read(make([]byte, 1)); !isTimeout(err) {
		t.Fatalf("a connection of the kept address ended: %v", err)
	}
}

func isTimeout(err error) bool {
	ne, ok := err.(net.Error)
	return ok && ne.Timeout()
}

func TestListenFixed(t *testing.T) {
	for want, args := range map[string][]string{
		"":        nil,
		"address": {"-listen", "0.0.0.0:9000"},
		"port":    {"-port", "9000"},
	} {
		t.Setenv(envListen, "")
		t.Setenv(envPort, "")
		opts, err := parseOptions(args)
		if err != nil || opts.listenFixed() != want {
			t.Errorf("%v: %q, %v", args, opts.listenFixed(), err)
		}
	}
}
