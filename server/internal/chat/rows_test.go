package chat

import (
	"context"
	"slices"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
)

func posPtr(v int64) *int64 { return &v }

func rowIDs(rows []Row) []string {
	out := make([]string, len(rows))
	for i, r := range rows {
		out[i] = r.ID
	}
	return out
}

func findRow(t *testing.T, rows []Row, id string) Row {
	t.Helper()
	for _, r := range rows {
		if r.ID == id {
			return r
		}
	}
	t.Fatalf("row %q not found in %v", id, rowIDs(rows))
	return Row{}
}

func TestRowDerivationBoundariesTurnsAndPages(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Turnful"})

	greeting := env.appendRow(chat.ID, RowInput{
		Role: "assistant", Author: "Mira", Text: "greeting", Origin: "greeting", Meta: RowMeta{Phase: "greeting"},
	})
	u1 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "user one"})
	a1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "answer one", Meta: RowMeta{Phase: "reply"}})
	p1 := env.appendRow(chat.ID, RowInput{Role: "assistant", MemberID: "1", Text: "party one", Origin: "party", Meta: RowMeta{Phase: "party"}})
	u2 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "user two"})
	a2 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "answer two", Meta: RowMeta{Phase: "reply"}})
	if greeting.Position != 0 || u1.Position != 1000 || a1.Position != 2000 || p1.Position != 3000 || u2.Position != 4000 || a2.Position != 5000 {
		t.Fatalf("allocated positions = %d %d %d %d %d %d", greeting.Position, u1.Position, a1.Position, p1.Position, u2.Position, a2.Position)
	}

	rows := env.rows(chat.ID)
	if len(rows) != 6 {
		t.Fatalf("rows = %d", len(rows))
	}
	want := []struct {
		id      string
		parent  string
		ordinal int
	}{
		{greeting.ID, "", 0},
		{u1.ID, "", 1},
		{a1.ID, u1.ID, 1},
		{p1.ID, u1.ID, 1},
		{u2.ID, "", 2},
		{a2.ID, u2.ID, 2},
	}
	for i, w := range want {
		r := rows[i]
		if r.ID != w.id || r.Parent != w.parent || r.TurnOrdinal != w.ordinal {
			t.Errorf("row %d = {id:%s parent:%q ordinal:%d}, want {id:%s parent:%q ordinal:%d}",
				i, r.ID, r.Parent, r.TurnOrdinal, w.id, w.parent, w.ordinal)
		}
	}

	// State limit returns newest page with derived context from earlier turns.
	st := env.state(chat.ID, 2)
	if len(st.Rows) != 2 || !st.HasMoreRows {
		t.Fatalf("state limit 2 rows=%d hasMore=%v", len(st.Rows), st.HasMoreRows)
	}
	if st.Rows[0].ID != u2.ID || st.Rows[1].ID != a2.ID {
		t.Fatalf("state limit rows = %v", rowIDs(st.Rows))
	}
	if st.Rows[0].Parent != "" || st.Rows[0].TurnOrdinal != 2 || st.Rows[1].Parent != u2.ID || st.Rows[1].TurnOrdinal != 2 {
		t.Fatalf("state page derivation = %+v", st.Rows)
	}
	stAll := env.state(chat.ID, 200)
	if stAll.HasMoreRows {
		t.Fatal("HasMoreRows true with limit above row count")
	}

	page, err := env.mgr.RowsPage(ctx, chat.ID, nil, 2)
	if err != nil {
		t.Fatalf("RowsPage newest: %v", err)
	}
	if !page.HasMore || len(page.Rows) != 2 || page.Rows[0].ID != u2.ID || page.Rows[0].TurnOrdinal != 2 {
		t.Fatalf("RowsPage newest = %+v", page)
	}
	cursor := int64(4000)
	page, err = env.mgr.RowsPage(ctx, chat.ID, &cursor, 2)
	if err != nil {
		t.Fatalf("RowsPage before 4000: %v", err)
	}
	if !page.HasMore || len(page.Rows) != 2 || page.Rows[0].ID != a1.ID || page.Rows[1].ID != p1.ID {
		t.Fatalf("RowsPage before 4000 = %v hasMore=%v", rowIDs(page.Rows), page.HasMore)
	}
	if page.Rows[0].Parent != u1.ID || page.Rows[0].TurnOrdinal != 1 || page.Rows[1].Parent != u1.ID {
		t.Fatalf("page context derivation = %+v", page.Rows)
	}
	cursor = 2000
	page, err = env.mgr.RowsPage(ctx, chat.ID, &cursor, 2)
	if err != nil {
		t.Fatalf("RowsPage before 2000: %v", err)
	}
	if page.HasMore || len(page.Rows) != 2 || page.Rows[0].ID != greeting.ID || page.Rows[1].ID != u1.ID {
		t.Fatalf("RowsPage before 2000 = %v hasMore=%v", rowIDs(page.Rows), page.HasMore)
	}
	if page.Rows[0].Parent != "" || page.Rows[0].TurnOrdinal != 0 || page.Rows[1].Parent != "" || page.Rows[1].TurnOrdinal != 1 {
		t.Fatalf("final page derivation = %+v", page.Rows)
	}
	cursor = 0
	page, _ = env.mgr.RowsPage(ctx, chat.ID, &cursor, 10)
	if len(page.Rows) != 0 || page.HasMore {
		t.Fatalf("RowsPage before 0 = %+v", page)
	}
	bad := int64(-1)
	if _, err := env.mgr.RowsPage(ctx, chat.ID, &bad, 10); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative cursor err = %v", err)
	}

	// Rows before any boundary get ordinal 0 and empty parent; the first
	// boundary itself also has index 0.
	other := env.createChat(CreateInput{Name: "Leading"})
	lead := env.appendRow(other.ID, RowInput{Role: "assistant", Text: "prologue"})
	lead2 := env.appendRow(other.ID, RowInput{Role: "assistant", Text: "prologue two"})
	firstBoundary := env.appendRow(other.ID, RowInput{Role: "user", Text: "start"})
	after := env.appendRow(other.ID, RowInput{Role: "assistant", Text: "reply"})
	otherRows := env.rows(other.ID)
	if len(otherRows) != 4 {
		t.Fatalf("leading rows = %d", len(otherRows))
	}
	for i, r := range otherRows[:3] {
		if r.Parent != "" || r.TurnOrdinal != 0 {
			t.Errorf("leading row %d (%s) parent=%q ordinal=%d, want empty/0", i, r.ID, r.Parent, r.TurnOrdinal)
		}
	}
	if otherRows[0].ID != lead.ID || otherRows[1].ID != lead2.ID || otherRows[2].ID != firstBoundary.ID {
		t.Fatalf("leading order = %v", rowIDs(otherRows))
	}
	if otherRows[3].ID != after.ID || otherRows[3].Parent != firstBoundary.ID || otherRows[3].TurnOrdinal != 0 {
		t.Fatalf("after-boundary row = %+v", otherRows[3])
	}
}

