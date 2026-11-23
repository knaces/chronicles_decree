// Package chatsettings owns the per-chat setting keys (the
// universe_settings string map) and the sparse-override merge shared by
// every layered chat setting.
//
// Keys live here instead of in chat so the writer (chat) and the reader
// (scroll) share one typed contract instead of matching string literals
// across packages. Sparse overrides follow one shape: a patch struct
// whose nil fields are "inherited", plus an optional `clear` list that
// returns keys to the inherited value.
package chatsettings

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"sync"

	"chronicles-decree/server/src/sparse"
)

// universe_settings keys (type='config').
const (
	Universe       = "universe.name"
	Scenario       = "scenario.name"
	Greeting       = "greeting.index"
	Connection     = "connection.chat"
	Created        = "chat.created"
	PromptbookRefs = "promptbook.refs"
	LorebookRefs   = "lorebook.refs"

	Image   = "image.settings"
	History = "history.settings"
	Party   = "party.settings"

	// Context is the per-chat window budget override
	// ({max_tokens, rebuild_turns}; 0 = inherit).
	Context = "context.settings"
	// Compressor is the per-chat browser-compressor override (opaque
	// sparse object; the profile config is the base layer).
	Compressor = "compressor.settings"

	State       = "state.entries"
	StateToggle = "state.enabled"
	// RegexDisabled is the chat-scoped rule-id disable list (JSON array).
	RegexDisabled = "regex.disabled"

	// Chat identity/provenance.
	Name       = "chat.name"
	BranchOf   = "chat.branch_of"
	BranchTurn = "chat.branch_turn"

	TogglesInstructions     = "toggles.instructions"
	TogglesPostInstructions = "toggles.post_instructions"
	TogglesPromptbook       = "toggles.promptbook"
)

// patchKeyCache memoizes the JSON key set per patch struct type.
var patchKeyCache sync.Map // map[reflect.Type]map[string]bool

// Keys returns the override keys a patch struct can carry. Struct
// fields tagged `json:"-"` and the `clear` control field are excluded.
func Keys(patch any) map[string]bool {
	t := reflect.TypeOf(patch)
	if t == nil {
		return map[string]bool{}
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		return map[string]bool{}
	}
	if cached, ok := patchKeyCache.Load(t); ok {
		return cached.(map[string]bool)
	}
	keys := make(map[string]bool, t.NumField())
	for i := 0; i < t.NumField(); i++ {
		field := t.Field(i)
		if field.PkgPath != "" { // unexported
			continue
		}
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		if name == "" || name == "-" || name == "clear" {
			continue
		}
		keys[name] = true
	}
	patchKeyCache.Store(t, keys)
	return keys
}

// Merge applies a sparse patch over a stored override object. Present
// patch fields win; clear names return to the inherited value and win
// over a value in the same patch. Unknown clear/value keys are rejected
// so a typo cannot silently persist.
func Merge(stored map[string]any, patch any, clear []string) (map[string]any, error) {
	if patch == nil {
		merged := make(map[string]any, len(stored))
		for key, value := range stored {
			merged[key] = value
		}
		return merged, nil
	}
	keys := Keys(patch)
	raw, err := json.Marshal(patch)
	if err != nil {
		return nil, fmt.Errorf("chatsettings: encode patch: %w", err)
	}
	var next map[string]any
	if err := json.Unmarshal(raw, &next); err != nil {
		return nil, fmt.Errorf("chatsettings: decode patch: %w", err)
	}
	delete(next, "clear")
	return sparse.Merge(stored, next, clear, keys, keys)
}

// MergeJSON is Merge over the stored JSON text written by
// universe_settings. Empty stored text is treated as an empty override.
func MergeJSON(stored string, patch any, clear []string) (string, error) {
	current := map[string]any{}
	if strings.TrimSpace(stored) != "" {
		if err := json.Unmarshal([]byte(stored), &current); err != nil {
			return "", fmt.Errorf("chatsettings: decode stored override: %w", err)
		}
	}
	merged, err := Merge(current, patch, clear)
	if err != nil {
		return "", err
	}
	out, err := json.Marshal(merged)
	if err != nil {
		return "", fmt.Errorf("chatsettings: encode override: %w", err)
	}
	return string(out), nil
}

// ParseToggles decodes a stored toggle map (tolerates empty/garbage).
func ParseToggles(raw string) map[string]bool {
	out := map[string]bool{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

// ContextSettings is the per-chat context-window budget override. Zero
// fields are unset (inherit the connection/default).
type ContextSettings struct {
	MaxTokens    int `json:"max_tokens,omitempty"`
	RebuildTurns int `json:"rebuild_turns,omitempty"`
}

// ParseContextSettings decodes a stored override (tolerates empty/garbage).
func ParseContextSettings(raw string) ContextSettings {
	var out ContextSettings
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}
