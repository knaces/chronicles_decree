package chat

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func TestPromptSourceSnapshotMapsState(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.connections["c1"] = true
	env.promptbooks["pb1"] = true
	created := env.createChat(CreateInput{Name: "Source", ConnectionID: "c1"})

	u := env.appendRow(created.ID, RowInput{Role: "user", Text: "hi user"})
	env.clock.Advance(time.Second)
	a := env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "m1", Text: "hello", Origin: "party", Meta: RowMeta{Phase: "party"},
	})

	book, err := env.mgr.CreateLorebook(ctx, created.ID, "Book")
	if err != nil {
		t.Fatalf("CreateLorebook: %v", err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, created.ID, book.ID, LorebookEntryInput{
		Key: "dragon", Position: 0, Spec: json.RawMessage(`{"description":"dragons rule"}`),
	}); err != nil {
		t.Fatalf("CreateLorebookEntry: %v", err)
	}
	// Insert a malformed stored lore entry directly: snapshot must skip it.
	sess, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		now := env.nowMs()
		if _, err := tx.Exec(ctx,
			`INSERT INTO chat_lorebook (id, name, created_at, updated_at, revision) VALUES ('zbad', 'ZBad', ?, ?, 1)`,
			now, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO chat_lorebook_entry (id, book_id, entry_key, position, spec_json, created_at, updated_at, revision)
			 VALUES ('bade', 'zbad', 'bad', 0, '{}', ?, ?, 1)`,
			now, now); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_lorebook_entry (id, book_id, entry_key, position, spec_json, created_at, updated_at, revision)
			 VALUES ('badj', 'zbad', 'badjson', 1, 'not-json', ?, ?, 1)`,
			now, now)
		return err
	}); err != nil {
		sess.Release()
		t.Fatalf("insert malformed lore: %v", err)
	}
	sess.Release()

	env.clock.Advance(time.Second)
	settings, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{
		"context.settings.max_tokens":    2048,
		"context.settings.rebuild_turns": 0,
		"toggles.instructions":           map[string]any{"intro": false, "keep": true},
		"toggles.promptbook":             map[string]bool{"pb1": true},
		"promptbook.refs":                []string{"pb1"},
		"regex.disabled":                 []string{"r1"},
		"actions.toggles.db":             false,
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings: %v", err)
	}
	_ = settings

	env.seedRowCompression(created.ID, a.ID, "sum-a", "comp-a", "model-a", 0)
	activity := env.nowMs()

	var (
		rosterCalls  int
		resolveCalls int
		extCalls     int
		rosterTxRows int
		extTxRows    int
		seenSettings map[string]any
		seenRoster   scroll.PartyRoster
		profileData  = PromptProfileData{
			Card:                &scroll.Card{ID: "u1", Name: "Mira World"},
			Scenario:            &scroll.Scenario{ID: "s1", Name: "night"},
			Characters:          map[string]scroll.CharacterSheet{"char-user": {ID: "char-user", Name: "Sheet User"}},
			Promptbook:          []scroll.PromptbookEntry{{ID: "pb1", Placement: "instruction", Text: "pb text"}},
			Scroll:              scroll.ScrollSettings{TurnGrouping: scroll.GroupingFullRound, Lore: scroll.LoreSettings{Tokens: 500}},
			ActionWriter:        "writer",
			ImageModel:          "img-model",
			FinalInstruction:    "final",
			FinalRole:           "system",
			PartyPrompts:        scroll.PartyPrompts{Pre: "party pre"},
			UniversePrompts:     scroll.UniversePrompts{Reactions: "reactions"},
			ImagePrompts:        scroll.ImagePrompts{Pre: "image pre"},
			RequestRuleRevision: "rev-1",
		}
		wantExt = &scroll.ExtensionSnapshot{Records: []scroll.ExtensionRecord{{
			ExtUID: "ext", Namespace: "ns", Entry: "e", ValueJSON: "{}", Revision: 1,
		}}}
		rosterWant = scroll.PartyRoster{
			Members: []scroll.PartyMember{
				{ID: "user", Name: "Alice", CharacterID: "char-user", Enabled: true, Present: true, IsUser: true},
				{ID: "m1", Name: "Bob", CharacterID: "char-bob"},
			},
			Names: map[string]string{"user": "Alice", "m1": "Bob"},
		}
	)
	src := NewPromptSource(env.mgr, PromptSourceDeps{
		PartyRoster: func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error) {
			rosterCalls++
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&rosterTxRows); err != nil {
				return scroll.PartyRoster{}, err
			}
			return rosterWant, nil
		},
		ResolveProfile: func(ctx context.Context, values map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
			resolveCalls++
			seenSettings = values
			seenRoster = roster
			return profileData, nil
		},
		ExtensionSnapshot: func(ctx context.Context, tx storage.Tx, values map[string]any) (*scroll.ExtensionSnapshot, error) {
			extCalls++
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&extTxRows); err != nil {
				return nil, err
			}
			return wantExt, nil
		},
	})

	snap, err := src.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if rosterCalls != 1 || resolveCalls != 1 || extCalls != 1 || rosterTxRows != 2 || extTxRows != 2 {
		t.Fatalf("callbacks calls=%d/%d/%d txRows=%d/%d", rosterCalls, resolveCalls, extCalls, rosterTxRows, extTxRows)
	}
	if seenSettings != nil {
		if _, ok := seenSettings["connection_id"]; !ok {
			t.Fatalf("resolver settings missing connection_id: %v", seenSettings)
		}
	}
	if len(seenRoster.Members) != 2 || seenRoster.Members[0].Name != "Alice" {
		t.Fatalf("resolver roster = %+v", seenRoster)
	}

	if len(snap.Rows) != 2 {
		t.Fatalf("rows = %d, want 2", len(snap.Rows))
	}
	r0, r1 := snap.Rows[0], snap.Rows[1]
	if r0.ID != u.ID || r0.Position != int(u.Position) || r0.Role != "user" || r0.Text != "hi user" {
		t.Fatalf("row0 = %+v", r0)
	}
	if r1.ID != a.ID || r1.Role != "assistant" || r1.Text != "hello" || r1.Member != "m1" ||
		r1.Origin != "party" || r1.Summary != "sum-a" || r1.CompressedText != "comp-a" ||
		r1.CompressedModel != "model-a" || r1.CompressedAt != activity {
		t.Fatalf("row1 = %+v", r1)
	}

	s := snap.Settings
	if s.MaxTokens == nil || *s.MaxTokens != 2048 {
		t.Fatalf("MaxTokens = %v", s.MaxTokens)
	}
	if s.RebuildTurns == nil || *s.RebuildTurns != 0 {
		t.Fatalf("RebuildTurns = %v", s.RebuildTurns)
	}
	if s.InstructionToggles["intro"] != false || s.InstructionToggles["keep"] != true {
		t.Fatalf("InstructionToggles = %v", s.InstructionToggles)
	}
	if s.PromptbookToggles["pb1"] != true {
		t.Fatalf("PromptbookToggles = %v", s.PromptbookToggles)
	}
	if len(s.PromptbookRefs) != 1 || s.PromptbookRefs[0] != "pb1" {
		t.Fatalf("PromptbookRefs = %v", s.PromptbookRefs)
	}
	if len(s.RegexDisabled) != 1 || s.RegexDisabled[0] != "r1" {
		t.Fatalf("RegexDisabled = %v", s.RegexDisabled)
	}
	if s.ActionsDBEnabled {
		t.Fatal("ActionsDBEnabled = true, want explicit false")
	}
	if s.Grouping != "" {
		t.Fatalf("Grouping = %q, want zero", s.Grouping)
	}
	if s.ConnectionID != "c1" {
		t.Fatalf("ConnectionID = %q", s.ConnectionID)
	}
	if s.UserDisplayName != "Alice" {
		t.Fatalf("UserDisplayName = %q", s.UserDisplayName)
	}
	if s.UniverseDisplayName != "Mira World" {
		t.Fatalf("UniverseDisplayName = %q", s.UniverseDisplayName)
	}

	if len(snap.ChatLore) != 1 {
		t.Fatalf("ChatLore len = %d, want 1 (malformed skipped): %+v", len(snap.ChatLore), snap.ChatLore)
	}
	entry := snap.ChatLore[0]
	if entry.ID != "1" || entry.Home != lore.HomeChat || entry.Name != "dragon" ||
		entry.Self != "" || entry.Description != "dragons rule" || !entry.Enabled {
		t.Fatalf("lore entry = %+v", entry)
	}
	if len(snap.Party.Members) != 2 || snap.Party.Members[0].ID != "user" {
		t.Fatalf("Party = %+v", snap.Party)
	}
	if snap.Card == nil || snap.Card.Name != "Mira World" || snap.Scenario == nil || snap.Scenario.Name != "night" {
		t.Fatalf("card/scenario = %+v / %+v", snap.Card, snap.Scenario)
	}
	if snap.Characters["char-user"].Name != "Sheet User" {
		t.Fatalf("Characters = %+v", snap.Characters)
	}
	if len(snap.Promptbook) != 1 || snap.Promptbook[0].ID != "pb1" {
		t.Fatalf("Promptbook = %+v", snap.Promptbook)
	}
	if snap.Extensions == nil || len(snap.Extensions.Records) != 1 || snap.Extensions.Records[0].ExtUID != "ext" {
		t.Fatalf("Extensions = %+v", snap.Extensions)
	}
	if snap.Scroll.Lore.Tokens != 500 || snap.ActionWriter != "writer" || snap.ImageModel != "img-model" ||
		snap.FinalInstruction != "final" || snap.FinalRole != "system" ||
		snap.PartyPrompts.Pre != "party pre" || snap.UniversePrompts.Reactions != "reactions" ||
		snap.ImagePrompts.Pre != "image pre" || snap.RequestRuleRevision != "rev-1" {
		t.Fatalf("profile fields not mapped: %+v", snap)
	}
	if snap.LastCommittedRowID != a.ID {
		t.Fatalf("LastCommittedRowID = %q, want %q", snap.LastCommittedRowID, a.ID)
	}
	if snap.LastActivityAt != activity || snap.CommitSeq != activity {
		t.Fatalf("LastActivityAt=%d CommitSeq=%d, want %d", snap.LastActivityAt, snap.CommitSeq, activity)
	}
}

