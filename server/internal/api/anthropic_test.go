package api

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func anthropicBody(t *testing.T, req *Request) map[string]any {
	t.Helper()
	body, err := buildBody(anthropicProtocol{}, req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(body)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return out
}

func wantJSON(t *testing.T, name string, got any, want string) {
	t.Helper()
	var value any
	if err := json.Unmarshal([]byte(want), &value); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, value) {
		raw, _ := json.Marshal(got)
		t.Errorf("%s\n got %s\nwant %s", name, raw, want)
	}
}

func TestAnthropicFrame(t *testing.T) {
	const greeting = "Welcome."
	rules, lore := "rules\n\nlore", "\n\nstate"
	body := anthropicBody(t, &Request{
		Model: "claude-opus-5-6", Stream: true, CacheControl: &CacheControl{TTL: CacheTTLShort},
		Messages: []Message{
			{Role: "system", Content: rules + lore, CacheBreaks: []int{5, len(rules)}},
			{Role: "assistant", Content: greeting},
			{Role: "user", Content: "hi"},
			{Role: "assistant", Content: "yo", CacheBreaks: []int{2}},
			{Role: "system", Content: "post"},
			{Role: "user", Content: "go on"},
		},
	})
	wantJSON(t, "system", body["system"], `[{"type":"text","text":"rules","cache_control":{"type":"ephemeral"}},
		{"type":"text","text":"\n\nlore","cache_control":{"type":"ephemeral"}},{"type":"text","text":"\n\nstate"}]`)
	wantJSON(t, "messages", body["messages"], `[{"role":"user","content":[{"type":"text","text":"."}]},
		{"role":"assistant","content":[{"type":"text","text":"Welcome."}]},
		{"role":"user","content":[{"type":"text","text":"hi"}]},
		{"role":"assistant","content":[{"type":"text","text":"yo","cache_control":{"type":"ephemeral"}}]},
		{"role":"user","content":[{"type":"text","text":"post"},{"type":"text","text":"\n\ngo on"}]}]`)
	if body["stream"] != true || body["max_tokens"] != float64(anthropicReply) {
		t.Errorf("body = %v", body)
	}

	body = anthropicBody(t, &Request{Model: "claude-opus-5-6", ReplyRoom: 9, Messages: []Message{
		{Role: "system", Content: "only", CacheBreaks: []int{4}},
	}, Overrides: map[string]any{"max_tokens": 1}})
	wantJSON(t, "instructions alone", body["messages"], `[{"role":"user","content":[{"type":"text","text":"only"}]}]`)
	if body["system"] != nil || body["max_tokens"] != 1.0 {
		t.Errorf("body = %v", body)
	}

	body = anthropicBody(t, &Request{Model: "claude-opus-5-6", CacheControl: &CacheControl{TTL: CacheTTLLong}, Messages: []Message{
		{Role: "user", Content: "a\n \nb\n", CacheBreaks: []int{1, 3, 5}, Files: []File{{Name: "x.pdf", Data: "QQ=="}}},
		{Role: "user", Content: " "},
	}})
	wantJSON(t, "white space and a file", body["messages"], `[{"role":"user","content":[
		{"type":"document","title":"x.pdf","source":{"type":"base64","media_type":"application/pdf","data":"QQ=="}},
		{"type":"text","text":"a","cache_control":{"type":"ephemeral","ttl":"1h"}},
		{"type":"text","text":"\n \nb","cache_control":{"type":"ephemeral","ttl":"1h"}}]}]`)
}

// What one turn marks must be the same blocks on the next turn, or nothing is
// read from the cache.
func TestAnthropicPrefixStaysTheSame(t *testing.T) {
	prefix := []Message{
		{Role: "system", Content: "rules", CacheBreaks: []int{5}},
		{Role: "assistant", Content: "Welcome."},
		{Role: "user", Content: "hi"},
	}
	turn := func(rest ...Message) string {
		body := anthropicBody(t, &Request{Model: "m", CacheControl: &CacheControl{}, Messages: append(append([]Message{}, prefix...), rest...)})
		raw, _ := json.Marshal([]any{body["system"], body["messages"]})
		return strings.ReplaceAll(string(raw), `"cache_control":{"type":"ephemeral"},`, "")
	}
	first := turn(Message{Role: "assistant", Content: "yo", CacheBreaks: []int{2}},
		Message{Role: "system", Content: "post"}, Message{Role: "user", Content: "one"})
	cached := first[:strings.Index(first, `"yo"`)]
	for name, next := range map[string]string{
		"next turn": turn(Message{Role: "assistant", Content: "yo"}, Message{Role: "user", Content: "one"}, Message{Role: "assistant", Content: "two", CacheBreaks: []int{3}}, Message{Role: "system", Content: "post"}, Message{Role: "user", Content: "three"}),
		"keepalive": turn(Message{Role: "assistant", Content: "yo", CacheBreaks: []int{2}}, Message{Role: "user", Content: "."}),
	} {
		if !strings.HasPrefix(next, cached+`"yo"`) {
			t.Errorf("%s\n%s\nstarts otherwise than\n%s", name, next, cached)
		}
	}
}

