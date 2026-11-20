package chat

import (
	"encoding/json"
	"strings"

	"chronicles-decree/server/src/refs"
)

// parseRefs reads the JSON string array stored in universe_settings.
// Malformed values are treated as no refs (never fail a session read).
func parseRefs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var list []string
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return nil
	}
	return refs.Normalize(list)
}
