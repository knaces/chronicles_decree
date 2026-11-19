package api_test

import (
	"encoding/json"
	"testing"

	"chronicles-decree/server/src/api"
)

// TestBuildRequestBodyOpenAI pins the OpenAI-compatible wire body: typed
// options first, extension params, then request_json last.
func TestBuildRequestBodyOpenAI(t *testing.T) {
	rc := api.ResolvedConnection{
		API: api.ProviderOpenAI, Model: "gpt-test",
		Params: map[string]any{"custom": "yes", api.SectionChat: map[string]any{"temperature": 9}},
	}
	body := api.BuildRequestBody(rc,
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{
			Stream: true, Temperature: 0.7, MaxTokens: 32,
			RequestJSON: json.RawMessage(`{"custom":"override"}`),
		})
	if body["model"] != "gpt-test" || body["stream"] != true || body["temperature"] != 0.7 ||
		body["max_tokens"] != 32 {
		t.Fatalf("body = %v", body)
	}
	if body["custom"] != "override" {
		t.Fatalf("request_json did not win: %v", body["custom"])
	}
	if _, ok := body[api.SectionChat]; ok {
		t.Fatalf("chat section leaked into the body: %v", body)
	}
	msgs, _ := body["messages"].([]api.Message)
	if len(msgs) != 1 || msgs[0].Content != "hi" {
		t.Fatalf("messages = %v", body["messages"])
	}
}

// TestBuildRequestBodyKobold pins the native prompt-template body.
func TestBuildRequestBodyKobold(t *testing.T) {
	rc := api.ResolvedConnection{
		API: api.ProviderKoboldCpp, Model: "local",
		ProviderConfig: json.RawMessage(`{"prompt_template":"{{system}}|{{messages}}","rep_pen":1.1}`),
	}
	body := api.BuildRequestBody(rc,
		[]api.Message{{Role: "system", Content: "sys"}, {Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: false, MaxTokens: 16})
	prompt, _ := body["prompt"].(string)
	if prompt != "sys|User: hi" {
		t.Fatalf("prompt = %q", prompt)
	}
	if body["max_length"] != 16 || body["rep_pen"] != 1.1 || body["stream"] != false {
		t.Fatalf("body = %v", body)
	}
}

// TestUnknownProtocolFallsBackToOpenAI pins the compatibility fallback for
// rows whose protocol predates the registry.
func TestUnknownProtocolFallsBackToOpenAI(t *testing.T) {
	rc := api.ResolvedConnection{API: "some-future-protocol", Model: "m"}
	body := api.BuildRequestBody(rc, []api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: true})
	if body["model"] != "m" || body["stream"] != true {
		t.Fatalf("fallback body = %v", body)
	}
	if _, ok := body["prompt"]; ok {
		t.Fatalf("fallback used the kobold shape: %v", body)
	}
}
