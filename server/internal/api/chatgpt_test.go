package api

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestChatGPTFrame(t *testing.T) {
	p := chatGPTProtocol{}
	frame := func(messages ...Message) map[string]any {
		body, err := p.Frame(&Request{Model: "m", Messages: messages})
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(body)
		out := map[string]any{}
		_ = json.Unmarshal(raw, &out)
		return out
	}
	item := func(role string, content any) any { return map[string]any{"role": role, "content": content} }

	got := frame(
		Message{Role: "system", Content: "a"}, Message{Role: "system", Content: "b"},
		Message{Role: "user", Content: "hi", Files: []File{{Name: "x.pdf", Data: "QQ=="}}},
		Message{Role: "assistant", Content: "yo"}, Message{Role: "system", Content: "tail"},
	)
	want := map[string]any{
		"model": "m", "store": false, "stream": true, "instructions": "a\n\nb",
		"input": []any{
			item("user", []any{
				map[string]any{"type": "input_text", "text": "hi"},
				map[string]any{"type": "input_file", "filename": "x.pdf", "file_data": "data:application/pdf;base64,QQ=="},
			}),
			item("assistant", "yo"), item("developer", "tail"),
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("body = %v", got)
	}
	got = frame(Message{Role: "system", Content: "only"})
	if got["instructions"] != nil || !reflect.DeepEqual(got["input"], []any{item("developer", "only")}) {
		t.Fatalf("body = %v", got)
	}

	params := p.MapTyped(map[string]any{"temperature": 1, "max_tokens": 9, "previous_response_id": "x", "reasoning_effort": "low", "prompt_cache_key": "k"})
	if !reflect.DeepEqual(params, map[string]any{"reasoning": map[string]any{"effort": "low"}, "prompt_cache_key": "k"}) {
		t.Fatalf("params = %v", params)
	}
}

func parseChatGPT(frames ...string) ([]StreamEvent, error) {
	var events []StreamEvent
	err := chatGPTProtocol{}.ParseChat(true, strings.NewReader("data: "+strings.Join(frames, "\n\ndata: ")+"\n\n"),
		func(e StreamEvent) error { events = append(events, e); return nil })
	return events, err
}

func streamError(events []StreamEvent, err error) *UpstreamError {
	var out *UpstreamError
	if errors.As(err, &out) {
		return out
	}
	for _, e := range events {
		if errors.As(e.Err, &out) {
			return out
		}
	}
	return nil
}

func TestChatGPTStream(t *testing.T) {
	events, err := parseChatGPT(
		`{"type":"response.created","response":{"id":"r"}}`,
		`{"type":"response.reasoning_summary_text.delta","delta":"hm"}`,
		`{"type":"response.output_text.delta","delta":"Hel"}`,
		`{"type":"response.output_text.delta","delta":"lo"}`,
		`{"type":"response.completed","response":{"id":"r","model":"served","usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":80},"output_tokens":5,"output_tokens_details":{"reasoning_tokens":2},"total_tokens":105}}}`,
	)
	if err != nil {
		t.Fatal(err)
	}
	text, reasoning := "", ""
	var usage *Usage
	var done StreamEvent
	for _, e := range events {
		switch e.Kind {
		case "text":
			text += e.Text
		case "reasoning":
			reasoning += e.Text
		case "usage":
			usage, _ = e.Usage.(*Usage)
		case "done":
			done = e
		}
	}
	if text != "Hello" || reasoning != "hm" || done.ResponseID != "r" || done.FinishReason != "stop" || done.ServedModel != "served" ||
		usage == nil || usage.PromptTokens != 100 || usage.CacheReadTokens != 80 || usage.CompletionTokens != 5 || usage.ReasoningTokens != 2 {
		t.Fatalf("events = %+v usage = %+v", events, usage)
	}

	for name, tc := range map[string]struct{ frame, code string }{
		"failed": {`{"type":"response.failed","response":{"error":{"code":"` + planLimitCode + `","message":"limit"}}}`, planLimitCode},
		"error":  {`{"type":"error","error":{"code":"` + planLimitCode + `","message":"limit"}}`, planLimitCode},
		"flat":   {`{"type":"error","code":"` + planLimitCode + `","message":"limit"}`, planLimitCode},
		"cut":    {`{"type":"response.output_text.delta","delta":"Hel"}`, ""},
	} {
		events, err := parseChatGPT(tc.frame)
		got := streamError(events, err)
		if got == nil || got.Code != tc.code {
			t.Errorf("%s: err = %+v events = %+v", name, got, events)
		} else if tc.code != "" && got.Retryable() {
			t.Errorf("%s: a used up plan is tried again", name)
		}
	}
}

func TestChatGPTModels(t *testing.T) {
	models, err := chatGPTProtocol{}.ParseModels([]byte(`{"models":[
		{"slug":"a","display_name":"A","visibility":"list","context_window":272000,"input_modalities":["text","image"],
			"supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},
		{"slug":"hidden","visibility":"hide"},{"slug":"b","visibility":"list"}]}`))
	if err != nil || len(models) != 2 {
		t.Fatalf("models = %+v, %v", models, err)
	}
	if a := models[0]; a.ID != "a" || a.ContextWindow != 272000 || !a.SupportsVision || !reflect.DeepEqual(a.ReasoningEfforts, []string{"low", "high"}) {
		t.Fatalf("model = %+v", a)
	}
	if b := models[1]; b.ID != "b" || b.SupportsReasoning {
		t.Fatalf("model = %+v", b)
	}
	if _, err := (chatGPTProtocol{}).ParseModels([]byte(`{"data":[]}`)); err == nil {
		t.Fatal("another list was taken")
	}
}
