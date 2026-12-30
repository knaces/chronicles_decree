package party

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestInitDefaultsAndPersona(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["char-persona"] = Character{ID: "char-persona", Name: "Mira"}
	env.personaID = "char-persona"
	env.personaName = ""
	env.createChat("chat1")

	p := env.get("chat1")
	if p.User != (User{Name: "Mira", CharacterID: "char-persona"}) {
		t.Fatalf("user = %+v", p.User)
	}
	if p.Members == nil || len(p.Members) != 0 {
		t.Fatalf("members = %#v, want non-nil empty", p.Members)
	}
	if p.Order != OrderRoster || p.ResponseMode != ResponseParallel ||
		p.UniverseReaction != UniverseReactionOff {
		t.Fatalf("party modes = %+v", p)
	}
	if p.Revision != 1 || p.CreatedAt != env.nowMs() || p.UpdatedAt != env.nowMs() {
		t.Fatalf("party timestamps/revision = %+v (now=%d)", p, env.nowMs())
	}

	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var nextSeq, createdAt, updatedAt, revision int64
		var order, response, universe string
		if err := tx.QueryRow(ctx,
			`SELECT next_member_seq, order_mode, response_mode, universe_reaction,
			        created_at, updated_at, revision
			 FROM party_state WHERE id = 1`).
			Scan(&nextSeq, &order, &response, &universe, &createdAt, &updatedAt, &revision); err != nil {
			t.Fatalf("read party_state: %v", err)
		}
		if nextSeq != 1 || order != OrderRoster || response != ResponseParallel ||
			universe != UniverseReactionOff || createdAt != env.nowMs() ||
			updatedAt != env.nowMs() || revision != 1 {
			t.Fatalf("party_state row = %d %q %q %q %d %d %d",
				nextSeq, order, response, universe, createdAt, updatedAt, revision)
		}
		var position, isUser, enabled, present, mCreated, mUpdated, mRev int64
		var id, name, charID, triggerMode, triggersJSON, togglesJSON, toggleStateJSON, connID, overridesJSON string
		if err := tx.QueryRow(ctx,
			`SELECT member_id, position, is_user, name, character_id, enabled, present,
			        trigger_mode, triggers_json, toggles_json, toggle_state_json,
			        connection_id, overrides_json, created_at, updated_at, revision
			 FROM party_member WHERE member_id = 'user'`).
			Scan(&id, &position, &isUser, &name, &charID, &enabled, &present,
				&triggerMode, &triggersJSON, &togglesJSON, &toggleStateJSON,
				&connID, &overridesJSON, &mCreated, &mUpdated, &mRev); err != nil {
			t.Fatalf("read user row: %v", err)
		}
		if id != UserMemberID || position != 0 || isUser != 1 || name != "Mira" ||
			charID != "char-persona" || enabled != 1 || present != 1 ||
			triggerMode != TriggerModeNormal || triggersJSON != "[]" ||
			togglesJSON != "{}" || toggleStateJSON != "{}" ||
			connID != "" || overridesJSON != "{}" || mCreated != env.nowMs() ||
			mUpdated != env.nowMs() || mRev != 1 {
			t.Fatalf("user row = %q %d %d %q %q %d %d %q %q %q %q %q %q %d %d %d",
				id, position, isUser, name, charID, enabled, present, triggerMode,
				triggersJSON, togglesJSON, toggleStateJSON, connID,
				overridesJSON, mCreated, mUpdated, mRev)
		}
		return nil
	})

	// Persona validation errors propagate through InitTx.
	env2 := newPartyEnv(t)
	env2.personaFn = func(ctx context.Context) (string, string, error) {
		return "", "", apperr.Validation("invalid profile persona", "bad persona")
	}
	env2.createEmptyChatData("pbad")
	sess, err := env2.store.Acquire(context.Background(), "pbad")
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	werr := sess.DB.Write(context.Background(), func(tx storage.Tx) error {
		return env2.mgr.InitTx(context.Background(), tx)
	})
	sess.Release()
	mustAppError(t, werr, apperr.CodeValidation)
	if _, err := env2.mgr.Get(context.Background(), "pbad"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after failed InitTx = %v, want not found", err)
	}

	// Missing persona character when name is empty becomes validation.
	env3 := newPartyEnv(t)
	env3.personaID = "missing-char"
	env3.createEmptyChatData("pmissing")
	sess3, err := env3.store.Acquire(context.Background(), "pmissing")
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	werr = sess3.DB.Write(context.Background(), func(tx storage.Tx) error {
		return env3.mgr.InitTx(context.Background(), tx)
	})
	sess3.Release()
	mustAppError(t, werr, apperr.CodeValidation)
}

