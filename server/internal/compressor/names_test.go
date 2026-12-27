package compressor

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestNameWords(t *testing.T) {
	got := NameWords([]string{"Ada Lovelace", "The Traveller", `Jean-Luc "Ace" O'Brien`, "Ada", "J. of Arc", ""})
	want := []string{"Ada", "Lovelace", "Traveller", "Jean-Luc", "Jean", "Luc", "Ace", "O'Brien", "Arc"}
	if !slices.Equal(got, want) {
		t.Fatalf("NameWords = %q, want %q", got, want)
	}
}

func TestSidecarSendsKeptWordsAfterForceTokens(t *testing.T) {
	var sent []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req llmRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		sent = req.ForceTokens
		_, _ = w.Write([]byte(`{"text":"x"}`))
	}))
	defer srv.Close()
	p := NewLLMLingua(srv.URL, LLMLinguaOptions{ForceTokens: []string{"not"}})
	if _, err := p.Compress(WithKeepWords(context.Background(), []string{"Ada"}), "some text", 0.5); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(sent, []string{"not", "Ada"}) {
		t.Fatalf("force_tokens = %q", sent)
	}
	if _, err := p.Compress(context.Background(), "some text", 0.5); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(sent, []string{"not"}) {
		t.Fatalf("names leaked into the next call: %q", sent)
	}
}
