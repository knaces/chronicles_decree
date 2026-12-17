package chat

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestRegisterSettingKeysExtendsSingleRegistry(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Ext"})

	parseFlag := func(raw json.RawMessage) (any, error) {
		var b bool
		if err := json.Unmarshal(raw, &b); err != nil {
			return nil, errors.New("must be a boolean")
		}
		return b, nil
	}
	// Unknown namespaced key rejects before registration.
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"party.enabled": true}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unregistered key err = %v, want validation", err)
	}
	if err := env.mgr.RegisterSettingKeys(
		SettingKey{Key: "party.enabled", Parse: parseFlag},
		SettingKey{Key: "party.label", Parse: ParseStringSetting},
	); err != nil {
		t.Fatalf("RegisterSettingKeys: %v", err)
	}
	// Duplicate key names reject atomically without adding later keys.
	if err := env.mgr.RegisterSettingKeys(
		SettingKey{Key: "party.extra", Parse: parseFlag},
		SettingKey{Key: "party.enabled", Parse: parseFlag},
	); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate registration err = %v, want validation", err)
	}
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"party.extra": true}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("atomic duplicate batch leaked key: err = %v, want validation", err)
	}
	if err := env.mgr.RegisterSettingKeys(SettingKey{Key: "party.nil", Parse: nil}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("nil parser err = %v, want validation", err)
	}
	if err := env.mgr.RegisterSettingKeys(SettingKey{Key: "bad key", Parse: parseFlag}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad key err = %v, want validation", err)
	}

	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{
		"party.enabled": true,
		"party.label":   "  focus  ",
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings registered keys: %v", err)
	}
	if settings.Values["party.enabled"] != true || settings.Values["party.label"] != "focus" {
		t.Fatalf("registered values = %v", settings.Values)
	}
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{
		"party.enabled": "true",
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("registered wrong type err = %v, want validation", err)
	}
	settings, err = env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, nil, []string{"party.enabled"})
	if err != nil {
		t.Fatalf("clear registered key: %v", err)
	}
	if _, ok := settings.Values["party.enabled"]; ok {
		t.Fatalf("party.enabled still present after clear: %v", settings.Values)
	}
	if settings.Values["party.label"] != "focus" {
		t.Fatalf("unrelated registered key dropped: %v", settings.Values)
	}
}

func TestExportedSettingParsersRejectNull(t *testing.T) {
	parsers := map[string]SettingParser{
		"string":       ParseStringSetting,
		"string array": ParseStringArraySetting,
		"ref array":    ParseRefArraySetting,
		"int":          ParseIntSetting(0, "must be >= 0"),
		"bool map":     ParseBoolMapSetting,
		"bool":         ParseBoolSetting,
	}
	for name, parse := range parsers {
		if _, err := parse(json.RawMessage(`null`)); err == nil {
			t.Fatalf("%s parser accepted JSON null", name)
		}
		if _, err := parse(json.RawMessage(` null `)); err == nil {
			t.Fatalf("%s parser accepted padded JSON null", name)
		}
	}
	if got, err := ParseStringSetting(json.RawMessage(`"  x  "`)); err != nil || got != "x" {
		t.Fatalf("ParseStringSetting = %v, %v", got, err)
	}
	if got, err := ParseBoolSetting(json.RawMessage(`true`)); err != nil || got != true {
		t.Fatalf("ParseBoolSetting = %v, %v", got, err)
	}
	if got, err := ParseStringArraySetting(json.RawMessage(`[]`)); err != nil {
		t.Fatalf("ParseStringArraySetting([]): %v", err)
	} else if list, ok := got.([]string); !ok || list == nil || len(list) != 0 {
		t.Fatalf("ParseStringArraySetting([]) = %#v, want empty non-nil", got)
	}
	if got, err := ParseBoolMapSetting(json.RawMessage(`{}`)); err != nil {
		t.Fatalf("ParseBoolMapSetting({}): %v", err)
	} else if m, ok := got.(map[string]bool); !ok || m == nil || len(m) != 0 {
		t.Fatalf("ParseBoolMapSetting({}) = %#v, want empty non-nil", got)
	}
}
