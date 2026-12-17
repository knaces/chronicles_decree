package companion

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestClientProbe(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		body       string
		wantErr    bool
		wantStatus string
		wantReady  bool
		wantError  string
	}{
		{"ready", 200, `{"status":"ok","ready":true,"models":["m1","m2"],"default":"m1"}`, false, "ok", true, ""},
		{"not ready explicit", 200, `{"status":"not_ready","ready":false,"error":"python too old"}`, false, "not_ready", false, "python too old"},
		{"ready false", 200, `{"status":"ok","ready":false,"error":"model loading"}`, false, "ok", false, "model loading"},
		{"missing ready defaults true", 200, `{"status":"ok"}`, false, "ok", true, ""},
		{"missing ready not_ready", 200, `{"status":"not_ready"}`, false, "not_ready", false, ""},
		{"invalid json", 200, `not-json`, false, "ok", false, "invalid health response"},
		{"server error", 500, `boom`, true, "", false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var method, path string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				method, path = r.Method, r.URL.Path
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			client := NewClient(srv.URL, time.Second)
			health, err := client.Probe(context.Background())
			if method != http.MethodGet || path != "/health" {
				t.Fatalf("request = %s %s", method, path)
			}
			if tc.wantErr {
				if err == nil {
					t.Fatal("expected error")
				}
				return
			}
			if err != nil {
				t.Fatalf("Probe: %v", err)
			}
			if health.Status != tc.wantStatus || health.Ready != tc.wantReady || health.Error != tc.wantError {
				t.Fatalf("health = %+v", health)
			}
			if tc.name == "ready" && (len(health.Models) != 2 || health.Default != "m1") {
				t.Fatalf("models/default = %+v", health)
			}
		})
	}
}

func TestClientProbeUnavailable(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	client := NewClient(srv.URL, time.Second)
	srv.Close()
	_, err := client.Probe(context.Background())
	if err == nil || !errors.Is(err, ErrUnavailable) {
		t.Fatalf("closed server err = %v", err)
	}
	if _, err := NewClient("", time.Second).Probe(context.Background()); err == nil {
		t.Fatal("empty endpoint should error")
	}
}

func TestClientCompressSuccess(t *testing.T) {
	var (
		method, path, contentType string
		body                      map[string]any
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		contentType = r.Header.Get("Content-Type")
		raw, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"text":"short"}`)
	}))
	defer srv.Close()
	client := NewClient(srv.URL+"/", time.Second)
	out, err := client.Compress(context.Background(), CompressRequest{
		Text:            "long text",
		Model:           "model-x",
		Quantize:        "int8",
		Rate:            0.5,
		ForceTokens:     []string{"\n", "Alice"},
		DropConsecutive: true,
	})
	if err != nil {
		t.Fatalf("Compress: %v", err)
	}
	if out != "short" {
		t.Fatalf("output = %q", out)
	}
	if method != http.MethodPost || path != "/compress" || contentType != "application/json" {
		t.Fatalf("request = %s %s ct=%s", method, path, contentType)
	}
	if body["text"] != "long text" || body["model"] != "model-x" || body["quantize"] != "int8" ||
		body["rate"] != 0.5 || body["drop_consecutive"] != true {
		t.Fatalf("body = %#v", body)
	}
	tokens, ok := body["force_tokens"].([]any)
	if !ok || len(tokens) != 2 || tokens[0] != "\n" || tokens[1] != "Alice" {
		t.Fatalf("force_tokens = %#v", body["force_tokens"])
	}
}

func TestClientCompressErrorsAndEmpty(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		switch r.URL.Path {
		case "/compress":
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "loading")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	client := NewClient(srv.URL, time.Second)

	out, err := client.Compress(context.Background(), CompressRequest{Text: "  "})
	if err != nil || out != "  " || calls != 0 {
		t.Fatalf("empty text = %q err=%v calls=%d", out, err, calls)
	}

	_, err = client.Compress(context.Background(), CompressRequest{Text: "hello"})
	if !errors.Is(err, ErrNotReady) || !strings.Contains(err.Error(), "loading") {
		t.Fatalf("503 err = %v", err)
	}

	srv500 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, "kaput")
	}))
	defer srv500.Close()
	_, err = NewClient(srv500.URL, time.Second).Compress(context.Background(), CompressRequest{Text: "hello"})
	if err == nil || errors.Is(err, ErrNotReady) || !strings.Contains(err.Error(), "500") {
		t.Fatalf("500 err = %v", err)
	}

	srvBad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "not json")
	}))
	defer srvBad.Close()
	_, err = NewClient(srvBad.URL, time.Second).Compress(context.Background(), CompressRequest{Text: "hello"})
	if err == nil {
		t.Fatal("invalid response should error")
	}

	srvLarge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(bytes.Repeat([]byte("a"), compressResponseLimit+10))
	}))
	defer srvLarge.Close()
	_, err = NewClient(srvLarge.URL, time.Second).Compress(context.Background(), CompressRequest{Text: "hello"})
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("oversized response err = %v", err)
	}

	_, err = NewClient("", time.Second).Compress(context.Background(), CompressRequest{Text: "hello"})
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("empty endpoint err = %v", err)
	}
}
