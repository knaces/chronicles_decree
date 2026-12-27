package api

import (
	"math"
	"testing"
)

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
		m.InputCostPerMillion != 0.15 || m.OutputCostPerMillion != 0.6 || m.CachedInputCostPerMillion != 0.003 {
		t.Fatalf("model = %+v", m)
	}
}

// Each list names prices its own way; what tells no price stays empty.
func TestParseModelsPrices(t *testing.T) {
	models, err := (&openAIProtocol{}).ParseModels([]byte(`{"data":[
		{"id":"openrouter","pricing":{"prompt":"0.000003","completion":"0.000015","input_cache_read":"0.0000003"}},
		{"id":"openrouter/auto","pricing":{"prompt":"-1","completion":"-1"}},
		{"id":"nanogpt","pricing":{"prompt":3,"completion":15,"unit":"per_million_tokens","cacheReadInputPer1kTokens":0.0003},
			"subscription":{"included":true,"inputTokenMultiplier":2}},
		{"id":"nanogpt-paid","pricing":{"prompt":3,"completion":15,"unit":"per_million_tokens"},"subscription":{"included":false,"inputTokenMultiplier":1}},
		{"id":"chutes","price":{"input":{"usd":0.04},"output":{"usd":0.146},"input_cache_read":{"usd":0.0108}},"pricing":{"prompt":0.04,"completion":0.146}},
		{"id":"no-unit","pricing":{"prompt":0.04,"completion":0.146}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]Model{}
	for _, m := range models {
		byID[m.ID] = m
	}
	near := func(got, want float64) bool { return math.Abs(got-want) < 1e-9 }
	for id, want := range map[string][3]float64{
		"openrouter": {3, 15, 0.3}, "openrouter/auto": {}, "nanogpt": {3, 15, 0.3}, "nanogpt-paid": {3, 15, 0},
		"chutes": {0.04, 0.146, 0.0108}, "no-unit": {},
	} {
		m := byID[id]
		if !near(m.InputCostPerMillion, want[0]) || !near(m.OutputCostPerMillion, want[1]) || !near(m.CachedInputCostPerMillion, want[2]) {
			t.Errorf("%s = %+v, want %v", m.ID, m, want)
		}
	}
	if m := byID["nanogpt"]; m.SubscriptionIncluded == nil || !*m.SubscriptionIncluded || m.SubscriptionInputMultiplier != 2 {
		t.Errorf("included = %+v", m)
	}
	if m := byID["nanogpt-paid"]; m.SubscriptionIncluded == nil || *m.SubscriptionIncluded || m.SubscriptionInputMultiplier != 0 {
		t.Errorf("paid = %+v", m)
	}
	if m := byID["openrouter"]; m.SubscriptionIncluded != nil {
		t.Errorf("no plan = %+v", m)
	}
}

// Direct providers state limits, prices and abilities under names of their own.
func TestParseModelsOfDirectProviders(t *testing.T) {
	models, err := (&openAIProtocol{}).ParseModels([]byte(`{"data":[
		{"id":"xai","context_length":256000,"prompt_text_token_price":12500,"cached_prompt_text_token_price":2000,"completion_text_token_price":25000,"input_modalities":["text","image"]},
		{"id":"novita","context_size":131072,"max_output_tokens":32768,"input_token_price_per_m":2700,"output_token_price_per_m":11000},
		{"id":"deepinfra","metadata":{"context_length":163840,"pricing":{"input_tokens":0.26,"output_tokens":0.38,"cache_read_tokens":0.13}}},
		{"id":"moonshot","context_length":262144,"supports_image_in":true,"supports_reasoning":true},
		{"id":"groq","context_window":131072,"max_completion_tokens":65536},
		{"id":"mancer","architecture":"LLaMA 2","limits":{"context":8192,"completion":4096},"pricing":{"prompt":0.12,"completion":0.2}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	near := func(got, want float64) bool { return math.Abs(got-want) < 1e-9 }
	byID := map[string]Model{}
	for _, m := range models {
		byID[m.ID] = m
	}
	for id, want := range map[string]struct {
		context, output   int64
		in, out, cached   float64
		vision, reasoning bool
	}{
		"xai":       {256000, 0, 1.25, 2.5, 0.2, true, false},
		"novita":    {131072, 32768, 0.27, 1.1, 0, false, false},
		"deepinfra": {163840, 0, 0.26, 0.38, 0.13, false, false},
		"moonshot":  {262144, 0, 0, 0, 0, true, true},
		"mancer":    {8192, 4096, 0, 0, 0, false, false},
		"groq":      {131072, 65536, 0, 0, 0, false, false},
	} {
		m := byID[id]
		if m.ContextWindow != want.context || m.MaxOutputTokens != want.output || !near(m.InputCostPerMillion, want.in) ||
			!near(m.OutputCostPerMillion, want.out) || !near(m.CachedInputCostPerMillion, want.cached) ||
			m.SupportsVision != want.vision || m.SupportsReasoning != want.reasoning {
			t.Errorf("%s = %+v", id, m)
		}
	}
}