func TestGetPutMissingChatAndState(t *testing.T) {
	env := newPartyEnv(t)
	ctx := context.Background()

	if _, err := env.mgr.Get(ctx, "ghost"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get missing chat = %v, want not found", err)
	}
	assertNoChatFile(t, env.store, "ghost")

	if _, err := env.mgr.Put(ctx, "ghost", PutInput{}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Put missing chat = %v, want not found", err)
	}
	assertNoChatFile(t, env.store, "ghost")

	if _, err := env.mgr.Get(ctx, "bad/id"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Get invalid chat id = %v, want validation", err)
	}

	hookErr := apperr.NotFound("chat not found")
	env.chatExistsFn = func(ctx context.Context, chatID string) error { return hookErr }
	env.createChat("chat-hook")
	if _, err := env.mgr.Get(ctx, "chat-hook"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get with ChatExists not found = %v", err)
	}

	env2 := newPartyEnv(t)
	env2.createEmptyChatData("emptydata")
	if _, err := env2.mgr.Get(ctx, "emptydata"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get missing party state = %v, want not found", err)
	}
	if _, err := env2.mgr.Put(ctx, "emptydata", PutInput{
		ExpectedRevision: 1,
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
	}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Put missing party state = %v, want not found", err)
	}
}

func TestPutRoundtripAndRosterLifecycle(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["char1"] = Character{ID: "char1", Name: "Alice Sheet"}
	env.chars["char2"] = Character{ID: "char2", Name: "Bob Sheet"}
	env.conns["conn1"] = true
	env.conns["conn2"] = true
	env.createChat("chat1")
	env.advance(time.Second)
	firstNow := env.nowMs()

	p1 := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "", CharacterID: "char2"},
		Order:            OrderRandom,
		ResponseMode:     ResponseGrouped,
		UniverseReaction: UniverseReactionGrouped,
		Members: []MemberInput{
			{
				Name:         "Alice",
				CharacterID:  "char1",
				Enabled:      boolPtr(false),
				Present:      boolPtr(true),
				TriggerMode:  TriggerModeSticky,
				Triggers:     []string{"keyword:hi", "always"},
				Toggles:      map[string]bool{"alert": false, "mood": true},
				ToggleState:  map[string]any{"alert": true, "mood": false},
				ConnectionID: "conn1",
				Overrides: map[string]any{
					"response_connection_id":   "conn2",
					"generation_connection_id": " conn1 ",
				},
			},
			{Name: "", CharacterID: "char2", ToggleState: map[string]any{}},
		},
	})
	if p1.Revision != 2 || p1.CreatedAt != env.nowMs()-1000 || p1.UpdatedAt != firstNow {
		t.Fatalf("p1 metadata = %+v", p1)
	}
	if p1.User != (User{Name: "Bob Sheet", CharacterID: "char2"}) {
		t.Fatalf("p1 user = %+v", p1.User)
	}
	if p1.Order != OrderRandom || p1.ResponseMode != ResponseGrouped ||
		p1.UniverseReaction != UniverseReactionGrouped {
		t.Fatalf("p1 modes = %+v", p1)
	}
	if len(p1.Members) != 2 {
		t.Fatalf("p1 members = %+v", p1.Members)
	}
	m1 := p1.Members[0]
	if m1.ID != "1" || m1.Name != "Alice" || m1.CharacterID != "char1" ||
		m1.Enabled || !m1.Present || m1.TriggerMode != TriggerModeSticky ||
		!reflect.DeepEqual(m1.Triggers, []string{"keyword:hi", "always"}) ||
		!reflect.DeepEqual(m1.Toggles, map[string]bool{"alert": false, "mood": true}) ||
		!reflect.DeepEqual(m1.ToggleState, map[string]any{"alert": true, "mood": false}) ||
		m1.ConnectionID != "conn1" ||
		!reflect.DeepEqual(m1.Overrides, map[string]any{
			"response_connection_id":   "conn2",
			"generation_connection_id": "conn1",
		}) ||
		m1.CreatedAt != firstNow || m1.UpdatedAt != firstNow || m1.Revision != 1 {
		t.Fatalf("p1 member[0] = %+v", m1)
	}
	m2 := p1.Members[1]
	if m2.ID != "2" || m2.Name != "Bob Sheet" || m2.CharacterID != "char2" ||
		!m2.Enabled || m2.Present || m2.TriggerMode != TriggerModeNormal ||
		m2.Triggers == nil || len(m2.Triggers) != 0 || m2.Toggles == nil ||
		m2.ToggleState == nil || len(m2.ToggleState) != 0 || m2.Overrides == nil ||
		m2.CreatedAt != firstNow || m2.Revision != 1 {
		t.Fatalf("p1 member[1] = %+v", m2)
	}

	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var nextSeq int64
		if err := tx.QueryRow(ctx, `SELECT next_member_seq FROM party_state WHERE id = 1`).Scan(&nextSeq); err != nil {
			t.Fatalf("next_member_seq: %v", err)
		}
		if nextSeq != 3 {
			t.Fatalf("next_member_seq = %d, want 3", nextSeq)
		}
		var pos0, pos1, pos2 int64
		if err := tx.QueryRow(ctx, `SELECT position FROM party_member WHERE member_id = 'user'`).Scan(&pos0); err != nil {
			t.Fatalf("user position: %v", err)
		}
		if err := tx.QueryRow(ctx, `SELECT position FROM party_member WHERE member_id = '1'`).Scan(&pos1); err != nil {
			t.Fatalf("m1 position: %v", err)
		}
		if err := tx.QueryRow(ctx, `SELECT position FROM party_member WHERE member_id = '2'`).Scan(&pos2); err != nil {
			t.Fatalf("m2 position: %v", err)
		}
		if pos0 != 0 || pos1 != 1 || pos2 != 2 {
			t.Fatalf("positions = %d %d %d", pos0, pos1, pos2)
		}
		return nil
	})

	env.advance(2 * time.Second)
	secondNow := env.nowMs()
	p2 := env.put("chat1", PutInput{
		ExpectedRevision: p1.Revision,
		User:             UserInput{Name: "Traveller"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionUser,
		Members: []MemberInput{
			{ID: "1", Name: "Alice", TriggerMode: TriggerModeSticky},
			{Name: "Carol"},
		},
	})
	if p2.Revision != 3 || p2.UpdatedAt != secondNow || p2.User.Name != "Traveller" ||
		p2.User.CharacterID != "" || p2.Order != OrderRoster ||
		p2.ResponseMode != ResponseParallel || p2.UniverseReaction != UniverseReactionUser {
		t.Fatalf("p2 = %+v", p2)
	}
	if len(p2.Members) != 2 {
		t.Fatalf("p2 members = %+v", p2.Members)
	}
	u1 := p2.Members[0]
	if u1.ID != "1" || u1.CharacterID != "" || u1.Enabled || !u1.Present ||
		u1.TriggerMode != TriggerModeSticky ||
		!reflect.DeepEqual(u1.Triggers, []string{"keyword:hi", "always"}) ||
		!reflect.DeepEqual(u1.Toggles, map[string]bool{"alert": false, "mood": true}) ||
		!reflect.DeepEqual(u1.ToggleState, map[string]any{"alert": true, "mood": false}) ||
		u1.ConnectionID != "" ||
		!reflect.DeepEqual(u1.Overrides, map[string]any{
			"response_connection_id":   "conn2",
			"generation_connection_id": "conn1",
		}) ||
		u1.CreatedAt != firstNow || u1.UpdatedAt != secondNow || u1.Revision != 2 {
		t.Fatalf("updated member 1 = %+v", u1)
	}
	newMember := p2.Members[1]
	if newMember.ID != "3" || newMember.Name != "Carol" || !newMember.Enabled ||
		newMember.Present || newMember.TriggerMode != TriggerModeNormal ||
		newMember.CreatedAt != secondNow || newMember.UpdatedAt != secondNow ||
		newMember.Revision != 1 {
		t.Fatalf("new member = %+v", newMember)
	}
	for _, m := range []Member{u1, newMember} {
		if m.Triggers == nil || m.Toggles == nil || m.ToggleState == nil || m.Overrides == nil {
			t.Fatalf("nil collection on member %+v", m)
		}
	}

	// Omitted member 2 is deleted and its id is not given out again.
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var count int
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM party_member WHERE member_id = '2'`).Scan(&count); err != nil {
			t.Fatalf("count retired: %v", err)
		}
		if count != 0 {
			t.Fatalf("retired member 2 still exists")
		}
		return nil
	})
	// An id that was never given out is refused.
	unknown := inputFromParty(p2)
	unknown.Members = append(unknown.Members, MemberInput{ID: "9", Name: "Zombie"})
	if _, err := env.mgr.Put(context.Background(), "chat1", unknown); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown id = %v, want validation", err)
	}
	// A removed member can come back under its own.
	back := inputFromParty(p2)
	back.Members = append(back.Members, MemberInput{ID: "2", Name: "Bob"})
	p2 = env.put("chat1", back)
	if len(p2.Members) != 3 || p2.Members[2].ID != "2" || p2.Members[2].Name != "Bob" {
		t.Fatalf("returned member = %+v", p2.Members)
	}

	p3 := env.put("chat1", PutInput{
		ExpectedRevision: p2.Revision,
		User:             UserInput{Name: "Traveller"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{ID: "1", Name: "Alice", TriggerMode: TriggerModeSticky},
			{Name: "Dave"},
		},
	})
	if len(p3.Members) != 2 || p3.Members[1].ID != "4" || p3.Members[1].Name != "Dave" {
		t.Fatalf("non-recycling allocation failed: %+v", p3.Members)
	}

	p4 := env.put("chat1", PutInput{
		ExpectedRevision: p3.Revision,
		User:             UserInput{Name: "Traveller"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members:          nil,
	})
	if p4.Members == nil || len(p4.Members) != 0 || p4.Revision != p3.Revision+1 {
		t.Fatalf("p4 = %+v", p4)
	}
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var userCount, npcCount, position int64
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM party_member WHERE is_user = 1`).Scan(&userCount); err != nil {
			t.Fatalf("user count: %v", err)
		}
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM party_member WHERE is_user = 0`).Scan(&npcCount); err != nil {
			t.Fatalf("npc count: %v", err)
		}
		if err := tx.QueryRow(ctx, `SELECT position FROM party_member WHERE member_id = 'user'`).Scan(&position); err != nil {
			t.Fatalf("user position: %v", err)
		}
		if userCount != 1 || npcCount != 0 || position != 0 {
			t.Fatalf("roster after clearing = users %d npcs %d pos %d", userCount, npcCount, position)
		}
		return nil
	})
}

func TestPutValidation(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["c1"] = Character{ID: "c1", Name: "Char One"}
	env.conns["conn-ok"] = true
	env.createChat("chat1")
	p := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{Name: "Alice", CharacterID: "c1", Triggers: []string{"always"}},
		},
	})
	ctx := context.Background()

	expectInvalid := func(name string, mutate func(*PutInput)) {
		t.Helper()
		in := inputFromParty(p)
		mutate(&in)
		_, err := env.mgr.Put(ctx, "chat1", in)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
		if got := env.get("chat1"); !reflect.DeepEqual(got, p) {
			t.Fatalf("%s: failed Put mutated party: %+v vs %+v", name, got, p)
		}
	}

	expectInvalid("empty order", func(in *PutInput) { in.Order = "" })
	expectInvalid("bad order", func(in *PutInput) { in.Order = "bogus" })
	expectInvalid("empty response", func(in *PutInput) { in.ResponseMode = "" })
	expectInvalid("bad response", func(in *PutInput) { in.ResponseMode = "bogus" })
	expectInvalid("empty universe", func(in *PutInput) { in.UniverseReaction = "" })
	expectInvalid("bad universe", func(in *PutInput) { in.UniverseReaction = "bogus" })
	expectInvalid("bad trigger mode", func(in *PutInput) { in.Members[0].TriggerMode = "bogus" })
	expectInvalid("blank trigger", func(in *PutInput) { in.Members[0].Triggers = []string{"always", "  "} })
	expectInvalid("duplicate trigger", func(in *PutInput) {
		in.Members[0].Triggers = []string{"keyword:a", " keyword:a "}
	})
	expectInvalid("too many triggers", func(in *PutInput) {
		list := make([]string, 65)
		for i := range list {
			list[i] = "t" + strings.Repeat("x", i+1)
		}
		in.Members[0].Triggers = list
	})
	expectInvalid("state unknown toggle", func(in *PutInput) {
		in.Members[0].Toggles = map[string]bool{"alert": true}
		in.Members[0].ToggleState = map[string]any{"ghost": true}
	})
	expectInvalid("state wrong value", func(in *PutInput) {
		in.Members[0].Toggles = map[string]bool{"alert": true}
		in.Members[0].ToggleState = map[string]any{"alert": "true"}
	})
	expectInvalid("blank toggle key", func(in *PutInput) {
		in.Members[0].Toggles = map[string]bool{" ": true}
	})
	expectInvalid("duplicate trimmed toggle key", func(in *PutInput) {
		in.Members[0].Toggles = map[string]bool{"a": true, " a ": false}
	})
	expectInvalid("override unknown key", func(in *PutInput) {
		in.Members[0].Overrides = map[string]any{"other": "x"}
	})
	expectInvalid("override non-string", func(in *PutInput) {
		in.Members[0].Overrides = map[string]any{"response_connection_id": 3}
	})
	expectInvalid("unknown member id", func(in *PutInput) {
		in.Members = append(in.Members, MemberInput{ID: "99", Name: "X"})
	})
	expectInvalid("reserved user id", func(in *PutInput) {
		in.Members = append(in.Members, MemberInput{ID: UserMemberID, Name: "X"})
	})
	expectInvalid("duplicate member id", func(in *PutInput) {
		in.Members = append(in.Members, MemberInput{ID: "1", Name: "Dup"})
	})
	expectInvalid("user missing character", func(in *PutInput) { in.User.CharacterID = "missing" })
	expectInvalid("member missing character", func(in *PutInput) { in.Members[0].CharacterID = "missing" })
	expectInvalid("member missing connection", func(in *PutInput) { in.Members[0].ConnectionID = "missing" })
	expectInvalid("override missing connection", func(in *PutInput) {
		in.Members[0].Overrides = map[string]any{"response_connection_id": "missing"}
	})
	expectInvalid("generation override missing connection", func(in *PutInput) {
		in.Members[0].Overrides = map[string]any{"generation_connection_id": "missing"}
	})
	expectInvalid("retired order", func(in *PutInput) { in.Order = "rotate" })
	expectInvalid("unknown fallback", func(in *PutInput) { in.Fallback = "dice" })

	// Valid cases: empty trigger mode defaults to normal; empty strings clear.
	in := inputFromParty(p)
	in.Members[0].TriggerMode = ""
	in.Members[0].ConnectionID = "conn-ok"
	in.Members[0].Overrides = map[string]any{"response_connection_id": "conn-ok"}
	p2 := env.put("chat1", in)
	if p2.Members[0].TriggerMode != TriggerModeNormal ||
		p2.Members[0].ConnectionID != "conn-ok" ||
		p2.Members[0].Overrides["response_connection_id"] != "conn-ok" {
		t.Fatalf("valid update = %+v", p2.Members[0])
	}
}

func TestPutConflictReturnsCurrentParty(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	ctx := context.Background()
	in := PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{Name: "Alice", Triggers: []string{"always"}},
		},
	}
	p2 := env.put("chat1", in)

	stale := inputFromParty(p2)
	stale.ExpectedRevision = 1
	stale.Order = OrderRandom
	stale.Members = append(stale.Members, MemberInput{Name: "ShouldNotExist"})
	_, err := env.mgr.Put(ctx, "chat1", stale)
	ae := mustAppError(t, err, apperr.CodeConflict)
	cur, ok := ae.Details["current"].(Party)
	if !ok {
		t.Fatalf("conflict current detail type = %T", ae.Details["current"])
	}
	if !reflect.DeepEqual(cur, p2) {
		t.Fatalf("conflict current = %+v, want %+v", cur, p2)
	}
	mustJSONContainsAll(t, cur, "user", "members", "fallback", "order", "response_mode",
		"universe_reaction", "created_at", "updated_at", "revision")
	mustJSONContainsAll(t, cur.User, "name", "character_id")
	mustJSONContainsAll(t, cur.Members[0], "id", "name", "character_id", "enabled",
		"present", "trigger_mode", "triggers", "toggles", "toggle_state",
		"connection_id", "overrides", "created_at", "updated_at", "revision")
	if got := env.get("chat1"); !reflect.DeepEqual(got, p2) {
		t.Fatalf("conflict mutated party: %+v", got)
	}
}
