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
		{Prompt: "hero portrait", NegativePrompt: "blurry", Prefix: "fantasy oil painting,",
			CurrentScene: "tavern", User: "Knace", FocusNPC: "Mira", Path: "/images/generations"},
		{RequestJSON: json.RawMessage(`{"size":"1024x1024"}`)},
	}
	for i, opts := range good {
		if err := opts.Validate(); err != nil {
			t.Errorf("case %d (%+v): unexpected error %v", i, opts, err)
		}
	}
}

func ptrInt64(v int64) *int64 { return &v }