func TestPromptSourceSkipsSystemRowsFromPromptHistory(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "SystemRows"})
	env.clock.Advance(time.Second)
	u := env.appendRow(created.ID, RowInput{Role: "user", Text: "visible user"})
	env.clock.Advance(time.Second)
	a := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "visible assistant", Meta: RowMeta{Phase: "reply"}})
	visibleActivity := env.nowMs()
	env.clock.Advance(time.Second)
	sys := env.appendRow(created.ID, RowInput{Role: "system", Text: "hidden system metadata"})
	if sys.CreatedAt <= visibleActivity || sys.UpdatedAt <= visibleActivity {
		t.Fatalf("system row timestamps not newer: %+v", sys)
	}

	src := NewPromptSource(env.mgr, PromptSourceDeps{
		ResolveProfile: func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
			return PromptProfileData{}, nil
		},
	})
	snap, err := src.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if len(snap.Rows) != 2 || snap.Rows[0].ID != u.ID || snap.Rows[1].ID != a.ID {
		t.Fatalf("prompt rows = %+v, want visible user/assistant only", snap.Rows)
	}
	for _, r := range snap.Rows {
		if r.Role == "system" || r.ID == sys.ID {
			t.Fatalf("system row leaked into prompt history: %+v", r)
		}
	}
	if snap.LastCommittedRowID != a.ID {
		t.Fatalf("LastCommittedRowID = %q, want %q (system row must not advance)", snap.LastCommittedRowID, a.ID)
	}
	if snap.LastActivityAt != visibleActivity || snap.CommitSeq != visibleActivity {
		t.Fatalf("LastActivityAt=%d CommitSeq=%d, want %d (system row must not advance)", snap.LastActivityAt, snap.CommitSeq, visibleActivity)
	}

	// Stored rows API and search still include system rows.
	rows := env.rows(created.ID)
	if len(rows) != 3 || rows[2].ID != sys.ID || rows[2].Role != "system" {
		t.Fatalf("stored rows = %+v, want system row retained", rows)
	}
	if hits, err := env.mgr.SearchChat(ctx, created.ID, "metadata", 0); err != nil || len(hits) != 1 || hits[0].Row.ID != sys.ID {
		t.Fatalf("search system row = %+v, %v; want hit", hits, err)
	}

	// Settings activity still contributes when newer than visible rows.
	env.clock.Advance(time.Second)
	settingsTime := env.nowMs()
	if _, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{"actions.toggles.db": true}, nil); err != nil {
		t.Fatalf("PatchSettings: %v", err)
	}
	snap, err = src.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot after settings: %v", err)
	}
	if snap.LastCommittedRowID != a.ID || snap.LastActivityAt != settingsTime {
		t.Fatalf("after settings LastCommittedRowID=%q LastActivityAt=%d, want %q/%d", snap.LastCommittedRowID, snap.LastActivityAt, a.ID, settingsTime)
	}
	// A chat with only system rows has no prompt rows or last committed row.
	sysChat := env.createChat(CreateInput{Name: "OnlySystem"})
	env.appendRow(sysChat.ID, RowInput{Role: "system", Text: "only system"})
	snap, err = src.Snapshot(ctx, sysChat.ID)
	if err != nil {
		t.Fatalf("Snapshot only system: %v", err)
	}
	if len(snap.Rows) != 0 || snap.LastCommittedRowID != "" {
		t.Fatalf("only-system snapshot rows=%+v lastID=%q, want empty", snap.Rows, snap.LastCommittedRowID)
	}
}

