package homeaccess

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/letsencrypt/pebble/v2/ca"
	"github.com/letsencrypt/pebble/v2/db"
	"github.com/letsencrypt/pebble/v2/va"
	"github.com/letsencrypt/pebble/v2/wfe"
	"github.com/miekg/dns"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

const testToken = "0b5c1f5e-secret-token-7d1a"

// fakeDuck is DuckDNS: its update page and the DNS server that shows the result.
type fakeDuck struct {
	mu       sync.Mutex
	txt, ip  string
	refuse   bool
	updates  []string
	endpoint string
	dnsAddr  string
}

func newFakeDuck(t *testing.T) *fakeDuck {
	t.Helper()
	d := &fakeDuck{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		d.mu.Lock()
		defer d.mu.Unlock()
		if d.refuse || q.Get("token") != testToken || q.Get("domains") != "tale" {
			_, _ = io.WriteString(w, "KO")
			return
		}
		d.updates = append(d.updates, q.Get("ip"))
		switch {
		case q.Has("txt") && q.Get("clear") == "true":
			d.txt = ""
		case q.Has("txt"):
			d.txt = q.Get("txt")
		case q.Get("clear") == "true":
			d.ip = ""
		default:
			d.ip = q.Get("ip")
		}
		_, _ = io.WriteString(w, "OK")
	}))
	t.Cleanup(srv.Close)
	d.endpoint = srv.URL

	tcp, udp := listenDNS(t)
	d.dnsAddr = tcp.Addr().String()
	handler := dns.HandlerFunc(d.answer)
	for _, s := range []*dns.Server{{PacketConn: udp, Handler: handler}, {Listener: tcp, Handler: handler}} {
		go func() { _ = s.ActivateAndServe() }()
		t.Cleanup(func() { _ = s.Shutdown() })
	}
	return d
}

// listenDNS opens the same free port for TCP and UDP. The system picks one that
// is free for TCP only, so another is tried when UDP has it already.
func listenDNS(t *testing.T) (net.Listener, net.PacketConn) {
	t.Helper()
	for range 50 {
		tcp, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		udp, err := net.ListenPacket("udp", tcp.Addr().String())
		if err == nil {
			return tcp, udp
		}
		_ = tcp.Close()
	}
	t.Fatal("no port is free for both TCP and UDP")
	return nil, nil
}

func (d *fakeDuck) answer(w dns.ResponseWriter, req *dns.Msg) {
	res := new(dns.Msg).SetReply(req)
	q := req.Question[0]
	head := func(name string, kind uint16) dns.RR_Header {
		return dns.RR_Header{Name: name, Rrtype: kind, Class: dns.ClassINET, Ttl: 1}
	}
	soa := &dns.SOA{Hdr: head("duckdns.org.", dns.TypeSOA), Ns: "ns.duckdns.org.", Mbox: "x.duckdns.org.", Minttl: 1}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch {
	case q.Qtype == dns.TypeSOA && strings.EqualFold(q.Name, "duckdns.org."):
		res.Answer = append(res.Answer, soa)
	case q.Qtype == dns.TypeTXT && d.txt != "":
		res.Answer = append(res.Answer, &dns.TXT{Hdr: head(q.Name, dns.TypeTXT), Txt: []string{d.txt}})
	default:
		res.Ns = append(res.Ns, soa)
	}
	_ = w.WriteMsg(res)
}

func (d *fakeDuck) address() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.ip
}

// newACME starts Let's Encrypt's own small test server, which checks the TXT
// record through the fake DNS as the real one would.
func newACME(t *testing.T, resolver string) acmeOptions {
	t.Helper()
	t.Setenv("PEBBLE_VA_NOSLEEP", "1")
	t.Setenv("PEBBLE_WFE_NONCEREJECT", "0")
	quiet := log.New(io.Discard, "", 0)
	store := db.NewMemoryStore()
	authority := ca.New(quiet, store, "", "ecdsa", 0, 1, map[string]ca.Profile{"default": {Description: "test"}})
	front := wfe.New(quiet, store, va.New(quiet, 5002, 5001, false, resolver, store), authority,
		[]string{"pebble.letsencrypt.org"}, false, false, 1, 1)
	srv := httptest.NewTLSServer(front.Handler())
	t.Cleanup(srv.Close)
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	rec := httptest.NewRecorder()
	front.ManagementHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, wfe.RootCertPath+"0", nil))
	if !roots.AppendCertsFromPEM(rec.Body.Bytes()) {
		t.Fatalf("test authority gave no root: %s", rec.Body)
	}
	return acmeOptions{directory: srv.URL + wfe.DirectoryPath, roots: roots, resolvers: []string{resolver}}
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

type fixture struct {
	duck    *fakeDuck
	dir     string
	db      *storage.DB
	opts    Options
	logs    *lockedBuffer
	mu      sync.Mutex
	address netip.Addr
}