func TestAnthropicModelOptions(t *testing.T) {
	const thinks = `{"type":"adaptive","display":"summarized"}`
	sampling := map[string]any{"temperature": 1.4, "top_p": 0.9, "top_k": 40.0, "min_p": 0.1}
	with := func(key string, value any) map[string]any {
		out := map[string]any{key: value}
		for k, v := range sampling {
			out[k] = v
		}
		return out
	}
	for _, tc := range []struct {
		name, model string
		typed       map[string]any
		want        string
	}{
		{"new", "claude-opus-5-6", sampling, `{"thinking":` + thinks + `}`},
		{"unknown name", "claude-next", sampling, `{"thinking":` + thinks + `}`},
		{"effort", "claude-sonnet-5-6", map[string]any{"reasoning_effort": "max"}, `{"thinking":` + thinks + `,"output_config":{"effort":"max"}}`},
		{"hidden thinking", "claude-fable-5-2", map[string]any{"include_reasoning": false}, `{"thinking":{"type":"adaptive"}}`},
		{"off", "claude-haiku-5-5", map[string]any{"reasoning_effort": "none"}, `{"thinking":{"type":"disabled"}}`},
		{"off in its own word", "claude-sonnet-5-5", map[string]any{"thinking": false}, `{"thinking":{"type":"between_tools"}}`},
		{"no thinking by itself", "claude-opus-4-8", sampling, `{}`},
		{"sampling", "claude-opus-4-6", sampling, `{"temperature":1,"top_k":40}`},
		{"top p alone", "claude-haiku-4-5-20251001", map[string]any{"top_p": 0.9}, `{"top_p":0.9}`},
		{"thinking takes no sampling", "claude-sonnet-4-6", with("reasoning_effort", "low"), `{"thinking":` + thinks + `,"output_config":{"effort":"low"}}`},
		{"before adaptive", "claude-opus-4-5-20251101", with("reasoning_effort", "high"), `{"output_config":{"effort":"high"},"temperature":1,"top_k":40}`},
	} {
		raw, _ := json.Marshal(anthropicModelOptions(tc.model, tc.typed))
		var got any
		_ = json.Unmarshal(raw, &got)
		wantJSON(t, tc.name, got, tc.want)
	}
	got := anthropicProtocol{}.MapTyped(map[string]any{"max_tokens": 5, "stop": []any{"\n", "END"}, "seed": 1, "prompt_cache_key": "k"})
	if !reflect.DeepEqual(got, map[string]any{"max_tokens": 5, "stop_sequences": []string{"END"}}) {
		t.Errorf("typed = %v", got)
	}
	for model, want := range map[string]bool{
		"claude-opus-4-7": true, "claude-opus-4-20250514": false, "claude-3-5-sonnet-20241022": false,
		"claude-sonnet-5": true, "anthropic/claude-opus-4.6": false, "claude-mythos-preview": true,
	} {
		if claudeAtLeast(model, 4, 7) != want {
			t.Errorf("%s from 4.7 = %v", model, !want)
		}
	}
}

func parseAnthropic(stream bool, frames ...string) ([]StreamEvent, *UpstreamError) {
	var events []StreamEvent
	body := strings.Join(frames, "")
	if stream {
		body = "event: x\ndata: " + strings.Join(frames, "\n\nevent: x\ndata: ") + "\n\n"
	}
	err := anthropicProtocol{}.ParseChat(stream, strings.NewReader(body), func(e StreamEvent) error { events = append(events, e); return nil })
	return events, streamError(events, err)
}

