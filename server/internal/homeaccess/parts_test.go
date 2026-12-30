package homeaccess

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/libdns/libdns"

	"chronicles-decree/server/internal/apperr"
)

// memoryZone is a DNS provider with one zone.
type memoryZone struct {
	recs   []libdns.RR
	refuse int // this many additions fail
}

func (z *memoryZone) GetRecords(context.Context, string) ([]libdns.Record, error) {
	out := make([]libdns.Record, 0, len(z.recs))
	for _, rr := range z.recs {
		out = append(out, rr)
	}
	return out, nil
}

func (z *memoryZone) AppendRecords(_ context.Context, _ string, recs []libdns.Record) ([]libdns.Record, error) {
	if z.refuse > 0 {
		z.refuse--
		return nil, errors.New("refused")
	}
	for _, rec := range recs {
		z.recs = append(z.recs, rec.RR())
	}
	return recs, nil
}

func (z *memoryZone) DeleteRecords(_ context.Context, _ string, recs []libdns.Record) ([]libdns.Record, error) {
	for _, rec := range recs {
		for i, have := range z.recs {
			if have == rec.RR() {
				z.recs = append(z.recs[:i:i], z.recs[i+1:]...)
				break
			}
		}
	}
	return recs, nil
}

func TestZoneProviderReplacesOnlyItsOwnName(t *testing.T) {
	zone := &memoryZone{recs: []libdns.RR{
		{Name: "@", Type: "A", Data: "203.0.113.1"},
		{Name: "tale", Type: "A", Data: "203.0.113.2"},
		{Name: "tale", Type: "AAAA", Data: "2001:db8::2"},
		{Name: "tale", Type: "TXT", Data: "keep"},
	}}
	p := &zoneProvider{name: "tale.example.com", api: zone, zone: "example.com."}
	now, err := p.currentAddresses(t.Context())
	if err != nil || len(now) != 2 {
		t.Fatalf("current: %v, %v", now, err)
	}
	if err := p.setAddress(t.Context(), netip.MustParseAddr("192.168.1.20")); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, rr := range zone.recs {
		got = append(got, rr.Name+" "+rr.Type+" "+rr.Data)
	}
	if want := "@ A 203.0.113.1|tale TXT keep|tale A 192.168.1.20"; strings.Join(got, "|") != want {
		t.Fatalf("records %q, want %q", got, want)
	}
	zone.recs = []libdns.RR{{Name: "tale", Type: "CNAME", Data: "site.example.net."}}
	if _, err := p.currentAddresses(t.Context()); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("alias: %v", err)
	}
}

func TestNameInUseNeedsConfirmation(t *testing.T) {
	f := newFixture(t)
	zone := &memoryZone{recs: []libdns.RR{{Name: "tale", Type: "A", Data: "203.0.113.2"}}}
	f.opts.newProvider = func(s Settings, _ string) (dnsProvider, error) {
		return &zoneProvider{name: s.Name, api: zone, zone: "example.com."}, nil
	}
	f.opts.acme = acmeOptions{directory: "https://127.0.0.1:1/dir"}
	m := f.manager(t)
	change := Change{Token: testToken, Settings: Settings{Enabled: true, Provider: ProviderCloudflare, Name: "tale.example.com", Port: freePort(t)}}
	if err := m.Apply(t.Context(), change); !apperr.Is(err, apperr.CodeConflict) || !strings.Contains(err.Error(), "203.0.113.2") {
		t.Fatalf("without confirmation: %v", err)
	}
	if zone.recs[0].Data != "203.0.113.2" {
		t.Fatal("the record was changed without confirmation")
	}
	change.Replace = true
	if err := m.Apply(t.Context(), change); err != nil {
		t.Fatal(err)
	}
	if zone.recs[0].Data != "127.0.0.1" {
		t.Fatalf("record: %+v", zone.recs)
	}
}

