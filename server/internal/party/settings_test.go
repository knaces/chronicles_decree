package party

import (
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
)

func TestSettingKeys(t *testing.T) {
	keys := SettingKeys()
	if len(keys) != 12 {
		t.Fatalf("SettingKeys len = %d, want 12", len(keys))
	}
	byKey := map[string]chat.SettingKey{}
	for _, k := range keys {
		if k.Parse == nil {
			t.Fatalf("setting %q has nil parser", k.Key)
		}
		byKey[k.Key] = k
	}
	for _, want := range []string{SettingEnabled, SettingResponseConnectionID, SettingGenerationConnectionID} {
		if _, ok := byKey[want]; !ok {
			t.Fatalf("SettingKeys missing %q", want)
		}
	}
	if SettingEnabled != "party.enabled" || SettingResponseConnectionID != "party.response_connection_id" ||
		SettingGenerationConnectionID != "party.generation_connection_id" {
		t.Fatalf("setting key constants drifted")
	}
	if byKey[SettingEnabled].ConnectionRef {
		t.Fatalf("party.enabled must not be a connection ref key")
	}
	for _, key := range []string{SettingResponseConnectionID, SettingGenerationConnectionID} {
		if !byKey[key].ConnectionRef {
			t.Fatalf("%s must be marked ConnectionRef", key)
		}
	}

	parse := func(key string, raw string) (any, error) {
		k, ok := byKey[key]
		if !ok {
			t.Fatalf("unknown key %q", key)
		}
		return k.Parse(json.RawMessage(raw))
	}

	for _, tc := range []struct {
		raw  string
		want bool
	}{
		{"true", true},
		{"false", false},
	} {
		got, err := parse(SettingEnabled, tc.raw)
		if err != nil || got != tc.want {
			t.Fatalf("enabled parse %s = %v, %v", tc.raw, got, err)
		}
	}
	for _, raw := range []string{`"true"`, `1`, `null`, `[]`, `{`, ``} {
		_, err := parse(SettingEnabled, raw)
		if err == nil {
			t.Fatalf("enabled parse %s succeeded, want error", raw)
		}
		if _, ok := apperr.From(err); ok {
			t.Fatalf("parser error %v wrapped apperr; registry wraps errors", err)
		}
	}

	for _, key := range []string{SettingResponseConnectionID, SettingGenerationConnectionID} {
		got, err := parse(key, `"  conn-1  "`)
		if err != nil || got != "conn-1" {
			t.Fatalf("%s parse = %v, %v", key, got, err)
		}
		got, err = parse(key, `"   "`)
		if err != nil || got != "" {
			t.Fatalf("%s blank parse = %v, %v", key, got, err)
		}
		for _, raw := range []string{`123`, `true`, `null`, `[]`, `{}`, `{`} {
			_, err := parse(key, raw)
			if err == nil {
				t.Fatalf("%s parse %s succeeded, want error", key, raw)
			}
			if _, ok := apperr.From(err); ok {
				t.Fatalf("%s parser error %v wrapped apperr", key, err)
			}
		}
	}

	// The single chat settings registry accepts the keys and rejects duplicates.
	mgr := chat.NewManager(nil, nil, nil, nil, chat.Options{})
	if err := mgr.RegisterSettingKeys(SettingKeys()...); err != nil {
		t.Fatalf("RegisterSettingKeys: %v", err)
	}
	if err := mgr.RegisterSettingKeys(SettingKeys()...); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate RegisterSettingKeys = %v, want validation", err)
	}
}

func TestPartyEnabledDefault(t *testing.T) {
	if !PartyEnabled(nil) {
		t.Fatal("absent party.enabled must default enabled")
	}
	if !PartyEnabled(map[string]any{}) {
		t.Fatal("empty settings must default enabled")
	}
	if !PartyEnabled(map[string]any{SettingEnabled: true}) {
		t.Fatal("explicit true must be enabled")
	}
	if PartyEnabled(map[string]any{SettingEnabled: false}) {
		t.Fatal("explicit false must disable")
	}
	// Stored malformed non-bool values are treated as absent (enabled).
	if !PartyEnabled(map[string]any{SettingEnabled: "yes"}) {
		t.Fatal("non-bool party.enabled must default enabled")
	}
}

func TestWaitingKeepsAMinimum(t *testing.T) {
	for raw, ok := range map[string]bool{"0.25": true, "3": true, "0": false, "0.2": false, "null": false} {
		if _, err := parseWaiting([]byte(raw)); (err == nil) != ok {
			t.Errorf("waiting %s: %v", raw, err)
		}
	}
}
