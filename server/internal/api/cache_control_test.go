package api_test

import (
	"context"
	"io"
	"net/http"
	"testing"

	"chronicles-decree/server/internal/api"
)

// breakMessages is a system message with two breaks, a plain assistant turn,
// and a user turn ending in the rolling break.
func breakMessages() []api.Message {
	return []api.Message{
		{Role: "system", Content: "rules\n\nhistory", CacheBreaks: []int{5, 14}},
		{Role: "assistant", Content: "reply"},
		{Role: "user", Content: "hello\n\nstate", CacheBreaks: []int{5}},
	}
}

func sentBody(t *testing.T, protocol string, req *api.Request) string {
	t.Helper()
	var got string
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got = string(raw)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}],"results":[{"text":"ok"}]}`)
	})
	if _, err := api.NewClient(api.Options{}).Chat(context.Background(), protocolByName(t, protocol),
		apiEndpoint(srv.URL), api.Auth{}, nil, req, nil); err != nil {
		t.Fatalf("Chat: %v", err)
	}
	return got
}

func TestCacheBreakpointsExactRequestJSON(t *testing.T) {
	t.Parallel()
	plain := `{"messages":[{"role":"system","content":"rules\n\nhistory"},` +
		`{"role":"assistant","content":"reply"},{"role":"user","content":"hello\n\nstate"}],"model":"m","stream":false}`
	marked := func(control string) string {
		return `{"messages":[{"role":"system","content":[` +
			`{"type":"text","text":"rules","cache_control":` + control + `},` +
			`{"type":"text","text":"\n\nhistory","cache_control":` + control + `}]},` +
			`{"role":"assistant","content":"reply"},` +
			`{"role":"user","content":[{"type":"text","text":"hello","cache_control":` + control + `},` +
			`{"type":"text","text":"\n\nstate"}]}],"model":"m","stream":false}`
	}
	for _, tc := range []struct {
		name     string
		protocol string
		control  *api.CacheControl
		want     string
	}{
		{"openrouter off", api.ProtocolOpenRouter, nil, plain},
		{"nanogpt off", api.ProtocolNanoGPT, nil, plain},
		{"openai off", api.ProtocolOpenAI, nil, plain},
		{"openrouter 5m", api.ProtocolOpenRouter, &api.CacheControl{TTL: api.CacheTTLShort}, marked(`{"type":"ephemeral"}`)},
		{"openrouter 1h", api.ProtocolOpenRouter, &api.CacheControl{TTL: api.CacheTTLLong}, marked(`{"type":"ephemeral","ttl":"1h"}`)},
		{"nanogpt 5m", api.ProtocolNanoGPT, &api.CacheControl{TTL: api.CacheTTLShort}, marked(`{"type":"ephemeral"}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := sentBody(t, tc.protocol, &api.Request{Model: "m", Messages: breakMessages(), CacheControl: tc.control})
			if got != tc.want {
				t.Fatalf("body\n got %s\nwant %s", got, tc.want)
			}
		})
	}
}

func TestCacheBreakpointPlacement(t *testing.T) {
	t.Parallel()
	short := &api.CacheControl{TTL: api.CacheTTLShort}
	const cc = `"cache_control":{"type":"ephemeral"}`
	for _, tc := range []struct {
		name     string
		protocol string
		messages []api.Message
		want     string
	}{
		{"assistant carries a break on openrouter", api.ProtocolOpenRouter,
			[]api.Message{{Role: "user", Content: "u"}, {Role: "assistant", Content: "a", CacheBreaks: []int{1}}},
			`[{"role":"user","content":"u"},{"role":"assistant","content":[{"type":"text","text":"a",` + cc + `}]}]`},
		{"assistant break moves back on nanogpt", api.ProtocolNanoGPT,
			[]api.Message{{Role: "user", Content: "u"}, {Role: "assistant", Content: "a", CacheBreaks: []int{1}}},
			`[{"role":"user","content":[{"type":"text","text":"u",` + cc + `}]},{"role":"assistant","content":"a"}]`},
		{"leading assistant break is dropped on nanogpt", api.ProtocolNanoGPT,
			[]api.Message{{Role: "assistant", Content: "a", CacheBreaks: []int{1}}},
			`[{"role":"assistant","content":"a"}]`},
		{"invalid and duplicate offsets are ignored", api.ProtocolOpenRouter,
			[]api.Message{{Role: "user", Content: "ab", CacheBreaks: []int{0, 1, 1, 9}}},
			`[{"role":"user","content":[{"type":"text","text":"a",` + cc + `},{"type":"text","text":"b"}]}]`},
		{"four breaks at most", api.ProtocolOpenRouter,
			[]api.Message{{Role: "user", Content: "abcdef", CacheBreaks: []int{1, 2, 3, 4, 5}}},
			`[{"role":"user","content":[{"type":"text","text":"a",` + cc + `},{"type":"text","text":"b",` + cc +
				`},{"type":"text","text":"c",` + cc + `},{"type":"text","text":"d",` + cc + `},{"type":"text","text":"ef"}]}]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := sentBody(t, tc.protocol, &api.Request{Model: "m", Messages: tc.messages, CacheControl: short})
			if want := `{"messages":` + tc.want + `,"model":"m","stream":false}`; got != want {
				t.Fatalf("body\n got %s\nwant %s", got, want)
			}
		})
	}
}