func (f *fixture) setAddress(a string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.address = netip.Addr{}
	if a != "" {
		f.address = netip.MustParseAddr(a)
	}
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{duck: newFakeDuck(t), dir: t.TempDir(), logs: &lockedBuffer{}}
	f.setAddress("127.0.0.1")
	var err error
	if f.db, err = storage.Open(t.Context(), filepath.Join(f.dir, "App_Core.db"), storage.System); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.db.Close() })
	f.opts = Options{
		DataDir: f.dir,
		Logger:  slog.New(slog.NewTextHandler(f.logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
		NewServer: func() *http.Server {
			return &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.WriteString(w, r.Proto+" "+r.Host)
			})}
		},
		LocalPort: func() int { return 8080 },
		newProvider: func(s Settings, token string) (dnsProvider, error) {
			return &duckDNS{name: s.Name, token: token, endpoint: f.duck.endpoint, client: http.DefaultClient}, nil
		},
		findAddress: func(mode string) netip.Addr {
			f.mu.Lock()
			defer f.mu.Unlock()
			if mode == AddressLAN {
				return f.address
			}
			return netip.Addr{}
		},
		checkName: func(context.Context, string, netip.Addr) string { return NameOK },
		tailscale: func(context.Context, func(string), ...string) (string, error) { return "", errNoTailscale },
	}
	return f
}

func (f *fixture) manager(t *testing.T) *Manager {
	t.Helper()
	m, err := New(t.Context(), f.db, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		m.Close(context.Background())
		waitCertmagic(t)
	})
	return m
}