func TestPromptSourceCarriesProfileLorePreservingOrderAndFields(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "LoreCarrier"})
	book, err := env.mgr.CreateLorebook(ctx, created.ID, "ChatBook")
	if err != nil {
		t.Fatalf("CreateLorebook: %v", err)
	}
	if _, err := env.mgr.CreateLorebookEntry(ctx, created.ID, book.ID, LorebookEntryInput{
		Key: "chat-key", Position: 0, Spec: json.RawMessage(`{"description":"chat entry"}`),
	}); err != nil {
		t.Fatalf("CreateLorebookEntry: %v", err)
	}
	profileLore := []lore.Entry{
		{
			Home: "G2", ID: "p-1", Name: "Profile One", Self: "Self One", Character: "Char One",
			Enabled: true, Description: "profile one body", Surfaces: nil,
		},
		{
			Home: "G4", ID: "p-2", Name: "Profile Two", Self: "Self Two",
			Enabled: true, Description: "profile two body",
		},
	}
	src := NewPromptSource(env.mgr, PromptSourceDeps{
		ResolveProfile: func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
			return PromptProfileData{ProfileLore: profileLore}, nil
		},
	})
	snap, err := src.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if len(snap.ChatLore) != 3 {
		t.Fatalf("ChatLore len = %d, want 3 (chat G1 first + profile in order)", len(snap.ChatLore))
	}
	g1 := snap.ChatLore[0]
	if g1.ID != "1" || g1.Home != lore.HomeChat || g1.Name != "chat-key" || g1.Description != "chat entry" {
		t.Fatalf("chat G1 entry = %+v", g1)
	}
	for i, want := range profileLore {
		got := snap.ChatLore[i+1]
		if got.Home != want.Home || got.ID != want.ID || got.Name != want.Name ||
			got.Self != want.Self || got.Character != want.Character ||
			got.Description != want.Description || got.Enabled != want.Enabled {
			t.Errorf("profile lore %d = %+v, want %+v", i, got, want)
		}
	}
	if snap.ChatLore != nil && len(snap.ChatLore) > 0 && &snap.ChatLore[1] == &profileLore[0] {
		t.Fatal("profile lore backing array aliased")
	}
}

