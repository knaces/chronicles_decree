package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

func newT0Stack(t *testing.T) (*Manager, *storage.Manager, int64) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	m := New(store, nil, nil, nil)
	t.Cleanup(func() { m.Close(context.Background()) })
	chatID, err := store.CreateChat(context.Background())
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	return m, store, chatID
}

// testSettings/testPatch are a minimal sparse setting used to pin the
// generic layering contract without depending on a real domain type.
type testSettings struct {
	A int
	B string
}

type testPatch struct {
	A *int    `json:"a,omitempty"`
	B *string `json:"b,omitempty"`
}

// TestSettingsLayerOrder pins defaults -> profile -> customize -> chat.
func TestSettingsLayerOrder(t *testing.T) {
	m, store, chatID := newT0Stack(t)
	ctx := context.Background()
	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"test": map[string]any{"a": 5, "b": "profile"},
	}}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "test.settings", `{"a":9}`); err != nil {
		t.Fatalf("chat setting: %v", err)
	}

	layer := settingsLayer[testSettings, testPatch]{
		profileKey: "test",
		chatKey:    "test.settings",
		defaults:   func(*Manager) testSettings { return testSettings{A: 1, B: "default"} },
		apply: func(s testSettings, p *testPatch) testSettings {
			if p == nil {
				return s
			}
			if p.A != nil {
				s.A = *p.A
			}
			if p.B != nil {
				s.B = *p.B
			}
			return s
		},
		customize: func(_ context.Context, _ *Manager, _ map[string]string, _ *user.Profile, v testSettings) testSettings {
			v.B = "custom:" + v.B
			return v
		},
	}

	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("settings: %v", err)
	}
	inherited, effective := layer.layers(ctx, m, settings)
	if inherited.A != 5 || inherited.B != "custom:profile" {
		t.Fatalf("inherited = %+v", inherited)
	}
	if effective.A != 9 || effective.B != "custom:profile" {
		t.Fatalf("effective = %+v", effective)
	}
}

// TestSettingsLayerIgnoresGarbage pins that a malformed profile/stored patch
// inherits instead of failing the read.
func TestSettingsLayerIgnoresGarbage(t *testing.T) {
	m, store, chatID := newT0Stack(t)
	ctx := context.Background()
	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"test": "not-an-object",
	}}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "test.settings", "{broken"); err != nil {
		t.Fatalf("chat setting: %v", err)
	}

	layer := settingsLayer[testSettings, testPatch]{
		profileKey: "test",
		chatKey:    "test.settings",
		defaults:   func(*Manager) testSettings { return testSettings{A: 1, B: "default"} },
		apply:      func(s testSettings, p *testPatch) testSettings { return s },
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("settings: %v", err)
	}
	inherited, effective := layer.layers(ctx, m, settings)
	if inherited.A != 1 || inherited.B != "default" || effective != inherited {
		t.Fatalf("inherited=%+v effective=%+v", inherited, effective)
	}
}

// TestSettingsLayerProfileApply pins the materialized-profile hook: the
// profile step can replace (including an explicit clear) while the chat patch
// keeps the sparse apply rule.
func TestSettingsLayerProfileApply(t *testing.T) {
	m, store, chatID := newT0Stack(t)
	ctx := context.Background()
	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"test": map[string]any{"b": ""},
	}}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "test.settings", `{"b":"chat"}`); err != nil {
		t.Fatalf("chat setting: %v", err)
	}

	layer := settingsLayer[testSettings, testPatch]{
		profileKey: "test",
		chatKey:    "test.settings",
		defaults:   func(*Manager) testSettings { return testSettings{A: 1, B: "default"} },
		apply: func(s testSettings, p *testPatch) testSettings {
			if p != nil && p.B != nil && *p.B != "" {
				s.B = *p.B
			}
			return s
		},
		profileApply: func(s testSettings, p *testPatch) testSettings {
			if p != nil && p.B != nil {
				s.B = *p.B
			}
			return s
		},
	}

	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("settings: %v", err)
	}
	inherited, effective := layer.layers(ctx, m, settings)
	if inherited.B != "" {
		t.Fatalf("profile empty value should disable: %+v", inherited)
	}
	if effective.B != "chat" {
		t.Fatalf("chat patch should still apply: %+v", effective)
	}
}

// TestSettingsLayerResolveMissingChat pins the error path.
func TestSettingsLayerResolveMissingChat(t *testing.T) {
	m, _, _ := newT0Stack(t)
	layer := settingsLayer[testSettings, testPatch]{
		profileKey: "test",
		chatKey:    "test.settings",
		defaults:   func(*Manager) testSettings { return testSettings{} },
		apply:      func(s testSettings, p *testPatch) testSettings { return s },
	}
	if _, _, err := layer.resolve(context.Background(), m, 99999); err == nil {
		t.Fatal("missing chat should error")
	}
}
