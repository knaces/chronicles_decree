package tokenizer_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

// TestCountKnownEncodings pins exact counts for known BPE encodings
// against reference strings, so a broken embedding of BPE ranks is
// caught immediately.
func TestCountKnownEncodings(t *testing.T) {
	t.Parallel()

	cases := []struct {
		enc  string
		text string
		want int
	}{
		{tokenizer.EncCl100k, "hello world", 2},
		{tokenizer.EncCl100k, "", 0},
		{tokenizer.EncO200k, "hello world", 2},
		{tokenizer.EncO200k, "  leading spaces", 3},
		{tokenizer.EncCl100k, "The quick brown fox jumps over the lazy dog.", 10},
	}
	for _, tc := range cases {
		c, err := tokenizer.ForConnection(api.ResolvedConnection{
			Tokenizer: tc.enc,
		})
		if err != nil {
			t.Fatalf("ForConnection(%s): %v", tc.enc, err)
		}
		if c.Encoding() != tc.enc {
			t.Errorf("enc %s: got encoding %s", tc.enc, c.Encoding())
		}
		if got := c.Count(tc.text); got != tc.want {
			t.Errorf("enc %s count(%q) = %d, want %d", tc.enc, tc.text, got, tc.want)
		}
	}
}

// TestModelInference verifies the model-name -> encoding inference:
// gpt-4o family -> o200k_base, gpt-4 family -> cl100k_base, unknown
// -> default cl100k_base via rune counter fallback.
func TestModelInference(t *testing.T) {
	t.Parallel()

	cases := []struct {
		model string
		want  string
	}{
		{"gpt-4o", tokenizer.EncO200k},
		{"gpt-4o-mini", tokenizer.EncO200k},
		{"gpt-4", tokenizer.EncCl100k},
		{"gpt-3.5-turbo", tokenizer.EncCl100k},
		{"some-unknown-model", tokenizer.DefaultEncoding},
	}
	for _, tc := range cases {
		c, err := tokenizer.ForConnection(api.ResolvedConnection{Model: tc.model})
		if err != nil {
			t.Fatalf("ForConnection(%s): %v", tc.model, err)
		}
		if c.Encoding() != tc.want {
			t.Errorf("model %q: encoding = %s, want %s", tc.model, c.Encoding(), tc.want)
		}
	}
}

// TestTokenizerOverridePrecedence verifies that the direct tokenizer
// override beats model inference, and that an unknown tokenizer falls
// back to runes without failing (counting must never block the Scroll).
func TestTokenizerOverridePrecedence(t *testing.T) {
	t.Parallel()

	// Explicit override wins over model inference.
	c, err := tokenizer.ForConnection(api.ResolvedConnection{
		Model:     "gpt-4o",
		Tokenizer: tokenizer.EncCl100k,
	})
	if err != nil {
		t.Fatalf("ForConnection: %v", err)
	}
	if c.Encoding() != tokenizer.EncCl100k {
		t.Errorf("tokenizer override ignored: encoding = %s", c.Encoding())
	}

	// Unknown tokenizer name: rune counter fallback, no error.
	c2, err := tokenizer.ForConnection(api.ResolvedConnection{
		Tokenizer: "llama3-sentencepiece",
	})
	if err != nil {
		t.Fatalf("ForConnection(unknown): %v", err)
	}
	if got := c2.Count("héllo"); got != 5 { // runes, not bytes: é = 1 rune
		t.Errorf("rune fallback count = %d, want 5", got)
	}

	// Neither model nor config: default encoding.
	c3, err := tokenizer.ForConnection(api.ResolvedConnection{})
	if err != nil {
		t.Fatalf("ForConnection(empty): %v", err)
	}
	if c3.Encoding() != tokenizer.DefaultEncoding {
		t.Errorf("empty connection encoding = %s, want default %s", c3.Encoding(), tokenizer.DefaultEncoding)
	}
}

// TestEndToEndViaStorage exercises the intended M3 wiring: a real
// connection row from App_Core.db resolves through storage, then
// counts with the encoding its own config/inference picked.
func TestEndToEndViaStorage(t *testing.T) {
	t.Parallel()

	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})
	m := api.New(store)
	ctx := context.Background()
	a, err := m.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://api.openai.com/v1", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "gpt-4o", APIID: a.ID,
		Config: &api.ConnectionConfig{Model: "gpt-4o"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	rc, err := m.ResolveConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	counter, err := tokenizer.ForConnection(rc)
	if err != nil {
		t.Fatalf("ForConnection: %v", err)
	}
	if counter.Encoding() != tokenizer.EncO200k {
		t.Errorf("encoding = %s, want o200k_base via gpt-4o inference", counter.Encoding())
	}
	if got := counter.Count("hello world"); got != 2 {
		t.Errorf("count = %d, want 2", got)
	}

	// Same connection with a direct tokenizer override: o200k inferred
	// model but cl100k configured -> cl100k wins. Chat knobs ride in
	// Params["chat"] (the chat system's section), not a typed field.
	chatSection := map[string]any{
		"temperature": 0.7,
		"top_p":       0.9,
		"max_tokens":  2048,
		"stop":        []string{"\n\nUser:"},
		"stream":      true,
		"path":        "/chat/completions",
	}
	conn2, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "override", APIID: a.ID,
		Config: &api.ConnectionConfig{
			Model:     "gpt-4o",
			Tokenizer: tokenizer.EncCl100k,
			Params:    map[string]any{api.SectionChat: chatSection},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection override: %v", err)
	}
	rc2, err := m.ResolveConnection(ctx, conn2.ID)
	if err != nil {
		t.Fatalf("ResolveConnection override: %v", err)
	}
	if rc2.Tokenizer != tokenizer.EncCl100k {
		t.Errorf("resolved tokenizer = %q, want %q", rc2.Tokenizer, tokenizer.EncCl100k)
	}
	sec, _ := rc2.Params[api.SectionChat].(map[string]any)
	if len(sec) == 0 {
		t.Errorf("chat section missing from resolved params: %v", rc2.Params)
	}
	if m, ok := sec["max_tokens"].(float64); !ok || int(m) != 2048 {
		t.Errorf("chat section max_tokens = %v, want 2048", sec["max_tokens"])
	}
	counter2, err := tokenizer.ForConnection(rc2)
	if err != nil {
		t.Fatalf("ForConnection override: %v", err)
	}
	if counter2.Encoding() != tokenizer.EncCl100k {
		t.Errorf("override encoding = %s, want cl100k_base", counter2.Encoding())
	}
}