func TestCurrentTailDerivation(t *testing.T) {
	rows := []Row{
		{ID: "g", Role: "assistant", Origin: "greeting"},
		{ID: "u1", Role: "user"},
		{ID: "a1", Role: "assistant"},
		{ID: "p1", Role: "assistant", Origin: "party"},
		{ID: "u2", Role: "user"},
		{ID: "a2", Role: "assistant"},
		{ID: "p2", Role: "assistant", Origin: "party"},
	}
	tail := CurrentTail(rows)
	if len(tail) != 2 || tail[0].ID != "a2" || tail[1].ID != "p2" {
		t.Fatalf("tail = %+v, want a2,p2", tail)
	}
	for _, r := range tail {
		if r.Role == "user" {
			t.Fatal("current tail contains user boundary")
		}
	}
	// Tail immediately after a boundary is empty.
	empty := CurrentTail(rows[:2])
	if len(empty) != 0 {
		t.Fatalf("tail after boundary = %+v, want empty", empty)
	}
	// No boundary anywhere: all rows are the tail.
	all := CurrentTail([]Row{{ID: "a", Role: "assistant"}, {ID: "b", Role: "assistant"}})
	if len(all) != 2 {
		t.Fatalf("no-boundary tail = %+v", all)
	}
	if !IsBoundary(rows[0]) || !IsBoundary(rows[1]) || IsBoundary(rows[2]) || !IsBoundary(rows[4]) {
		t.Fatal("IsBoundary classification wrong")
	}
	DeriveRows(rows)
	if rows[0].TurnOrdinal != 0 || rows[1].TurnOrdinal != 1 || rows[2].Parent != "u1" ||
		rows[4].TurnOrdinal != 2 || rows[5].Parent != "u2" || rows[5].TurnOrdinal != 2 {
		t.Fatalf("DeriveRows = %+v", rows)
	}
}