func TestPromptSourceSnapshotToleratesUnknownPersistedSettingsKeys(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "FutureKeys"})
	sess, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE chat_settings SET data_json = ? WHERE id = 1`,
			`{"connection_id":"","future.key":"kept","actions.toggles.db":false}`)
		return err
	}); err != nil {
		sess.Release()
		t.Fatalf("seed unknown settings: %v", err)
	}
	sess.Release()
	var seen map[string]any
	src := NewPromptSource(env.mgr, PromptSourceDeps{
		ResolveProfile: func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
			seen = settings
			return PromptProfileData{}, nil
		},
	})
	snap, err := src.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if seen["future.key"] != "kept" {
		t.Fatalf("resolver did not receive preserved unknown key: %v", seen)
	}
	if snap.Settings.ActionsDBEnabled {
		t.Fatal("ActionsDBEnabled = true, want explicit false preserved")
	}
}

func TestPromptSourceActionsDBDefaultAndNumericMapping(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Defaults"})
	src := NewPromptSource(env.mgr, PromptSourceDeps{
		ResolveProfile: func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
			return PromptProfileData{}, nil
		},
	})
	snap, err := src.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if !snap.Settings.ActionsDBEnabled {
		t.Fatal("ActionsDBEnabled = false on absent action toggle, want true")
	}
	if snap.Settings.MaxTokens != nil || snap.Settings.RebuildTurns != nil {
		t.Fatalf("unexpected setting overrides: %+v", snap.Settings)
	}
	if snap.Extensions != nil {
		t.Fatalf("Extensions = %+v, want nil without callback", snap.Extensions)
	}
	if snap.Settings.UniverseDisplayName != "" || snap.Settings.UserDisplayName != "" {
		t.Fatalf("display names = %q / %q, want empty", snap.Settings.UniverseDisplayName, snap.Settings.UserDisplayName)
	}

	good := mapPromptChatSettings(map[string]any{
		"context.settings.max_tokens":    json.Number("4096"),
		"context.settings.rebuild_turns": int64(0),
		"toggles.instructions":           map[string]bool{"a": true},
		"toggles.promptbook":             map[string]any{"p": false},
		"promptbook.refs":                []any{"r1", "r2"},
		"regex.disabled":                 []string{"x"},
		"actions.toggles.db":             false,
		"connection_id":                  "  c1  ",
	})
	if good.MaxTokens == nil || *good.MaxTokens != 4096 {
		t.Fatalf("numeric json.Number MaxTokens = %v", good.MaxTokens)
	}
	if good.RebuildTurns == nil || *good.RebuildTurns != 0 {
		t.Fatalf("int64 rebuild = %v", good.RebuildTurns)
	}
	if good.InstructionToggles["a"] != true || good.PromptbookToggles["p"] != false {
		t.Fatalf("toggles = %v / %v", good.InstructionToggles, good.PromptbookToggles)
	}
	if len(good.PromptbookRefs) != 2 || good.RegexDisabled[0] != "x" || good.ActionsDBEnabled || good.ConnectionID != "c1" {
		t.Fatalf("good settings = %+v", good)
	}

	floatSettings := mapPromptChatSettings(map[string]any{
		"context.settings.max_tokens":    float64(1000),
		"context.settings.rebuild_turns": int(3),
	})
	if floatSettings.MaxTokens == nil || *floatSettings.MaxTokens != 1000 ||
		floatSettings.RebuildTurns == nil || *floatSettings.RebuildTurns != 3 {
		t.Fatalf("float/int settings = %+v", floatSettings)
	}

	bad := mapPromptChatSettings(map[string]any{
		"context.settings.max_tokens":    "bad",
		"context.settings.rebuild_turns": 1.5,
		"toggles.instructions":           map[string]any{"a": "yes"},
		"toggles.promptbook":             5,
		"promptbook.refs":                []any{1},
		"regex.disabled":                 map[string]any{},
		"actions.toggles.db":             "false",
		"connection_id":                  7,
	})
	if bad.MaxTokens != nil || bad.RebuildTurns != nil || bad.InstructionToggles != nil ||
		bad.PromptbookToggles != nil || bad.PromptbookRefs != nil || bad.RegexDisabled != nil {
		t.Fatalf("malformed settings mapped: %+v", bad)
	}
	if !bad.ActionsDBEnabled {
		t.Fatal("malformed action toggle should fall back to absent=true")
	}
	if bad.ConnectionID != "" {
		t.Fatalf("malformed connection_id = %q", bad.ConnectionID)
	}
}

func TestPromptSourceExtensionsNilVersusCallback(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Ext"})
	resolve := func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
		return PromptProfileData{}, nil
	}
	noExt := NewPromptSource(env.mgr, PromptSourceDeps{ResolveProfile: resolve})
	snap, err := noExt.Snapshot(ctx, created.ID)
	if err != nil || snap.Extensions != nil {
		t.Fatalf("nil callback snapshot = %+v, %v", snap.Extensions, err)
	}

	emptyExt := NewPromptSource(env.mgr, PromptSourceDeps{
		ResolveProfile: resolve,
		ExtensionSnapshot: func(ctx context.Context, tx storage.Tx, settings map[string]any) (*scroll.ExtensionSnapshot, error) {
			return &scroll.ExtensionSnapshot{}, nil
		},
	})
	snap, err = emptyExt.Snapshot(ctx, created.ID)
	if err != nil || snap.Extensions == nil {
		t.Fatalf("empty callback snapshot = %+v, %v, want non-nil pointer", snap.Extensions, err)
	}

	nilReturn := NewPromptSource(env.mgr, PromptSourceDeps{
		ResolveProfile: resolve,
		ExtensionSnapshot: func(ctx context.Context, tx storage.Tx, settings map[string]any) (*scroll.ExtensionSnapshot, error) {
			return nil, nil
		},
	})
	snap, err = nilReturn.Snapshot(ctx, created.ID)
	if err != nil || snap.Extensions != nil {
		t.Fatalf("nil-return snapshot = %+v, %v, want nil", snap.Extensions, err)
	}
}

func TestPromptSourceDisplayNameDerivation(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Names"})
	cases := []struct {
		name       string
		roster     scroll.PartyRoster
		characters map[string]scroll.CharacterSheet
		card       *scroll.Card
		wantUser   string
		wantWorld  string
	}{
		{
			name: "user row name wins",
			roster: scroll.PartyRoster{Members: []scroll.PartyMember{
				{ID: "user", Name: "Row Name", CharacterID: "char1", IsUser: true},
			}},
			characters: map[string]scroll.CharacterSheet{"char1": {Name: "Sheet Name"}},
			card:       &scroll.Card{Name: "Card Name"},
			wantUser:   "Row Name",
			wantWorld:  "Card Name",
		},
		{
			name: "character sheet fallback",
			roster: scroll.PartyRoster{Members: []scroll.PartyMember{
				{ID: "user", CharacterID: "char1", IsUser: true},
			}},
			characters: map[string]scroll.CharacterSheet{"char1": {Name: "Sheet Name"}},
			card:       nil,
			wantUser:   "Sheet Name",
			wantWorld:  "",
		},
		{
			name: "explicit empty fallback",
			roster: scroll.PartyRoster{Members: []scroll.PartyMember{
				{ID: "user", CharacterID: "missing", IsUser: true},
			}},
			characters: map[string]scroll.CharacterSheet{"char1": {Name: "Sheet Name"}},
			card:       &scroll.Card{},
			wantUser:   "",
			wantWorld:  "",
		},
		{
			name: "no user row",
			roster: scroll.PartyRoster{Members: []scroll.PartyMember{
				{ID: "1", Name: "NPC"},
			}},
			characters: map[string]scroll.CharacterSheet{"char1": {Name: "Sheet Name"}},
			card:       &scroll.Card{Name: "Universe"},
			wantUser:   "",
			wantWorld:  "Universe",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := NewPromptSource(env.mgr, PromptSourceDeps{
				PartyRoster: func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error) {
					return tc.roster, nil
				},
				ResolveProfile: func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
					return PromptProfileData{Card: tc.card, Characters: tc.characters}, nil
				},
			})
			snap, err := src.Snapshot(ctx, created.ID)
			if err != nil {
				t.Fatalf("Snapshot: %v", err)
			}
			if snap.Settings.UserDisplayName != tc.wantUser {
				t.Fatalf("UserDisplayName = %q, want %q", snap.Settings.UserDisplayName, tc.wantUser)
			}
			if snap.Settings.UniverseDisplayName != tc.wantWorld {
				t.Fatalf("UniverseDisplayName = %q, want %q", snap.Settings.UniverseDisplayName, tc.wantWorld)
			}
		})
	}
}

func TestPromptSourceRequiresManagerAndResolver(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Nil"})
	resolve := func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
		return PromptProfileData{}, nil
	}
	if _, err := NewPromptSource(nil, PromptSourceDeps{ResolveProfile: resolve}).Snapshot(ctx, created.ID); err == nil {
		t.Fatal("nil manager snapshot = nil error")
	} else {
		mustAppErr(t, err, apperr.CodeInternal)
	}
	if _, err := NewPromptSource(env.mgr, PromptSourceDeps{}).Snapshot(ctx, created.ID); err == nil {
		t.Fatal("nil resolver snapshot = nil error")
	} else {
		mustAppErr(t, err, apperr.CodeInternal)
	}
	var nilSource *PromptSource
	if _, err := nilSource.Snapshot(ctx, created.ID); err == nil {
		t.Fatal("nil source snapshot = nil error")
	} else {
		mustAppErr(t, err, apperr.CodeInternal)
	}
}

func TestPromptSourceSingleReadTxNoNestedDeadlock(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Tx"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "hello"})
	src := NewPromptSource(env.mgr, PromptSourceDeps{
		PartyRoster: func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error) {
			var n int
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&n); err != nil {
				return scroll.PartyRoster{}, err
			}
			return scroll.PartyRoster{}, nil
		},
		ResolveProfile: func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error) {
			return PromptProfileData{}, nil
		},
		ExtensionSnapshot: func(ctx context.Context, tx storage.Tx, settings map[string]any) (*scroll.ExtensionSnapshot, error) {
			var data string
			if err := tx.QueryRow(ctx, `SELECT data_json FROM chat_settings WHERE id = 1`).Scan(&data); err != nil {
				return nil, err
			}
			return &scroll.ExtensionSnapshot{}, nil
		},
	})
	done := make(chan error, 1)
	go func() {
		_, err := src.Snapshot(ctx, created.ID)
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Snapshot: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("PromptSource.Snapshot deadlocked or opened a nested chat session")
	}
}