func TestAnthropicReply(t *testing.T) {
	stream := []string{
		`{"type":"message_start","message":{"id":"msg","model":"claude-opus-5-6","usage":{"input_tokens":10,"cache_read_input_tokens":600,"cache_creation_input_tokens":40,"output_tokens":1}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
		`{"type":"ping"}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hm"}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"s"}}`,
		`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}`,
		`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":20,"output_tokens_details":{"thinking_tokens":12}}}`,
		`{"type":"message_stop"}`,
	}
	whole := `{"type":"message","id":"msg","model":"claude-opus-5-6","content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Hello"}],
		"stop_reason":"end_turn","usage":{"input_tokens":10,"cache_read_input_tokens":600,"cache_creation_input_tokens":40,"output_tokens":20,"output_tokens_details":{"thinking_tokens":12}}}`
	for name, frames := range map[string][]string{"stream": stream, "whole": {whole}} {
		events, failed := parseAnthropic(name == "stream", frames...)
		if failed != nil || len(events) != 4 {
			t.Fatalf("%s: %v %+v", name, failed, events)
		}
		usage := events[2].Usage.(*Usage)
		if events[0].Kind != "reasoning" || events[0].Text != "hm" || events[1].Text != "Hello" ||
			events[3].FinishReason != "stop" || events[3].ResponseID != "msg" || events[3].ServedModel != "claude-opus-5-6" {
			t.Errorf("%s: %+v", name, events)
		}
		if usage.PromptTokens != 650 || usage.CacheReadTokens != 600 || usage.CacheCreationTokens != 40 ||
			usage.CompletionTokens != 20 || usage.ReasoningTokens != 12 || usage.TotalTokens != 670 || !usage.HasCacheReadSignal() {
			t.Errorf("%s: usage %+v", name, usage)
		}
	}
}

func TestAnthropicFailures(t *testing.T) {
	for _, tc := range []struct {
		name, frame string
		status      int
		retry       bool
	}{
		{"busy", `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`, 529, true},
		{"rate", `{"type":"error","error":{"type":"rate_limit_error","message":"slow"}}`, 429, true},
		{"bad request", `{"type":"error","error":{"type":"invalid_request_error","message":"no"}}`, 0, false},
		{"cut off", `{"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}`, 200, true},
	} {
		_, failed := parseAnthropic(true, tc.frame)
		if failed == nil || failed.Retryable() != tc.retry || (tc.status > 0 && failed.Status != tc.status) {
			t.Errorf("%s: %+v", tc.name, failed)
		}
	}
	events, failed := parseAnthropic(false, `{"type":"message","content":[],"stop_reason":"refusal","stop_details":{"type":"refusal","category":"cyber","explanation":"Not this."},"usage":{"input_tokens":3,"output_tokens":0}}`)
	if failed == nil || failed.Message != "Claude declined to answer (cyber)" || failed.ProviderText() != "Not this." || failed.Retryable() || events[0].Kind != "usage" {
		t.Errorf("refusal: %+v %+v", failed, events)
	}
	if _, failed := parseAnthropic(false, `{"type":"message","content":[{"type":"tool_use"}],"stop_reason":"tool_use"}`); failed == nil || failed.Code != "tool_calls" {
		t.Errorf("tool use: %+v", failed)
	}
	if _, failed := parseAnthropic(false, `{"choices":[]}`); failed == nil {
		t.Error("another API's answer was taken")
	}
}

func TestAnthropicModels(t *testing.T) {
	const yes, no = `{"supported":true}`, `{"supported":false}`
	models, err := anthropicProtocol{}.ParseModels([]byte(`{"data":[
		{"id":"claude-opus-5-6","max_input_tokens":1000000,"max_tokens":128000,"retires_at":null,"capabilities":{
			"effort":{"supported":true,"low":` + yes + `,"high":` + yes + `,"max":` + yes + `,"xhigh":null},"image_input":` + yes + `,"pdf_input":` + yes + `,
			"thinking":{"supported":true,"types":{"adaptive":` + yes + `,"disabled":` + no + `,"between_tools":` + no + `}}}},
		{"id":"claude-haiku-4-5-20251001","max_input_tokens":200000,"max_tokens":64000,"retires_at":"2027-02-01T00:00:00Z","capabilities":{
			"effort":{"supported":false},"pdf_input":` + no + `,"thinking":{"supported":true,"types":{"disabled":` + yes + `}}}},
		{"id":"claude-bare","max_input_tokens":null,"max_tokens":null,"capabilities":null}],"has_more":false}`))
	if err != nil || len(models) != 3 {
		t.Fatalf("%v %+v", err, models)
	}
	opus, haiku := models[0], models[1]
	if opus.ContextWindow != 1000000 || opus.MaxOutputTokens != 128000 || !opus.SupportsVision || !*opus.TakesPDF ||
		!reflect.DeepEqual(opus.ReasoningEfforts, []string{"low", "high", "max"}) {
		t.Errorf("opus = %+v", opus)
	}
	if haiku.RetiresOn != "2027-02-01" || haiku.ReasoningEfforts != nil || *haiku.TakesPDF {
		t.Errorf("haiku = %+v", haiku)
	}
	if models[2].TakesPDF != nil || models[2].ContextWindow != 0 {
		t.Errorf("bare = %+v", models[2])
	}
	if _, err := (anthropicProtocol{}).ParseModels([]byte(`{}`)); err == nil {
		t.Error("an answer without a list was taken")
	}
}
