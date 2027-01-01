package chat

import (
	"context"
	"reflect"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestConnectionRefRegisteredSettingValidatesOnPatch(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.connections["existing"] = true
	created := env.createChat(CreateInput{Name: "ConnRef"})

	const refKey = "party.response_connection_id"
	if err := env.mgr.RegisterSettingKeys(
		SettingKey{Key: refKey, Parse: ParseStringSetting, ConnectionRef: true},
		SettingKey{Key: "party.label", Parse: ParseStringSetting},
	); err != nil {
		t.Fatalf("RegisterSettingKeys: %v", err)
	}

	_, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{refKey: "missing"}, nil)
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown connection ref err = %v, want validation", err)
	}
	ae, ok := apperr.From(err)
	if !ok || ae.Message != "invalid chat settings" || ae.Details["detail"] != refKey+": connection not found" {
		t.Fatalf("unknown connection ref error = %+v", ae)
	}
	cur, err := env.mgr.GetSettings(ctx, created.ID)
	if err != nil || cur.Revision != 1 {
		t.Fatalf("settings after rejected patch = %+v, %v", cur, err)
	}

	settings, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{refKey: " existing "}, nil)
	if err != nil {
		t.Fatalf("existing connection ref: %v", err)
	}
	if settings.Values[refKey] != "existing" {
		t.Fatalf("stored ref = %#v, want existing", settings.Values[refKey])
	}

	// Unrelated patch still validates the resulting ref value (existing).
	settings, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"party.label": "focus"}, nil)
	if err != nil {
		t.Fatalf("unrelated patch: %v", err)
	}
	if settings.Values["party.label"] != "focus" {
		t.Fatalf("label = %#v", settings.Values["party.label"])
	}

	// Clearing the ref key or setting it empty is allowed without a connection.
	settings, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, nil, []string{refKey})
	if err != nil {
		t.Fatalf("clear connection ref: %v", err)
	}
	if _, ok := settings.Values[refKey]; ok {
		t.Fatalf("ref key still present after clear: %v", settings.Values)
	}
	settings, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{refKey: "   "}, nil)
	if err != nil {
		t.Fatalf("empty connection ref: %v", err)
	}
	if settings.Values[refKey] != "" {
		t.Fatalf("empty ref stored = %#v", settings.Values[refKey])
	}
}

func TestConnectionRefKeysSortedUnion(t *testing.T) {
	env := newChatEnv(t)
	if got := env.mgr.ConnectionRefKeys(); !reflect.DeepEqual(got, []string{SettingConnectionID}) {
		t.Fatalf("ConnectionRefKeys initial = %v, want [%s]", got, SettingConnectionID)
	}
	if err := env.mgr.RegisterSettingKeys(
		SettingKey{Key: "party.response_connection_id", Parse: ParseStringSetting, ConnectionRef: true},
		SettingKey{Key: "party.label", Parse: ParseStringSetting},
	); err != nil {
		t.Fatalf("RegisterSettingKeys batch 1: %v", err)
	}
	if err := env.mgr.RegisterSettingKeys(
		SettingKey{Key: "image.connection_id", Parse: ParseStringSetting, ConnectionRef: true},
	); err != nil {
		t.Fatalf("RegisterSettingKeys batch 2: %v", err)
	}
	want := []string{"connection_id", "image.connection_id", "party.response_connection_id"}
	got := env.mgr.ConnectionRefKeys()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ConnectionRefKeys = %v, want %v", got, want)
	}
	got[0] = "mutated"
	if again := env.mgr.ConnectionRefKeys(); !reflect.DeepEqual(again, want) {
		t.Fatalf("ConnectionRefKeys after caller mutation = %v, want %v", again, want)
	}
}

func TestBuiltInConnectionIDValidationUnchanged(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.connections["existing"] = true
	created := env.createChat(CreateInput{Name: "BuiltIn"})

	_, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{"connection_id": "missing"}, nil)
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown built-in connection err = %v, want validation", err)
	}
	ae, _ := apperr.From(err)
	if ae == nil || ae.Message != "invalid chat settings" || ae.Details["detail"] != "connection_id: connection not found" {
		t.Fatalf("built-in connection error = %+v", ae)
	}
	settings, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{"connection_id": "existing"}, nil)
	if err != nil {
		t.Fatalf("existing built-in connection: %v", err)
	}
	if settings.Values["connection_id"] != "existing" {
		t.Fatalf("connection_id = %#v", settings.Values["connection_id"])
	}
	settings, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"connection_id": ""}, nil)
	if err != nil {
		t.Fatalf("clear built-in connection: %v", err)
	}
	if settings.Values["connection_id"] != "" {
		t.Fatalf("connection_id after empty patch = %#v", settings.Values["connection_id"])
	}
}

// What a chat names may be deleted, or renamed in the card. Its other settings
// can still be saved; naming something else that is missing is refused.
func TestPatchKeepsWhatIsGone(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.promptbooks["p1"] = true
	env.connections["c1"] = true
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"g1"}})
	created := env.createChat(CreateInput{Name: "S", UniverseID: "u1", Scenario: "night"})
	settings, err := env.mgr.PatchSettings(ctx, created.ID, 1,
		map[string]any{"connection_id": "c1", "promptbook.refs": []string{"p1"}}, nil)
	if err != nil {
		t.Fatal(err)
	}

	env.addUniverse("u1", "Mira", UniverseScenario{Name: "midnight"})
	delete(env.promptbooks, "p1")
	delete(env.connections, "c1")
	settings, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"actions.toggles.db": true}, nil)
	if err != nil {
		t.Fatalf("unrelated setting after a rename: %v", err)
	}
	if settings.Values["scenario"] != "night" || settings.Values["connection_id"] != "c1" {
		t.Fatalf("values = %v", settings.Values)
	}
	for key, value := range map[string]any{
		"scenario": "dusk", "connection_id": "c2", "promptbook.refs": []string{"p1", "p2"},
	} {
		if _, err := env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{key: value}, nil); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s: err = %v, want validation", key, err)
		}
	}

	delete(env.universes, "u1")
	if _, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"actions.toggles.db": false}, nil); err != nil {
		t.Fatalf("unrelated setting after the card was deleted: %v", err)
	}
}