// waitCertmagic waits for certificate requests to end. Close cancels them, but
// certmagic offers no way to wait, and a request that is just ending still
// writes and removes its lock files in the test's folder.
func waitCertmagic(t *testing.T) {
	t.Helper()
	stacks := make([]byte, 1<<20)
	deadline := time.Now().Add(20 * time.Second)
	for bytes.Contains(stacks[:runtime.Stack(stacks, true)], []byte("certmagic.(*jobManager).worker")) {
		if time.Now().After(deadline) {
			t.Error("a cancelled certificate request does not end")
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// freePort is a port that is free on both addresses the tests serve on.
func freePort(t *testing.T) int {
	t.Helper()
	for range 50 {
		first, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port := first.Addr().(*net.TCPAddr).Port
		second, err := net.Listen("tcp", net.JoinHostPort("127.0.0.2", strconv.Itoa(port)))
		_ = first.Close()
		if err == nil {
			_ = second.Close()
			return port
		}
	}
	t.Fatal("no port is free on both addresses")
	return 0
}

func waitState(t *testing.T, m *Manager, want string) Status {
	t.Helper()
	deadline := time.Now().Add(40 * time.Second)
	for {
		st := m.Status(t.Context())
		if st.State == want {
			return st
		}
		if time.Now().After(deadline) {
			t.Fatalf("state %q, want %q: %+v", st.State, want, st)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// visit opens the site as a browser would, reaching the name at address.
func visit(roots *x509.CertPool, address string, port int) (string, error) {
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{
		ForceAttemptHTTP2: true, DisableKeepAlives: true, TLSClientConfig: &tls.Config{RootCAs: roots},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, network, net.JoinHostPort(address, strconv.Itoa(port)))
		},
	}}
	res, err := client.Get("https://tale.duckdns.org:" + strconv.Itoa(port))
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	return string(body), err
}

func TestTurnOnRestartMoveAndTurnOff(t *testing.T) {
	f := newFixture(t)
	f.opts.acme = newACME(t, f.duck.dnsAddr)
	port := freePort(t)
	m := f.manager(t)
	settings := Settings{Enabled: true, Provider: ProviderDuckDNS, Name: " https://Tale ", Port: port}
	if err := m.Apply(t.Context(), Change{Settings: settings, Token: testToken}); err != nil {
		t.Fatal(err)
	}
	st := waitState(t, m, StateOn)
	if st.URL != "https://tale.duckdns.org:"+strconv.Itoa(port) || !st.TokenSaved || st.Address != "127.0.0.1" ||
		st.CertificateExpiresAt < time.Now().UnixMilli() || st.CertificateError != "" {
		t.Fatalf("status: %+v", st)
	}
	if f.duck.address() != "127.0.0.1" {
		t.Fatalf("name points to %q", f.duck.address())
	}
	body, err := visit(f.opts.acme.roots, "127.0.0.1", port)
	if err != nil || body != "HTTP/2.0 tale.duckdns.org:"+strconv.Itoa(port) {
		t.Fatalf("visit: %q, %v", body, err)
	}
	m.Close(context.Background())
	if _, err := visit(f.opts.acme.roots, "127.0.0.1", port); err == nil {
		t.Fatal("still answering after Close")
	}

	// The next run uses the stored certificate, even while DNS refuses.
	f.duck.mu.Lock()
	f.duck.refuse = true
	f.duck.mu.Unlock()
	m = f.manager(t)
	m.Start()
	waitState(t, m, StateOn)
	if _, err := visit(f.opts.acme.roots, "127.0.0.1", port); err != nil {
		t.Fatalf("after a restart: %v", err)
	}

	// A new address with DNS refusing is reported; it is followed once DNS works.
	f.setAddress("127.0.0.2")
	m.refresh(t.Context())
	if st := m.Status(t.Context()); !strings.Contains(st.Error, "DuckDNS refused") || st.Address != "127.0.0.1" {
		t.Fatalf("status while DNS refuses: %+v", st)
	}
	f.duck.mu.Lock()
	f.duck.refuse = false
	f.duck.mu.Unlock()
	m.refresh(t.Context())
	if st := m.Status(t.Context()); st.Error != "" || st.Address != "127.0.0.2" || f.duck.address() != "127.0.0.2" {
		t.Fatalf("status after the move: %+v, name at %q", st, f.duck.address())
	}
	if _, err := visit(f.opts.acme.roots, "127.0.0.2", port); err != nil {
		t.Fatalf("at the new address: %v", err)
	}

	settings.Enabled = false
	if err := m.Apply(t.Context(), Change{Settings: settings}); err != nil {
		t.Fatal(err)
	}
	if st := m.Status(t.Context()); st.State != StateOff || !st.TokenSaved || st.Settings.Name != "tale.duckdns.org" {
		t.Fatalf("status when off: %+v", st)
	}
	if err := m.Forget(t.Context()); err != nil {
		t.Fatal(err)
	}
	if st := m.Status(t.Context()); st.TokenSaved || st.Settings.Name != "" {
		t.Fatalf("status when forgotten: %+v", st)
	}
	if strings.Contains(f.logs.String(), testToken) {
		t.Fatalf("the token is in the log:\n%s", f.logs)
	}
}

func TestCertificateFailureIsShown(t *testing.T) {
	f := newFixture(t)
	f.opts.acme = newACME(t, f.duck.dnsAddr)
	f.opts.acme.roots = x509.NewCertPool() // the authority cannot be reached safely
	m := f.manager(t)
	if err := m.Apply(t.Context(), Change{Token: testToken,
		Settings: Settings{Enabled: true, Provider: ProviderDuckDNS, Name: "tale", Port: freePort(t)}}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(40 * time.Second)
	for m.Status(t.Context()).CertificateError == "" {
		if time.Now().After(deadline) {
			t.Fatal("no error shown")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if st := m.Status(t.Context()); st.State != StateCertificate {
		t.Fatalf("status: %+v", st)
	}
}

func TestRefusedChangesLeaveThingsAsTheyWere(t *testing.T) {
	f := newFixture(t)
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	on := func(edit func(*Settings)) Settings {
		s := Settings{Enabled: true, Provider: ProviderDuckDNS, Name: "tale", Port: freePort(t)}
		edit(&s)
		return s
	}
	cases := []struct {
		name  string
		s     Settings
		token string
		want  string
	}{
		{"no token", on(func(*Settings) {}), "", "enter the token"},
		{"wrong token", on(func(*Settings) {}), "wrong", "DuckDNS refused"},
		{"port taken", on(func(s *Settings) { s.Port = taken.Addr().(*net.TCPAddr).Port }), testToken, "choose another port"},
		{"other suffix", on(func(s *Settings) { s.Name = "tale.example.com" }), testToken, "ends in .duckdns.org"},
		{"bad name", on(func(s *Settings) { s.Provider, s.Name = ProviderCloudflare, "no spaces.example" }), testToken, "full name"},
		{"no tailscale", on(func(s *Settings) { s.AddressMode = AddressTailscale }), testToken, "no Tailscale address"},
		{"bad address", on(func(s *Settings) { s.AddressMode, s.FixedAddress = AddressFixed, "home" }), testToken, "IPv4"},
		{"unknown provider", on(func(s *Settings) { s.Provider = "other" }), testToken, "where the name is managed"},
	}
	m := f.manager(t)
	for _, tc := range cases {
		err := m.Apply(t.Context(), Change{Settings: tc.s, Token: tc.token})
		if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), testToken) {
			t.Errorf("%s: %v", tc.name, err)
		}
		if st := m.Status(t.Context()); st.Settings.Enabled || st.TokenSaved {
			t.Errorf("%s changed the settings: %+v", tc.name, st)
		}
	}
}

func TestDuckDNSErrorsHideTheToken(t *testing.T) {
	d := &duckDNS{name: "tale.duckdns.org", token: testToken, endpoint: "http://127.0.0.1:1/update", client: http.DefaultClient}
	err := d.setAddress(t.Context(), netip.MustParseAddr("192.168.1.2"))
	if err == nil || strings.Contains(err.Error(), testToken) {
		t.Fatalf("error: %v", err)
	}
	if !apperr.Is(providerError(ProviderDuckDNS, err), apperr.CodeValidation) {
		t.Fatalf("not a typed error: %v", err)
	}
}
