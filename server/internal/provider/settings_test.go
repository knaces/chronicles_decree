package provider

import (
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
)

// A setting the model does not take stays stored and is not sent.
func TestSettingsTheModelDoesNotTakeAreNotSent(t *testing.T) {
	t.Parallel()
	m := &Manager{reg: api.DefaultRegistry(), models: modelinfo.New(t.TempDir(), nil, nil)}
	m.models.RememberListed("a", map[string]modelinfo.Listed{"listed": {Settings: []string{"temperature"}}})
	row := API{ID: "a", Protocol: api.ProtocolOpenRouter}
	stored := map[string]any{"temperature": 0.8, "top_a": 0.1, "max_tokens": 9, "extra_params": map[string]any{"top_a": 0.2}}
	for model, want := range map[string]int{"listed": 2, "unknown": 3} {
		req, err := buildChatRequest(Connection{Model: model, Options: stored}, OpenChatRequest{})
		if err != nil {
			t.Fatal(err)
		}
		api.KeepSettings(req.Typed, m.sentSettings(row, model))
		if len(req.Typed) != want || req.Params["top_a"] != 0.2 {
			t.Errorf("%s: typed %v params %v", model, req.Typed, req.Params)
		}
	}
	if len(stored) != 4 {
		t.Errorf("stored options changed: %v", stored)
	}
	// What the user chose about the reasoning goes out although the list leaves it
	// out, but not to an address that refuses it. The list itself stays as it is.
	openAI := API{Protocol: api.ProtocolOpenAI, BaseURL: "https://api.openai.com/v1"}
	for _, tc := range []struct {
		row  API
		sent bool
	}{{row, true}, {openAI, false}, {API{Protocol: api.ProtocolChatGPT}, false}} {
		typed := map[string]any{"include_reasoning": true, "top_a": 0.1}
		api.KeepSettings(typed, m.sentSettings(tc.row, "listed"))
		if _, sent := typed["include_reasoning"]; sent != tc.sent || typed["top_a"] != nil {
			t.Errorf("%s: sent %v", tc.row.Protocol, typed)
		}
	}
	if got := m.ModelSettings(row, "listed"); len(got) != 1 {
		t.Errorf("listed settings changed: %v", got)
	}
	if got := m.ModelSettings(API{Protocol: api.ProtocolOpenAI, BaseURL: "https://api.openai.com/v1"}, "m"); len(got) == 0 {
		t.Error("OpenAI's own address is not known")
	}
}

// OpenAI's reasoning models refuse max_tokens; others may know no other name.
func TestOpenAIGetsTheNewNameOfTheReplyLimit(t *testing.T) {
	fields := map[string]any{"max_tokens": 9, "seed": 1}
	nameCompletionLimit(fields)
	if fields["max_completion_tokens"] != 9 || len(fields) != 2 {
		t.Errorf("fields = %v", fields)
	}
	if !isOpenAI("https://api.openai.com/v1") || isOpenAI("https://openrouter.ai/api/v1") {
		t.Error("hosts")
	}
}
