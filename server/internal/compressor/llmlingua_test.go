package compressor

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

func TestLLMLinguaCompressSuccess(t *testing.T) {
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
		_, _ = io.WriteString(w, `{"text":"compressed result"}`)
	}))
	defer srv.Close()
	provider := NewLLMLingua(srv.URL, LLMLinguaOptions{
		Model:           "model-x",
		Quantize:        "int8",
		ForceTokens:     []string{"\n", "Alice"},
		DropConsecutive: true,
		Timeout:         time.Second,
	})
	if provider.Name() != "llmlingua2" {
		t.Fatalf("name = %q", provider.Name())
	}
	out, err := provider.Compress(context.Background(), "long input text", 0.5)
	if err != nil {
		t.Fatalf("Compress: %v", err)
	}
	if out != "compressed result" {
		t.Fatalf("output = %q", out)
	}
	if method != http.MethodPost || path != "/compress" || contentType != "application/json" {
		t.Fatalf("request = %s %s ct=%s", method, path, contentType)
	}
	if body["text"] != "long input text" || body["rate"] != 0.5 || body["model"] != "model-x" ||
		body["quantize"] != "int8" || body["drop_consecutive"] != true {
		t.Fatalf("body = %#v", body)
	}
	tokens, ok := body["force_tokens"].([]any)
	if !ok || len(tokens) != 2 || tokens[0] != "\n" || tokens[1] != "Alice" {
		t.Fatalf("force_tokens = %#v", body["force_tokens"])
	}

	// Endpoint may already include /compress; force_tokens nil becomes [].
	var fullPath string
	var fullBody map[string]any
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fullPath = r.URL.Path
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &fullBody)
		_, _ = io.WriteString(w, `{"text":"ok"}`)
	}))
	defer srv2.Close()
	p2 := NewLLMLingua(srv2.URL+"/compress", LLMLinguaOptions{Model: "m", Timeout: time.Second})
	if _, err := p2.Compress(context.Background(), "hello", 0.4); err != nil {
		t.Fatalf("full suffix compress: %v", err)
	}
	if fullPath != "/compress" {
		t.Fatalf("full suffix path = %q", fullPath)
	}
	if tokens, ok := fullBody["force_tokens"].([]any); !ok || len(tokens) != 0 {
		t.Fatalf("nil force tokens serialized as %#v", fullBody["force_tokens"])
	}
}

func TestLLMLinguaErrorsAndEmpty(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path == "/empty" {
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = io.WriteString(w, "not ready")
	}))
	defer srv.Close()
	provider := NewLLMLingua(srv.URL, LLMLinguaOptions{Timeout: time.Second})
	if _, err := provider.Compress(context.Background(), "   ", 0.5); err != nil || calls != 0 {
		t.Fatalf("empty input err=%v calls=%d", err, calls)
	}
	text := "original text"
	out, err := provider.Compress(context.Background(), text, 0.5)
	if err == nil || out != text || !errors.Is(err, errNotReady) {
		t.Fatalf("503 out=%q err=%v", out, err)
	}

	srvBad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, "bad input")
	}))
	defer srvBad.Close()
	out, err = NewLLMLingua(srvBad.URL, LLMLinguaOptions{Timeout: time.Second}).Compress(context.Background(), text, 0.5)
	if err == nil || out != text || !strings.Contains(err.Error(), "400") {
		t.Fatalf("400 out=%q err=%v", out, err)
	}

	srvJSON := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "not json")
	}))
	defer srvJSON.Close()
	out, err = NewLLMLingua(srvJSON.URL, LLMLinguaOptions{Timeout: time.Second}).Compress(context.Background(), text, 0.5)
	if err == nil || out != text {
		t.Fatalf("bad json out=%q err=%v", out, err)
	}

	srvEmpty := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"text":"   "}`)
	}))
	defer srvEmpty.Close()
	out, err = NewLLMLingua(srvEmpty.URL, LLMLinguaOptions{Timeout: time.Second}).Compress(context.Background(), text, 0.5)
	if err == nil || out != text || !strings.Contains(err.Error(), "empty") {
		t.Fatalf("empty response out=%q err=%v", out, err)
	}

	srvLarge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(bytes.Repeat([]byte("a"), llmResponseLimit+10))
	}))
	defer srvLarge.Close()
	out, err = NewLLMLingua(srvLarge.URL, LLMLinguaOptions{Timeout: time.Second}).Compress(context.Background(), text, 0.5)
	if err == nil || out != text || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("large response out=%q err=%v", out, err)
	}

	out, err = NewLLMLingua("", LLMLinguaOptions{}).Compress(context.Background(), text, 0.5)
	if err == nil || out != text {
		t.Fatalf("missing endpoint out=%q err=%v", out, err)
	}

	srvClosed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	closedProvider := NewLLMLingua(srvClosed.URL, LLMLinguaOptions{Timeout: time.Second})
	srvClosed.Close()
	out, err = closedProvider.Compress(context.Background(), text, 0.5)
	if err == nil || out != text {
		t.Fatalf("transport error out=%q err=%v", out, err)
	}
}