func TestRowEditCASCompressionLeaseAndFTS(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Edit"})
	u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "hello original"})
	a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "answer old", Meta: RowMeta{Phase: "reply"}})
	env.seedRowCompression(chat.ID, a.ID, "old summary", "old compressed", "old model", env.nowMs()+100000)

	// Wrong revision conflict returns derived current row.
	if _, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 99, "nope"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("EditRow stale err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(Row)
		if !ok || cur.ID != a.ID || cur.Revision != 1 || cur.Parent != u.ID || cur.TurnOrdinal != 0 || cur.Text != "answer old" {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
	}
	if _, err := env.mgr.EditRow(ctx, chat.ID, "missing", 1, "x"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("EditRow missing err = %v", err)
	}

	env.clock.Advance(time.Millisecond)
	ch, unsub := env.subscribeChanges()
	defer unsub()
	updated, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 1, "answer new text")
	if err != nil {
		t.Fatalf("EditRow: %v", err)
	}
	if updated.Text != "answer new text" || updated.Revision != 2 || updated.UpdatedAt != env.nowMs() ||
		updated.Parent != u.ID || updated.TurnOrdinal != 0 ||
		updated.Summary != "" || updated.CompressedText != "" || updated.CompressedAt != 0 || updated.CompressedModel != "" {
		t.Fatalf("edited row = %+v", updated)
	}
	stored := env.chatRowInDB(chat.ID, a.ID)
	if stored.Summary != "" || stored.CompressedText != "" || stored.CompressedAt != 0 || stored.CompressedModel != "" {
		t.Fatalf("stored compressed columns not cleared: %+v", stored)
	}
	if env.leaseExists(chat.ID, a.ID) {
		t.Fatal("lease not revoked on edit")
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "old", 0); len(hits) != 0 {
		t.Fatalf("old text still indexed: %+v", hits)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "new", 0); len(hits) != 1 || hits[0].Row.ID != a.ID {
		t.Fatalf("new text not indexed: %+v", hits)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeEdited || changes[0].OldestTouched != a.ID || changes[0].RefID != a.ID {
		t.Fatalf("edit changes = %+v", changes)
	}
}

