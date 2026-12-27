package provider

import "testing"

// A cache check overrides the answer's length only. The reasoning setting is
// part of the cached prompt on several models, so it stays the chat's own.
func TestOutputLimitKeepsReasoningSetting(t *testing.T) {
	t.Parallel()
	one := 1
	req, err := buildChatRequest(
		Connection{Model: "m", Options: map[string]any{"reasoning_effort": "high"}},
		OpenChatRequest{Overrides: &ChatOptionOverrides{MaxTokens: &one}},
	)
	if err != nil {
		t.Fatal(err)
	}
	if req.Typed["reasoning_effort"] != "high" || req.Overrides["max_tokens"] != 1 || len(req.Overrides) != 1 {
		t.Fatalf("typed %v overrides %v", req.Typed, req.Overrides)
	}
}
