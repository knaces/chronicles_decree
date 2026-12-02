package api_test

import (
	"encoding/json"
	"testing"

	"chronicles-decree/server/src/api"
)

// TestChatOptionsValidation pins the soft validation contract: obvious
// garbage errors, exotic-but-valid setups pass untouched. These types
// are reference shapes for the chat/image systems (their option
// objects ride in Params sections) — this only pins Validate() itself.
func TestChatOptionsValidation(t *testing.T) {
	t.Parallel()

	bad := []api.ChatOptions{
		{Temperature: 3},
		{TopP: 1.5},
		{MinP: 1.5},
		{TopA: -0.1},
		{TopK: -5},
		{RepetitionPenalty: 2.5},
		{ContextSize: -1},
		{MaxTokens: -1},
		{FrequencyPenalty: 2.5},
		{PresencePenalty: -3},
		{ReasoningEffort: "extreme"},
		{ReasoningMinTokens: -1},
		{ReasoningMaxTokens: -1},
		{ReasoningMinTokens: 100, ReasoningMaxTokens: 50},
		{TimeoutSecs: -5},
		{Path: "chat/completions"},
		{RequestJSON: json.RawMessage(`{not json`)},
	}
	for i, opts := range bad {
		if err := opts.Validate(); err == nil {
			t.Errorf("case %d (%+v): expected validation error", i, opts)
		}
	}

	good := []api.ChatOptions{
		{},
		{Temperature: 2, TopP: 1, TopK: 40, MinP: 0.1, TopA: 0.2, RepetitionPenalty: 1.1},
		{ContextSize: 0, MaxTokens: 4096, FrequencyPenalty: 2, PresencePenalty: -2},
		{ReasoningEffort: "high", RequestReasoning: true, Stream: true},
		{ReasoningEffort: "none"},
		{ReasoningEffort: "minimal"},
		{ReasoningEffort: "xhigh"},
		{ReasoningEffort: "max"},
		{ReasoningMinTokens: 100, ReasoningMaxTokens: 200},
		{Path: "/v1/chat/completions", Seed: ptrInt64(42)},
		{RequestJSON: json.RawMessage(`{"logprobs":2,"top_logprobs":2}`)},
	}
	for i, opts := range good {
		if err := opts.Validate(); err != nil {
			t.Errorf("case %d (%+v): unexpected error %v", i, opts, err)
		}
	}
}

// TestCacheIdentity pins the one provider cache-identity formula: base URL,
// secret account, and model are all identity-bearing, and row ids never are.
func TestCacheIdentity(t *testing.T) {
	t.Parallel()

	base := api.ResolvedConnection{ID: 7, Connection: "http://host/v1", Model: "m"}
	id := base.CacheIdentity("alice")
	if id != "http://host/v1\x00alice\x00m" {
		t.Fatalf("identity = %q", id)
	}
	if base.CacheIdentity("") != "http://host/v1\x00\x00m" {
		t.Fatalf("empty account identity = %q", base.CacheIdentity(""))
	}
	other := api.ResolvedConnection{ID: 99, Connection: "http://host/v1", Model: "m"}
	if other.CacheIdentity("alice") != id {
		t.Fatal("row id changed the identity")
	}
	if (api.ResolvedConnection{Connection: "http://host/v1", Model: "other"}).CacheIdentity("alice") == id {
		t.Fatal("model did not change the identity")
	}
	if (api.ResolvedConnection{Connection: "http://other/v1", Model: "m"}).CacheIdentity("alice") == id {
		t.Fatal("connection did not change the identity")
	}
	if (api.ResolvedConnection{Connection: "http://host/v1", Model: "m"}).CacheIdentity("bob") == id {
		t.Fatal("account did not change the identity")
	}
}

// TestCacheKey pins the cache-variant contract: sampling/limit edits keep the
// same key, reasoning and router/body overrides split it, and whitespace-only
// raw JSON edits are canonicalized away.
func TestCacheKey(t *testing.T) {
	t.Parallel()

	base := api.ResolvedConnection{Connection: "http://host/v1", Model: "m"}
	opts := api.ChatOptions{Stream: true}
	key := base.CacheKey("alice", opts)
	if key == "" || key == base.CacheIdentity("alice") {
		t.Fatalf("cache key = %q", key)
	}
	if key != base.CacheKey("alice", api.ChatOptions{
		Temperature: 0.9, TopP: 0.5, TopK: 40, MinP: 0.1, TopA: 0.2,
		FrequencyPenalty: 0.3, PresencePenalty: 0.4, RepetitionPenalty: 1.2,
		Seed: ptrInt64(7), Stop: []string{"STOP"},
		MaxTokens: 256, MaxCompletionTokens: 512, ContextSize: 32000,
		TimeoutSecs: 30, Path: "/v1/chat/completions", Stream: false,
	}) {
		t.Fatal("sampling/limit options split the cache key")
	}
	if key == base.CacheKey("alice", api.ChatOptions{ReasoningEffort: "high"}) {
		t.Fatal("reasoning_effort kept the cache key")
	}
	if key == base.CacheKey("alice", api.ChatOptions{ReasoningMinTokens: 100}) {
		t.Fatal("reasoning_min_tokens kept the cache key")
	}
	if key == base.CacheKey("alice", api.ChatOptions{ReasoningMaxTokens: 200}) {
		t.Fatal("reasoning_max_tokens kept the cache key")
	}
	if key == base.CacheKey("alice", api.ChatOptions{RequestReasoning: true}) {
		t.Fatal("request_reasoning kept the cache key")
	}
	if key == (api.ResolvedConnection{Connection: "http://host/v1", Model: "m", UpstreamProvider: "pinned"}).CacheKey("alice", opts) {
		t.Fatal("upstream_provider kept the cache key")
	}
	if key == (api.ResolvedConnection{Connection: "http://host/v1", Model: "m", ProviderSticky: true}).CacheKey("alice", opts) {
		t.Fatal("provider_sticky kept the cache key")
	}
	if key == base.CacheKey("bob", opts) {
		t.Fatal("account did not split the cache key")
	}

	rawA := base.CacheKey("alice", api.ChatOptions{RequestJSON: json.RawMessage(`{"a":1,"b":[true,2]}`)})
	rawB := base.CacheKey("alice", api.ChatOptions{RequestJSON: json.RawMessage("{ \"b\" : [ true , 2 ] , \"a\" : 1 }")})
	if rawA != rawB {
		t.Fatalf("whitespace-only request_json split the key: %q vs %q", rawA, rawB)
	}
	if rawA == base.CacheKey("alice", api.ChatOptions{RequestJSON: json.RawMessage(`{"a":2}`)}) {
		t.Fatal("different request_json kept the cache key")
	}

	cfgA := api.ResolvedConnection{Connection: "http://host/v1", Model: "m", ProviderConfig: json.RawMessage(`{"template":"x","n":1}`)}
	cfgB := api.ResolvedConnection{Connection: "http://host/v1", Model: "m", ProviderConfig: json.RawMessage(`{ "n" : 1 , "template" : "x" }`)}
	if cfgA.CacheKey("alice", opts) != cfgB.CacheKey("alice", opts) {
		t.Fatal("whitespace-only provider_config split the key")
	}
	if cfgA.CacheKey("alice", opts) == base.CacheKey("alice", opts) {
		t.Fatal("provider_config kept the cache key")
	}
}

