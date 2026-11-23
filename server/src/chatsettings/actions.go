package chatsettings

import (
	"encoding/json"
	"strings"
)

// Action toggles are chat-scoped switches for model-emitted reply blocks that
// carry commands. They are off by default: a block costs prompt text, so a
// user opts in per chat.
const (
	// Actions is the universe_settings key holding a JSON map action -> bool.
	Actions = "actions.toggles"

	// ActionDB is the <db> reply block (composer/model /db commands) and its
	// action-toggle key in the stored map.
	ActionDB = "db"
)

// ParseActions decodes the stored action toggle map (tolerates empty/garbage).
func ParseActions(raw string) map[string]bool {
	out := map[string]bool{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

// ActionEnabled reports whether one action toggle is on (default off).
func ActionEnabled(settings map[string]string, name string) bool {
	return ParseActions(settings[Actions])[name]
}
