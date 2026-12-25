package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestUnexpectedUsageShapeKeepsReply(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"id\":\"r\",\"choices\":[{\"delta\":{\"content\":\"Once upon\"}}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":2,\"total_tokens\":14,\"cost\":{\"input_tokens_cost\":0.00001,\"output_tokens_cost\":0.00002,\"request_cost\":0.006,\"total_cost\":0.00603}}}\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	p, _ := DefaultRegistry().Get("openai")
	text, err := NewClient(Options{}).Chat(context.Background(), p, Endpoint{Mode: "api", BaseURL: srv.URL}, Auth{}, nil, &Request{Model: "sonar", Stream: true}, nil)
	if err != nil || text != "Once upon" {
		t.Fatalf("text=%q err=%v", text, err)
	}
}

func TestReasoningOutsideCompletionIsOutput(t *testing.T) {
	var w usageWire
	json.Unmarshal([]byte(`{"prompt_tokens":32,"completion_tokens":9,"total_tokens":135,"completion_tokens_details":{"reasoning_tokens":94}}`), &w)
	if u := w.usage(); u.CompletionTokens != 103 {
		t.Fatalf("billed output = %d, want 103 (total %d)", u.CompletionTokens, u.TotalTokens)
	}
}

func TestUsageCostShapes(t *testing.T) {
	for raw, want := range map[string]float64{`0.5`: 0.5, `"0.25"`: 0.25, `{"total_cost":0.006}`: 0.006} {
		var w usageWire
		if err := json.Unmarshal([]byte(`{"prompt_tokens":1,"cost":`+raw+`}`), &w); err != nil {
			t.Fatal(err)
		}
		if u := w.usage(); u.CostUSD == nil || *u.CostUSD != want {
			t.Fatalf("cost %s = %v, want %v", raw, u.CostUSD, want)
		}
	}
	var w usageWire
	if err := json.Unmarshal([]byte(`{"prompt_tokens":1,"cost":{"currency":"usd"}}`), &w); err != nil || w.usage().CostUSD != nil {
		t.Fatalf("a cost without a total is unknown, got %v err=%v", w.usage().CostUSD, err)
	}
}
