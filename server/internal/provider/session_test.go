package provider

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
)

func TestSessionHeadersOnlyForOpenCode(t *testing.T) {
	const base = "https://opencode.ai/inference/go/openai/v1"
	a := sessionHeaders(nil, base, "chat-a", "conn")[openCodeSessionHeader]
	if a == "" || a != sessionHeaders(nil, base, "chat-a", "conn")[openCodeSessionHeader] {
		t.Fatalf("session id is not stable: %q", a)
	}
	if a == sessionHeaders(nil, base, "chat-b", "conn")[openCodeSessionHeader] {
		t.Fatal("two chats share a session id")
	}
	if got := sessionHeaders(nil, "https://notopencode.ai/v1", "chat-a", "conn"); got != nil {
		t.Fatalf("other hosts gained headers: %v", got)
	}
	own := map[string]string{"X-OpenCode-Session": "mine"}
	if got := sessionHeaders(own, base, "chat-a", "conn"); len(got) != 1 || got["X-OpenCode-Session"] != "mine" {
		t.Fatalf("configured header replaced: %v", got)
	}
}

func TestStreamOptionsLeftOutForMistralOnly(t *testing.T) {
	if !refusesStreamOptions("https://api.mistral.ai/v1") || refusesStreamOptions("https://api.deepseek.com") {
		t.Fatal("wrong host treated as refusing stream_options")
	}
}

// A chat on a router names its conversation; a call without a chat names none.
func TestChatRequestNamesTheConversation(t *testing.T) {
	conn := Connection{Model: "a/b"}
	req, err := buildChatRequest(conn, OpenChatRequest{Tag: CallTag{ChatID: "chat-a"}})
	if err != nil || req.Session == "" || strings.Contains(req.Session, "chat-a") {
		t.Fatalf("session = %+v err=%v", req, err)
	}
	if req, err = buildChatRequest(conn, OpenChatRequest{}); err != nil || req.Session != "" {
		t.Fatalf("session without a chat = %+v err=%v", req, err)
	}
}

// The cache key goes along as a header for a ChatGPT plan and nobody else.
func TestCacheKeyHeaderOnlyForChatGPT(t *testing.T) {
	req := &api.Request{Typed: map[string]any{"prompt_cache_key": "k"}}
	if got := chatGPTHeaders(nil, api.ProtocolChatGPT, req); got["session_id"] != "k" {
		t.Fatalf("headers = %v", got)
	}
	for _, protocol := range []string{api.ProtocolOpenAI, api.ProtocolOpenRouter, api.ProtocolNanoGPT} {
		if got := chatGPTHeaders(nil, protocol, req); got != nil {
			t.Fatalf("%s gained headers: %v", protocol, got)
		}
	}
	req.Params = map[string]any{"prompt_cache_key": "mine"}
	if got := chatGPTHeaders(nil, api.ProtocolChatGPT, req); got["session_id"] != "mine" {
		t.Fatalf("the header differs from the body: %v", got)
	}
	own := map[string]string{"Session_ID": "own"}
	if got := chatGPTHeaders(own, api.ProtocolChatGPT, req); len(got) != 1 || got["Session_ID"] != "own" {
		t.Fatalf("configured header replaced: %v", got)
	}
}

func TestConnectionHeaderReplacesTheSameOneInAnotherSpelling(t *testing.T) {
	row := API{ExtraHeaders: map[string]string{"X-Title": "api", "X-Other": "kept"}}
	got := mergedHeaders(row, &Connection{ExtraHeaders: map[string]string{"x-title": "connection"}})
	if len(got) != 2 || got["x-title"] != "connection" || got["X-Other"] != "kept" {
		t.Fatalf("headers = %v", got)
	}
	if len(row.ExtraHeaders) != 2 || row.ExtraHeaders["X-Title"] != "api" {
		t.Fatalf("the API's own headers changed: %v", row.ExtraHeaders)
	}
	if _, err := validateExtraHeaders(map[string]string{"X-Title": "a", "x-title": "b"}); err == nil {
		t.Fatal("one header in two spellings was accepted")
	}
}