func TestJudgeName(t *testing.T) {
	want := netip.MustParseAddr("192.168.1.20")
	right, old := []netip.Addr{want}, []netip.Addr{netip.MustParseAddr("192.168.1.9")}
	missing := &net.DNSError{IsNotFound: true}
	offline := errors.New("no route")
	for _, tc := range []struct {
		name              string
		here, there       []netip.Addr
		hereErr, thereErr error
		want              string
	}{
		{"right here", right, nil, nil, offline, NameOK},
		{"router hides it", nil, right, missing, nil, NameBlocked},
		{"older address here", old, right, nil, nil, NameWaiting},
		{"not public yet", nil, nil, missing, missing, NameWaiting},
		{"no public answer", nil, nil, missing, offline, NameUnknown},
	} {
		if got := judgeName(tc.here, tc.hereErr, tc.there, tc.thereErr, want); got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
}

// fakeTailscale answers like the tailscale command.
type fakeTailscale struct {
	state   string
	serving string
	ask     chan error // when set, Serve first wants consent
	calls   []string
}

func (f *fakeTailscale) run(ctx context.Context, onOutput func(string), args ...string) (string, error) {
	line := strings.Join(args, " ")
	switch line {
	case "status --json":
		return `{"BackendState":"` + f.state + `","Self":{"DNSName":"pc.tail1.ts.net."}}`, nil
	case "serve status --json":
		if f.serving == "" {
			return "{}", nil
		}
		return `{"TCP":{"443":{"HTTPS":true}},"Web":{"pc.tail1.ts.net:443":{"Handlers":{"/":{"Proxy":"` + f.serving + `"}}}}}`, nil
	case "serve --https=443 off":
		f.serving = ""
	default:
		if f.ask != nil {
			onOutput("Serve is not enabled on your tailnet.\nTo enable, visit:\n\n   https://login.tailscale.com/f/serve?node=n1\n")
			select {
			case err := <-f.ask:
				if err != nil {
					return "not allowed", err
				}
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
		f.serving = args[len(args)-1]
	}
	f.calls = append(f.calls, line)
	return "", nil
}

func TestTailscaleButton(t *testing.T) {
	f := newFixture(t)
	fake := &fakeTailscale{state: "Running"}
	f.opts.tailscale = fake.run
	m := f.manager(t)
	if m.TrustsProxy("127.0.0.1") {
		t.Fatal("trusts a proxy before anything is on")
	}
	if err := m.SetTailscale(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	st := m.Status(t.Context()).Tailscale
	if st.State != TailscaleOn || st.URL != "https://pc.tail1.ts.net" || fake.serving != "http://127.0.0.1:8080" {
		t.Fatalf("on: %+v, serving %q", st, fake.serving)
	}
	if !m.TrustsProxy("127.0.0.1") || !m.TrustsProxy("::1") || m.TrustsProxy("192.168.1.5") {
		t.Fatal("wrong proxy trust")
	}
	if again := f.manager(t); !again.TrustsProxy("127.0.0.1") {
		t.Fatal("a restart forgot the button")
	}
	if err := m.SetTailscale(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	if m.TrustsProxy("127.0.0.1") || fake.serving != "" {
		t.Fatal("still on")
	}

	fake.serving = "http://127.0.0.1:3000"
	if err := m.SetTailscale(t.Context(), true); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("over another program: %v", err)
	}
	if err := m.SetTailscale(t.Context(), false); err != nil || fake.serving == "" {
		t.Fatalf("turning off touched another program's page: %v", err)
	}
	fake.serving, fake.state = "", "Stopped"
	if err := m.SetTailscale(t.Context(), true); err == nil || m.TrustsProxy("127.0.0.1") {
		t.Fatalf("while disconnected: %v", err)
	}
}

func TestTailscaleConsent(t *testing.T) {
	for _, refused := range []error{nil, errors.New("exit status 1")} {
		f := newFixture(t)
		fake := &fakeTailscale{state: "Running", ask: make(chan error)}
		f.opts.tailscale = fake.run
		m := f.manager(t)
		if err := m.SetTailscale(t.Context(), true); err != nil {
			t.Fatal(err)
		}
		if st := m.Status(t.Context()).Tailscale; st.State != TailscaleApproval || !strings.HasPrefix(st.ApproveURL, "https://login.tailscale.com/f/serve") {
			t.Fatalf("waiting: %+v", st)
		}
		fake.ask <- refused
		want := TailscaleOn
		if refused != nil {
			want = TailscaleOff
		}
		deadline := time.Now().Add(5 * time.Second)
		st := m.Status(t.Context()).Tailscale
		for ; st.State != want && time.Now().Before(deadline); st = m.Status(t.Context()).Tailscale {
			time.Sleep(10 * time.Millisecond)
		}
		if st.State != want || (refused != nil) != (st.Error != "") || m.TrustsProxy("127.0.0.1") != (refused == nil) {
			t.Fatalf("after consent %v: %+v", refused, st)
		}
	}
}

func TestZoneProviderPutsTheOldAddressBack(t *testing.T) {
	zone := &memoryZone{recs: []libdns.RR{{Name: "tale", Type: "A", Data: "203.0.113.2"}}, refuse: 1}
	p := &zoneProvider{name: "tale.example.com", api: zone, zone: "example.com."}
	if err := p.setAddress(t.Context(), netip.MustParseAddr("192.168.1.20")); err == nil {
		t.Fatal("the refusal was not reported")
	}
	if len(zone.recs) != 1 || zone.recs[0].Data != "203.0.113.2" {
		t.Fatalf("records = %+v", zone.recs)
	}
	zone.refuse = 2
	if err := p.setAddress(t.Context(), netip.MustParseAddr("192.168.1.20")); err == nil || !strings.Contains(err.Error(), "could not be put back") {
		t.Fatalf("lost address: %v", err)
	}
}