// TestChatOptionsFromParams pins the one connection-options parser used by
// chat, guided generation, and context readers: streaming defaults on, the
// section's explicit values (including "stream": false) win, and a missing
// section leaves provider defaults.
func TestChatOptionsFromParams(t *testing.T) {
	t.Parallel()

	params := map[string]any{api.SectionChat: map[string]any{
		"temperature":  0.4,
		"max_tokens":   1536,
		"context_size": 32000,
		"stream":       false,
	}}
	opts := api.ChatOptionsFromParams(params)
	if opts.Temperature != 0.4 || opts.MaxTokens != 1536 || opts.ContextSize != 32000 {
		t.Fatalf("options = %+v", opts)
	}
	if opts.Stream {
		t.Fatal("explicit stream=false was lost")
	}

	rc := api.ResolvedConnection{Params: params}
	if got := rc.ChatOptions(); got.MaxTokens != 1536 || got.Stream {
		t.Fatalf("connection options = %+v", got)
	}

	if defaults := api.ChatOptionsFromParams(nil); !defaults.Stream || defaults.MaxTokens != 0 {
		t.Fatalf("defaults = %+v", defaults)
	}
}

// TestOutputCap pins the one completion-cap definition shared by guided fit,
// guided preview, and the Kobold max_length mapping.
func TestOutputCap(t *testing.T) {
	t.Parallel()
	cases := []struct {
		max, completion, want int
	}{
		{0, 0, 0},
		{512, 0, 512},
		{0, 768, 768},
		{512, 768, 768},
		{768, 512, 768},
	}
	for _, c := range cases {
		opts := api.ChatOptions{MaxTokens: c.max, MaxCompletionTokens: c.completion}
		if got := opts.OutputCap(); got != c.want {
			t.Errorf("OutputCap(max=%d, completion=%d) = %d, want %d", c.max, c.completion, got, c.want)
		}
	}
}

// TestImageOptionsValidation pins ImageOptions validation.
func TestImageOptionsValidation(t *testing.T) {
	t.Parallel()

	bad := []api.ImageOptions{
		{Path: "images/generations"},
		{TimeoutSecs: -1},
		{RequestJSON: json.RawMessage(`{oops`)},
	}
	for i, opts := range bad {
		if err := opts.Validate(); err == nil {
			t.Errorf("case %d (%+v): expected validation error", i, opts)
		}
	}

	good := []api.ImageOptions{
		{},
		{Path: "/images/generations", Provider: "openai", TimeoutSecs: 30},
		{RequestJSON: json.RawMessage(`{"size":"1024x1024"}`)},
	}
	for i, opts := range good {
		if err := opts.Validate(); err != nil {
			t.Errorf("case %d (%+v): unexpected error %v", i, opts, err)
		}
	}
}

// TestImageOptionsFromParams pins the one image-section parser: a missing or
// malformed section leaves provider defaults, and a valid section round-trips.
func TestImageOptionsFromParams(t *testing.T) {
	t.Parallel()

	if got := api.ImageOptionsFromParams(nil); got.Provider != "" || got.Path != "" {
		t.Fatalf("missing section = %+v", got)
	}
	if got := api.ImageOptionsFromParams(map[string]any{api.SectionImage: "garbage"}); got.Provider != "" || got.Path != "" || got.TimeoutSecs != 0 {
		t.Fatalf("malformed section = %+v", got)
	}

	params := map[string]any{api.SectionImage: map[string]any{
		"provider":     "openai",
		"path":         "/v1/images/generations",
		"timeout_secs": 45.0,
	}}
	opts := api.ImageOptionsFromParams(params)
	if opts.Provider != "openai" || opts.Path != "/v1/images/generations" || opts.TimeoutSecs != 45 {
		t.Fatalf("options = %+v", opts)
	}
	if got := (api.ResolvedConnection{Params: params}).ImageOptions(); got.Provider != opts.Provider || got.Path != opts.Path || got.TimeoutSecs != opts.TimeoutSecs {
		t.Fatalf("connection options = %+v, want %+v", got, opts)
	}
}

func ptrInt64(v int64) *int64 { return &v }
