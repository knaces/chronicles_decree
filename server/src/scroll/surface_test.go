package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

const scopedCardJSON = `{
  "name": "CYOA",
  "instructions": [
    {"name": "core", "instructions": "Core rules.", "default_toggle": true},
    {"name": "party_only", "instructions": "Party rules.", "default_toggle": true, "scope": ["party"]},
    {"name": "universe_req", "instructions": "Universe rules.", "required": true, "scope": ["universe"]}
  ],
  "post_instructions": [
    {"name": "user_tail", "instructions": "User tail.", "default_toggle": true, "scope": ["user"]}
  ],
  "scenarios": [
    {"name": "pokemon", "instruction": "Scene rules.", "post_instruction": "Scene tail.", "scope": ["universe"]}
  ]
}`

func staticTexts(payload scroll.Payload) []string {
	out := make([]string, 0, len(payload.Blocks))
	for _, b := range payload.Blocks {
		if b.Section == scroll.SectionStatic {
			out = append(out, b.Text)
		}
	}
	return out
}

func hasText(payload scroll.Payload, text string) bool {
	for _, b := range payload.Blocks {
		if strings.Contains(b.Text, text) {
			return true
		}
	}
	return false
}

func mustWindow(t *testing.T, m *scroll.Manager, chatID int64, win scroll.Window) scroll.Payload {
	t.Helper()
	payload, err := m.Window(context.Background(), chatID, win)
	if err != nil {
		t.Fatalf("Window %+v: %v", win, err)
	}
	return payload
}

// TestSurfacePayloadsFilterScopedSources pins the D-127 core: card
// instruction/post, scenario, and promptbook blocks appear only on the surface
// their scope selects; unscoped sources stay everywhere.
func TestSurfacePayloadsFilterScopedSources(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, scopedCardJSON)
	ctx := context.Background()

	pb := promptbook.New(store)
	static, err := pb.Upsert(ctx, promptbook.Entry{
		Name: "party_note", Text: "Party note.", Scope: promptscope.Set{promptscope.Party},
	})
	if err != nil {
		t.Fatalf("static Upsert: %v", err)
	}
	post, err := pb.Upsert(ctx, promptbook.Entry{
		Name: "universe_note", Text: "Universe note.", Placement: promptbook.PlacementPost,
		Scope: promptscope.Set{promptscope.Universe},
	})
	if err != nil {
		t.Fatalf("post Upsert: %v", err)
	}
	if _, err := user.New(store).Update(ctx, user.Profile{
		Name:   "Knace",
		Config: map[string]any{"promptbook": []any{static.Name, post.Name}},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}

	userPayload := mustWindow(t, m, chatID, scroll.Window{})
	partyPayload := mustWindow(t, m, chatID, scroll.Window{Surface: promptscope.Party})
	universePayload := mustWindow(t, m, chatID, scroll.Window{Surface: promptscope.Universe})

	if !hasText(userPayload, "Core rules.") || !hasText(userPayload, "User tail.") {
		t.Fatalf("user payload missing core/user tail: %v", staticTexts(userPayload))
	}
	for _, rejected := range []string{"Party rules.", "Universe rules.", "Scene rules.", "Scene tail.", "Party note.", "Universe note."} {
		if hasText(userPayload, rejected) {
			t.Fatalf("user payload leaked %q", rejected)
		}
	}

	if !hasText(partyPayload, "Core rules.") || !hasText(partyPayload, "Party rules.") || !hasText(partyPayload, "Party note.") {
		t.Fatalf("party payload missing party blocks: %v", staticTexts(partyPayload))
	}
	for _, rejected := range []string{"Universe rules.", "Scene rules.", "Scene tail.", "User tail.", "Universe note."} {
		if hasText(partyPayload, rejected) {
			t.Fatalf("party payload leaked %q", rejected)
		}
	}

	if !hasText(universePayload, "Core rules.") || !hasText(universePayload, "Universe rules.") ||
		!hasText(universePayload, "Scene rules.") || !hasText(universePayload, "Scene tail.") ||
		!hasText(universePayload, "Universe note.") {
		t.Fatalf("universe payload missing scoped blocks: %v", staticTexts(universePayload))
	}
	for _, rejected := range []string{"Party rules.", "Party note.", "User tail."} {
		if hasText(universePayload, rejected) {
			t.Fatalf("universe payload leaked %q", rejected)
		}
	}
}

