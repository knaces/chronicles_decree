package provider

import "testing"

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