func TestRowMoveSemanticsAndValidation(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Move"})
	u1 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u1", Position: posPtr(0)})
	a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "alpha", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	p := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "party move me", Origin: "party", Meta: RowMeta{Phase: "party"}, Position: posPtr(2000)})
	u2 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2", Position: posPtr(5000)})
	a2 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "omega", Position: posPtr(6000), Meta: RowMeta{Phase: "reply"}})

	// Move P after U2 (before empty) -> U2.Position - PositionGap = 4000.
	env.clock.Advance(time.Millisecond)
	ch, unsub := env.subscribeChanges()
	defer unsub()
	moved, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, "", u2.ID)
	if err != nil {
		t.Fatalf("MoveRow after: %v", err)
	}
	if moved.Position != 4000 || moved.Revision != 2 || moved.UpdatedAt != env.nowMs() || moved.Parent != u1.ID || moved.TurnOrdinal != 0 {
		t.Fatalf("moved = %+v", moved)
	}
	if moved.Text != "party move me" {
		t.Fatalf("move changed text: %q", moved.Text)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "party", 0); len(hits) != 1 || hits[0].Row.ID != p.ID {
		t.Fatalf("move broke FTS: %+v", hits)
	}
	// Other rows untouched.
	if env.chatRowInDB(chat.ID, a.ID).Revision != 1 || env.chatRowInDB(chat.ID, a2.ID).Revision != 1 {
		t.Fatal("move bumped another row revision")
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeReordered || changes[0].OldestTouched != p.ID {
		t.Fatalf("move changes = %+v", changes)
	}

	// Both neighbors: move P between U1 (0) and A (1000) -> 500.
	moved, err = env.mgr.MoveRow(ctx, chat.ID, p.ID, u1.ID, a.ID)
	if err != nil {
		t.Fatalf("MoveRow between: %v", err)
	}
	if moved.Position != 500 || moved.Revision != 3 {
		t.Fatalf("moved between = %+v", moved)
	}

	// Collision with existing row: P after A? newPos = 1000-1000=0 occupied by U1.
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, "", a.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("collision move err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(0) || ae.Details["existing_row"] != u1.ID {
			t.Fatalf("collision move details = %#v", ae.Details)
		}
	}
	// No gap between neighbors: create rows at 3000 and 3001.
	x := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "x", Position: posPtr(3000)})
	y := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "y", Position: posPtr(3001)})
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, x.ID, y.ID); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("no-gap move err = %v", err)
	}
	// Both neighbors but wrong ordering.
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, u2.ID, a.ID); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("wrong-order neighbors err = %v", err)
	}
	// Args validation.
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, "", ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty neighbors err = %v", err)
	}
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, a.ID, a.ID); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("same neighbors err = %v", err)
	}
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, p.ID, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("self neighbor err = %v", err)
	}
	if _, err := env.mgr.MoveRow(ctx, chat.ID, "missing", u1.ID, ""); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing moved err = %v", err)
	}
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, "", "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing neighbor err = %v", err)
	}
}

func TestRowDeleteAndTurnDerivation(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Delete"})
	u1 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u1", Position: posPtr(0)})
	a1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a1 delete me", Position: posPtr(1000)})
	p1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "p1", Origin: "party", Meta: RowMeta{Phase: "party"}, Position: posPtr(2000)})
	u2 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2 boundary", Position: posPtr(3000)})
	a2 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a2 delete me", Position: posPtr(4000)})
	p2 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "p2 delete me", Origin: "party", Meta: RowMeta{Phase: "party"}, Position: posPtr(5000)})
	u3 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u3", Position: posPtr(6000)})
	a3 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a3", Position: posPtr(7000)})
	env.seedRowCompression(chat.ID, a1.ID, "", "", "", env.nowMs()+100000)
	env.seedRowCompression(chat.ID, a2.ID, "", "", "", env.nowMs()+100000)
	env.seedRowCompression(chat.ID, p1.ID, "", "", "", env.nowMs()+100000)

	if err := env.mgr.DeleteRow(ctx, chat.ID, a1.ID, 99); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("DeleteRow stale err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(Row)
		if !ok || cur.ID != a1.ID || cur.Parent != u1.ID || cur.TurnOrdinal != 0 {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
	}
	if err := env.mgr.DeleteRow(ctx, chat.ID, "missing", 1); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("DeleteRow missing err = %v", err)
	}

	ch, unsub := env.subscribeChanges()
	defer unsub()
	if err := env.mgr.DeleteRow(ctx, chat.ID, a1.ID, 1); err != nil {
		t.Fatalf("DeleteRow non-boundary: %v", err)
	}
	if env.leaseExists(chat.ID, a1.ID) {
		t.Fatal("lease survived row delete")
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "delete", 0); len(hits) != 2 {
		t.Fatalf("FTS after deleting a1 hits = %+v, want a2/p2 still matched", hits)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].OldestTouched != a1.ID {
		t.Fatalf("delete changes = %+v", changes)
	}
	rows := env.rows(chat.ID)
	if len(rows) != 7 {
		t.Fatalf("rows after deleting a1 = %d", len(rows))
	}
	gotP1 := findRow(t, rows, p1.ID)
	if gotP1.Parent != u1.ID || gotP1.TurnOrdinal != 0 {
		t.Fatalf("p1 after delete = %+v", gotP1)
	}

	// Deleting boundary U2 deletes its whole turn (U2,A2,P2) and keeps U3/A3.
	if err := env.mgr.DeleteRow(ctx, chat.ID, u2.ID, 1); err != nil {
		t.Fatalf("DeleteRow boundary: %v", err)
	}
	rows = env.rows(chat.ID)
	if len(rows) != 4 || rows[0].ID != u1.ID || rows[1].ID != p1.ID || rows[2].ID != u3.ID || rows[3].ID != a3.ID {
		t.Fatalf("rows after boundary delete = %v", rowIDs(rows))
	}
	gotU3 := findRow(t, rows, u3.ID)
	gotA3 := findRow(t, rows, a3.ID)
	if gotU3.TurnOrdinal != 1 || gotU3.Parent != "" || gotA3.Parent != u3.ID || gotA3.TurnOrdinal != 1 {
		t.Fatalf("derivation after turn delete = u3:%+v a3:%+v", gotU3, gotA3)
	}
	if env.leaseExists(chat.ID, a2.ID) || env.leaseExists(chat.ID, p2.ID) {
		t.Fatal("leases survived turn delete")
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "delete", 0); len(hits) != 0 {
		t.Fatalf("FTS rows after turn delete = %+v", hits)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].OldestTouched != u2.ID {
		t.Fatalf("turn delete changes = %+v", changes)
	}
}

