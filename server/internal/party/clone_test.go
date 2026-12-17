package party

import (
	"context"
	"reflect"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func (e *partyEnv) cloneChat(srcID, dstID string) error {
	e.t.Helper()
	ctx := context.Background()
	srcSess, err := e.store.Acquire(ctx, srcID)
	if err != nil {
		e.t.Fatalf("acquire src: %v", err)
	}
	defer srcSess.Release()
	dstSess, err := e.store.Acquire(ctx, dstID)
	if err != nil {
		e.t.Fatalf("acquire dst: %v", err)
	}
	defer dstSess.Release()
	return srcSess.DB.Read(ctx, func(srcTx storage.Tx) error {
		return dstSess.DB.Write(ctx, func(dstTx storage.Tx) error {
			return e.mgr.Clone(ctx, srcTx, dstTx)
		})
	})
}

func TestCloneCopiesStateAndBranchesIndependently(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["c1"] = Character{ID: "c1", Name: "Alice"}
	env.conns["conn1"] = true
	env.createChat("src")
	env.advance(time.Second)
	p1 := env.put("src", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRandom,
		ResponseMode:     ResponseGrouped,
		UniverseReaction: UniverseReactionUser,
		Members: []MemberInput{
			{
				Name:          "Alice",
				CharacterID:   "c1",
				Present:       boolPtr(true),
				TriggerMode:   TriggerModeSticky,
				Triggers:      []string{"keyword:hi"},
				Toggles:       map[string]bool{"alert": true},
				ToggleState:   map[string]any{"alert": true},
				LastSpokeTurn: intPtr(3),
				ConnectionID:  "conn1",
				Overrides:     map[string]any{"response_connection_id": "conn1"},
			},
			{Name: "Bob"},
			{Name: "Carol"},
		},
	})
	env.advance(time.Second)
	// Remove Bob (id 2), leaving next_member_seq at 4 with a retired id.
	p2 := env.put("src", PutInput{
		ExpectedRevision: p1.Revision,
		User:             UserInput{Name: "User"},
		Order:            OrderRandom,
		ResponseMode:     ResponseGrouped,
		UniverseReaction: UniverseReactionUser,
		Members: []MemberInput{
			{ID: "1", Name: "Alice", CharacterID: "c1", TriggerMode: TriggerModeSticky},
			{ID: "3", Name: "Carol"},
		},
	})
	srcBefore := env.get("src")

	env.createEmptyChatData("dst")
	if err := env.cloneChat("src", "dst"); err != nil {
		t.Fatalf("Clone: %v", err)
	}
	got := env.get("dst")
	if !reflect.DeepEqual(got, p2) {
		t.Fatalf("cloned party = %+v, want %+v", got, p2)
	}
	if !reflect.DeepEqual(env.get("src"), srcBefore) {
		t.Fatalf("clone mutated source party")
	}

	// Raw rows: ids, positions, revisions, timestamps, and next_member_seq are preserved.
	type rawRow struct {
		id                string
		position, isUser  int64
		enabled, present  int64
		lastSpoke         int64
		createdAt, updAt  int64
		revision          int64
		triggers, toggles string
		toggleState, ovr  string
	}
	readRows := func(chatID string) (int64, []rawRow) {
		t.Helper()
		var nextSeq int64
		var rows []rawRow
		env.withRead(chatID, func(ctx context.Context, tx storage.Tx) error {
			if err := tx.QueryRow(ctx, `SELECT next_member_seq FROM party_state WHERE id = 1`).Scan(&nextSeq); err != nil {
				t.Fatalf("next_member_seq: %v", err)
			}
			qrows, err := tx.Query(ctx,
				`SELECT member_id, position, is_user, enabled, present, last_spoke_turn,
				        created_at, updated_at, revision, triggers_json, toggles_json,
				        toggle_state_json, overrides_json
				 FROM party_member ORDER BY position ASC, member_id ASC`)
			if err != nil {
				t.Fatalf("query members: %v", err)
			}
			defer qrows.Close()
			for qrows.Next() {
				var r rawRow
				if err := qrows.Scan(&r.id, &r.position, &r.isUser, &r.enabled,
					&r.present, &r.lastSpoke, &r.createdAt, &r.updAt, &r.revision,
					&r.triggers, &r.toggles, &r.toggleState, &r.ovr); err != nil {
					t.Fatalf("scan member: %v", err)
				}
				rows = append(rows, r)
			}
			return qrows.Err()
		})
		return nextSeq, rows
	}
	srcSeq, srcRows := readRows("src")
	dstSeq, dstRows := readRows("dst")
	if srcSeq != 4 || dstSeq != srcSeq {
		t.Fatalf("next_member_seq src=%d dst=%d, want 4", srcSeq, dstSeq)
	}
	if !reflect.DeepEqual(srcRows, dstRows) {
		t.Fatalf("cloned raw rows differ:\nsrc=%+v\ndst=%+v", srcRows, dstRows)
	}

	// Branch mutates independently and preserves non-recycling allocation.
	pBranch := env.put("dst", PutInput{
		ExpectedRevision: got.Revision,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{ID: "1", Name: "Alice", CharacterID: "c1", TriggerMode: TriggerModeSticky},
			{Name: "Branch New"},
		},
	})
	if len(pBranch.Members) != 2 || pBranch.Members[1].ID != "4" {
		t.Fatalf("branch allocation = %+v", pBranch.Members)
	}
	if !reflect.DeepEqual(env.get("src"), srcBefore) {
		t.Fatalf("branch Put mutated source")
	}
	if env.get("src").Revision != srcBefore.Revision {
		t.Fatalf("source revision changed")
	}
}

func TestCloneMissingSourceStateInitializesDefaults(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["pc"] = Character{ID: "pc", Name: "Persona"}
	env.personaID = "pc"
	env.createEmptyChatData("oldsrc")
	env.createEmptyChatData("dst")
	if err := env.cloneChat("oldsrc", "dst"); err != nil {
		t.Fatalf("Clone missing source state: %v", err)
	}
	if _, err := env.mgr.Get(context.Background(), "oldsrc"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("source Get = %v, want not found", err)
	}
	got := env.get("dst")
	if got.User != (User{Name: "Persona", CharacterID: "pc"}) {
		t.Fatalf("dst user = %+v", got.User)
	}
	if got.Members == nil || len(got.Members) != 0 || got.Revision != 1 ||
		got.Order != OrderRoster || got.ResponseMode != ResponseIndividual ||
		got.UniverseReaction != UniverseReactionOff {
		t.Fatalf("dst defaults = %+v", got)
	}
	env.withRead("dst", func(ctx context.Context, tx storage.Tx) error {
		var nextSeq int64
		if err := tx.QueryRow(ctx, `SELECT next_member_seq FROM party_state WHERE id = 1`).Scan(&nextSeq); err != nil {
			t.Fatalf("next_member_seq: %v", err)
		}
		if nextSeq != 1 {
			t.Fatalf("next_member_seq = %d, want 1", nextSeq)
		}
		return nil
	})
}
