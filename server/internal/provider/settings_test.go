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
		api.KeepSettings(req.Typed, m.ModelSettings(row, model))
		if len(req.Typed) != want || req.Params["top_a"] != 0.2 {
			t.Errorf("%s: typed %v params %v", model, req.Typed, req.Params)
		}
	}
	if len(stored) != 4 {
		t.Errorf("stored options changed: %v", stored)
	}
	if got := m.ModelSettings(API{Protocol: api.ProtocolOpenAI, BaseURL: "https://api.openai.com/v1"}, "m"); len(got) == 0 {
		t.Error("OpenAI's own address is not known")
	}
}