func setupRangeChat(t *testing.T, env *chatEnv) (string, map[string]string) {
	t.Helper()
	chat := env.createChat(CreateInput{Name: "Range"})
	ids := map[string]string{}
	add := func(key, role, origin, phase string, pos int64) {
		ids[key] = env.appendRow(chat.ID, RowInput{
			Role: role, Text: key + " text", Origin: origin, Meta: RowMeta{Phase: phase}, Position: posPtr(pos),
		}).ID
	}
	add("u1", "user", "", "", 0)
	add("a1", "assistant", "", "reply", 1000)
	add("p1", "assistant", "party", "party", 2000)
	add("u2", "user", "", "", 3000)
	add("a2", "assistant", "", "reply", 4000)
	add("p2", "assistant", "party", "party", 5000)
	add("u3", "user", "", "", 6000)
	add("a3", "assistant", "", "reply", 7000)
	return chat.ID, ids
}

func TestDeleteRangeBoundsAndTurnRules(t *testing.T) {
	ctx := context.Background()
	t.Run("non-boundary inclusive same turn", func(t *testing.T) {
		env := newChatEnv(t)
		chatID, ids := setupRangeChat(t, env)
		if err := env.mgr.DeleteRange(ctx, chatID, ids["a2"], ids["p2"]); err != nil {
			t.Fatalf("DeleteRange: %v", err)
		}
		rows := env.rows(chatID)
		if len(rows) != 6 {
			t.Fatalf("rows = %v", rowIDs(rows))
		}
		for _, gone := range []string{ids["a2"], ids["p2"]} {
			for _, r := range rows {
				if r.ID == gone {
					t.Fatalf("row %s survived range delete", gone)
				}
			}
		}
		if len(env.rows(chatID)) != 6 {
			t.Fatalf("rows = %v", rowIDs(rows))
		}
	})
	t.Run("single row", func(t *testing.T) {
		env := newChatEnv(t)
		chatID, ids := setupRangeChat(t, env)
		ch, unsub := env.subscribeChanges()
		defer unsub()
		if err := env.mgr.DeleteRange(ctx, chatID, ids["a1"], ids["a1"]); err != nil {
			t.Fatalf("DeleteRange single: %v", err)
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].OldestTouched != ids["a1"] {
			t.Fatalf("changes = %+v", changes)
		}
		if len(env.rows(chatID)) != 7 {
			t.Fatal("single row range count wrong")
		}
	})
	t.Run("boundary start deletes whole turn", func(t *testing.T) {
		env := newChatEnv(t)
		chatID, ids := setupRangeChat(t, env)
		ch, unsub := env.subscribeChanges()
		defer unsub()
		// end is mid-turn a2, but deleting boundary u2 deletes through p2.
		if err := env.mgr.DeleteRange(ctx, chatID, ids["u2"], ids["a2"]); err != nil {
			t.Fatalf("DeleteRange boundary: %v", err)
		}
		rows := env.rows(chatID)
		if len(rows) != 5 {
			t.Fatalf("rows after boundary range = %v", rowIDs(rows))
		}
		remaining := map[string]bool{}
		for _, r := range rows {
			remaining[r.ID] = true
		}
		for _, gone := range []string{ids["u2"], ids["a2"], ids["p2"]} {
			if remaining[gone] {
				t.Fatalf("row %s survived boundary turn delete", gone)
			}
		}
		for _, keep := range []string{ids["u1"], ids["a1"], ids["p1"], ids["u3"], ids["a3"]} {
			if !remaining[keep] {
				t.Fatalf("row %s was over-deleted", keep)
			}
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].OldestTouched != ids["u2"] {
			t.Fatalf("changes = %+v", changes)
		}
	})
	t.Run("invalid ranges", func(t *testing.T) {
		env := newChatEnv(t)
		chatID, ids := setupRangeChat(t, env)
		cases := []struct {
			name       string
			start, end string
			code       apperr.Code
		}{
			{"start follows end", ids["p1"], ids["a1"], apperr.CodeValidation},
			{"cross turn", ids["a1"], ids["a2"], apperr.CodeValidation},
			{"ends on boundary", ids["a1"], ids["u2"], apperr.CodeValidation},
			{"missing start", "missing", ids["a1"], apperr.CodeNotFound},
			{"missing end", ids["a1"], "missing", apperr.CodeNotFound},
			{"blank", "", ids["a1"], apperr.CodeValidation},
		}
		for _, tc := range cases {
			if err := env.mgr.DeleteRange(ctx, chatID, tc.start, tc.end); !apperr.Is(err, tc.code) {
				t.Errorf("%s: err = %v, want %s", tc.name, err, tc.code)
			}
		}
		if len(env.rows(chatID)) != 8 {
			t.Fatal("invalid range mutated rows")
		}
	})
	t.Run("ending at the last message spans turns", func(t *testing.T) {
		env := newChatEnv(t)
		chatID, ids := setupRangeChat(t, env)
		ch, unsub := env.subscribeChanges()
		defer unsub()
		// Everything after a1, which leaves the middle of its turn.
		if err := env.mgr.DeleteRange(ctx, chatID, ids["p1"], ids["a3"]); err != nil {
			t.Fatal(err)
		}
		if got, want := rowIDs(env.rows(chatID)), []string{ids["u1"], ids["a1"]}; !slices.Equal(got, want) {
			t.Fatalf("rows = %v, want %v", got, want)
		}
		if hits, _ := env.mgr.SearchChat(ctx, chatID, "u3", 0); len(hits) != 0 {
			t.Fatalf("search still finds a deleted message: %+v", hits)
		}
		changes := drainChanges(ch)
		if len(changes) != 1 || changes[0].OldestTouched != ids["p1"] || changes[0].Tail == nil ||
			changes[0].Tail.LastKept != ids["a1"] || len(changes[0].Tail.Removed) != 6 {
			t.Fatalf("changes = %+v", changes)
		}
	})
	t.Run("refused when the chat has grown", func(t *testing.T) {
		env := newChatEnv(t)
		chatID, ids := setupRangeChat(t, env)
		env.appendRow(chatID, RowInput{Role: "user", Text: "newer"})
		if err := env.mgr.DeleteRange(ctx, chatID, ids["p1"], ids["a3"]); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("err = %v", err)
		}
		if len(env.rows(chatID)) != 9 {
			t.Fatal("refused delete removed rows")
		}
	})
	t.Run("greeting boundary turn delete", func(t *testing.T) {
		env := newChatEnv(t)
		env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hello"}})
		chat := env.createChat(CreateInput{Name: "Greet", UniverseID: "u1", Scenario: "night"})
		greeting := env.rows(chat.ID)[0]
		env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "greeting turn response"})
		u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "next turn"})
		if err := env.mgr.DeleteRange(ctx, chat.ID, greeting.ID, greeting.ID); err != nil {
			t.Fatalf("DeleteRange greeting turn: %v", err)
		}
		rows := env.rows(chat.ID)
		if len(rows) != 1 || rows[0].ID != u.ID || rows[0].TurnOrdinal != 0 {
			t.Fatalf("rows after greeting turn delete = %+v", rows)
		}
	})
}
