package universe_test

import (
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/src/universe"
)

// TestUniverseUpdatedAtTokenRoundTrip pins the card envelope token: a card
// without the key loads as a null token, one with the key preserves it, the key
// is omitted when empty, and a save stamps a fresh token unconditionally.
func TestUniverseUpdatedAtTokenRoundTrip(t *testing.T) {
	t.Parallel()
	plain, err := universe.ParseUniverse([]byte(`{"name":"Plain"}`))
	if err != nil {
		t.Fatalf("ParseUniverse plain: %v", err)
	}
	if plain.UpdatedAt != "" {
		t.Fatalf("missing key loaded as %q, want empty", plain.UpdatedAt)
	}
	raw, err := json.Marshal(plain)
	if err != nil {
		t.Fatalf("Marshal plain: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal plain: %v", err)
	}
	if _, ok := doc["updated_at"]; ok {
		t.Fatalf("empty token was serialized: %s", raw)
	}

	const token = "2026-12-13T10:00:00.123456789Z"
	stamped, err := universe.ParseUniverse([]byte(`{"name":"Stamped","updated_at":"` + token + `"}`))
	if err != nil {
		t.Fatalf("ParseUniverse stamped: %v", err)
	}
	if stamped.UpdatedAt != token {
		t.Fatalf("token = %q, want %q", stamped.UpdatedAt, token)
	}
	raw, err = json.Marshal(stamped)
	if err != nil {
		t.Fatalf("Marshal stamped: %v", err)
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal stamped: %v", err)
	}
	if doc["updated_at"] != token {
		t.Fatalf("token round-trip = %v, want %q", doc["updated_at"], token)
	}

	m, _ := newManager(t, "")
	saved := mustSave(t, m, *plain)
	if _, err := time.Parse(time.RFC3339Nano, saved.UpdatedAt); err != nil {
		t.Fatalf("saved token %q: %v", saved.UpdatedAt, err)
	}
}
