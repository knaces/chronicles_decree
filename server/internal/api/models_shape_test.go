package api

import "testing"

// DeepSeek and Anthropic each name the context size their own way.
func TestParseModelsContextNames(t *testing.T) {
	models, err := (&openAIProtocol{}).ParseModels([]byte(`{"data":[{"id":"a","context_window":128000},{"id":"b","max_input_tokens":200000}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if models[0].ContextWindow != 128000 || models[1].ContextWindow != 200000 {
		t.Fatalf("models = %+v", models)
	}
}

// OpenCode Go lists capabilities as objects and keeps limits and prices under
// its own keys; the whole list used to fail to decode.
func TestParseModelsWithObjectCapabilities(t *testing.T) {
	body := []byte(`{"object":"list","data":[{"id":"m","owned_by":"opencode",
		"modalities":{"input":["text","image/png"],"output":["text"]},
		"capabilities":{"tools":{"supported":true},"reasoning":{"supported":true,"effort":["low"]}},
		"limit":{"context":1000000,"output":384000},
		"cost":{"text":{"input":{"price":0.15,"cache":{"read":0.003}},"output":{"price":0.6}}}}]}`)
	models, err := (&openAIProtocol{}).ParseModels(body)
	if err != nil {
		t.Fatal(err)
	}
	m := models[0]
	if m.ContextWindow != 1000000 || m.MaxOutputTokens != 384000 || !m.SupportsVision || !m.SupportsReasoning ||
		m.InputCostPerMillion != 0.15 || m.OutputCostPerMillion != 0.6 {
		t.Fatalf("model = %+v", m)
	}
}