// TestScopeCachesSplitOnlyOnStatic pins the cache boundary: post-only scope
// differences keep one prefix hash (the provider key), while a scoped static
// block changes it.
func TestScopeCachesSplitOnlyOnStatic(t *testing.T) {
	t.Parallel()
	postOnly := `{
	  "name": "CYOA",
	  "instructions": [{"name": "core", "instructions": "Core.", "default_toggle": true}],
	  "post_instructions": [{"name": "tail", "instructions": "Tail.", "default_toggle": true, "scope": ["user"]}]
	}`
	m, _, chatID := newStackCard(t, postOnly)
	userPayload := mustWindow(t, m, chatID, scroll.Window{})
	universePayload := mustWindow(t, m, chatID, scroll.Window{Surface: promptscope.Universe})
	if userPayload.PromptCacheKey == "" || userPayload.PromptCacheKey != universePayload.PromptCacheKey {
		t.Fatalf("post-only scope split the prefix: %q vs %q", userPayload.PromptCacheKey, universePayload.PromptCacheKey)
	}

	staticScoped := `{
	  "name": "CYOA",
	  "instructions": [
	    {"name": "core", "instructions": "Core.", "default_toggle": true},
	    {"name": "party", "instructions": "Party.", "default_toggle": true, "scope": ["party"]}
	  ]
	}`
	m2, _, chatID2 := newStackCard(t, staticScoped)
	user2 := mustWindow(t, m2, chatID2, scroll.Window{})
	party2 := mustWindow(t, m2, chatID2, scroll.Window{Surface: promptscope.Party})
	if user2.PromptCacheKey == party2.PromptCacheKey {
		t.Fatalf("static scope change kept the prefix: %q", user2.PromptCacheKey)
	}
}

// TestRequiredScopedInstructionStaysOnItsSurface pins that Required removes
// only the per-chat toggle; it never crosses a surface.
func TestRequiredScopedInstructionStaysOnItsSurface(t *testing.T) {
	t.Parallel()
	card := `{
	  "name": "CYOA",
	  "instructions": [
	    {"name": "uni", "instructions": "Universe only.", "required": true, "scope": ["universe"]}
	  ]
	}`
	m, store, chatID := newStackCard(t, card)
	ctx := context.Background()
	if err := store.SetUniverseSetting(ctx, chatID, "toggles.instructions", `{"uni":false}`); err != nil {
		t.Fatalf("toggles: %v", err)
	}
	userPayload := mustWindow(t, m, chatID, scroll.Window{})
	universePayload := mustWindow(t, m, chatID, scroll.Window{Surface: promptscope.Universe})
	if hasText(userPayload, "Universe only.") {
		t.Fatal("required scoped instruction crossed to the user surface")
	}
	if !hasText(universePayload, "Universe only.") {
		t.Fatal("required scoped instruction missing from its surface")
	}
}

// TestScopeEditDirtiesEverySurfaceEngine pins that a promptbook scope edit
// reaches every open engine through the notify bus, not only the surface that
// happened to be pulled first.
func TestScopeEditDirtiesEverySurfaceEngine(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{"name": "CYOA"}`)
	ctx := context.Background()

	pb := promptbook.New(store)
	bus := notify.New()
	pb.SetNotifier(bus.Publish)
	cancel := m.Subscribe(bus)
	t.Cleanup(cancel)

	entry, err := pb.Upsert(ctx, promptbook.Entry{
		Name: "note", Text: "Scoped note.", Scope: promptscope.Set{promptscope.User},
	})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if _, err := user.New(store).Update(ctx, user.Profile{
		Name:   "Knace",
		Config: map[string]any{"promptbook": []any{entry.Name}},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}

	if !hasText(mustWindow(t, m, chatID, scroll.Window{}), "Scoped note.") {
		t.Fatal("user engine missing the scoped promptbook block")
	}
	if hasText(mustWindow(t, m, chatID, scroll.Window{Surface: promptscope.Party}), "Scoped note.") {
		t.Fatal("party engine included a user-only promptbook block")
	}

	// Move the entry to the party surface; both engines must rebuild.
	if _, err := pb.Upsert(ctx, promptbook.Entry{
		Name: entry.Name, Text: entry.Text, Scope: promptscope.Set{promptscope.Party},
	}); err != nil {
		t.Fatalf("Upsert scope change: %v", err)
	}
	if hasText(mustWindow(t, m, chatID, scroll.Window{}), "Scoped note.") {
		t.Fatal("user engine kept a stale promptbook block after scope edit")
	}
	if !hasText(mustWindow(t, m, chatID, scroll.Window{Surface: promptscope.Party}), "Scoped note.") {
		t.Fatal("party engine missed the scope edit")
	}
}
