package httpapi_test

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

// Without a password the home network gets in like this machine, and nobody
// else does.
func TestPasswordlessSignsInTheHomeNetworkOnly(t *testing.T) {
	h := newHarness(t, harnessOptions{overrides: map[string]any{"http.trusted_proxies": []any{"192.168.1.2"}}})
	setupPasswordless(t, h, newJarClient(t), "local")
	const vpn = "100.101.102.103"
	for _, tc := range []struct {
		name, ip, host, local string
		headers               map[string]string
		tls, want             bool
	}{
		{name: "phone by address", ip: "192.168.1.30", host: "192.168.1.20:8080", want: true},
		{name: "phone by computer name", ip: "192.168.1.30", host: "desk:8080", want: true},
		{name: "phone by .local name", ip: "10.0.0.7", host: "desk.local", want: true},
		{name: "IPv6 at home", ip: "fd00::7", host: "[fd00::1]:8080", want: true},
		{name: "own name over HTTPS", ip: "192.168.1.30", host: "tale.duckdns.org", tls: true, want: true},
		{name: "website rebound to the address", ip: "192.168.1.30", host: "evil.example:8080"},
		{name: "page of a website", ip: "192.168.1.30", host: "192.168.1.20:8080", headers: map[string]string{"Origin": "https://evil.example"}},
		{name: "internet, port forwarded", ip: "203.0.113.9", host: "198.51.100.4:8080"},
		{name: "internet, claims a home address", ip: "203.0.113.9", host: "192.168.1.20:8080"},
		{name: "internet over HTTPS", ip: "203.0.113.9", host: "tale.duckdns.org", tls: true},
		{name: "unknown proxy at home", ip: "192.168.1.9", host: "192.168.1.20:8080", headers: map[string]string{"X-Forwarded-For": "192.168.1.30"}},
		{name: "own proxy, home client", ip: "192.168.1.2", host: "chat.example.com", headers: map[string]string{"X-Forwarded-For": "192.168.1.30", "X-Forwarded-Proto": "https"}, want: true},
		{name: "own proxy, internet client", ip: "192.168.1.2", host: "chat.example.com", headers: map[string]string{"X-Forwarded-For": "192.168.1.30, 203.0.113.9", "X-Forwarded-Proto": "https"}},
		{name: "own proxy that names nobody", ip: "192.168.1.2", host: "192.168.1.20:8080"},
		{name: "own VPN", ip: vpn, host: "100.64.0.1:8080", local: "100.64.0.1", want: true},
		{name: "provider's shared address", ip: vpn, host: "100.64.0.1:8080", local: "192.168.1.20"},
	} {
		req := httptest.NewRequest(http.MethodGet, "/auth/status", nil)
		req.RemoteAddr, req.Host = net.JoinHostPort(tc.ip, "40000"), tc.host
		if tc.tls {
			req.TLS = &tls.ConnectionState{}
		}
		for k, v := range tc.headers {
			req.Header.Set(k, v)
		}
		if tc.local != "" {
			req = req.WithContext(context.WithValue(req.Context(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.ParseIP(tc.local), Port: 8080}))
		}
		rec := httptest.NewRecorder()
		h.edge.Handler().ServeHTTP(rec, req)
		var out httpapi.AuthStatusResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
		if out.Authenticated != tc.want {
			t.Errorf("%s: authenticated %v, want %v", tc.name, out.Authenticated, tc.want)
		}
	}
}
