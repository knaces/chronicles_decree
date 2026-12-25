package space

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/scroll"
)

// Each step changes notes the way the Lore panel does, then builds the prompt as
// the next turn would: notes stay after the last message, each is sent once, and
// no old version of an edited one is left. Order among notes is not asserted.
func TestNotesInPrompt(t *testing.T) {
	sortNotes := func(marks []string) string {
		first := slices.IndexFunc(marks, func(m string) bool { return strings.HasPrefix(m, "NOTE-") })
		if first >= 0 {
			slices.Sort(marks[first:])
		}
		return strings.Join(marks, " ")
	}
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "notes-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Notes", ConnectionID: conn.ID})
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range []chat.RowInput{{Role: "user", Text: "ROW-ONE"}, {Role: "assistant", Text: "ROW-TWO"}, {Role: "user", Text: "ROW-THREE"}} {
		if _, err := sp.Chat.AppendRow(ctx, created.ID, row); err != nil {
			t.Fatal(err)
		}
	}
	book, err := sp.Chat.CreateLorebook(ctx, created.ID, "Places")
	if err != nil {
		t.Fatal(err)
	}
	entry, err := sp.Chat.CreateLorebookEntry(ctx, created.ID, book.ID, chat.LorebookEntryInput{
		Key: "gate", Spec: json.RawMessage(`{"description":"GATE-LORE"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	win := scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}
	marks := []string{"ROW-ONE", "ROW-TWO", "ROW-THREE", "GATE-LORE", "NOTE-A1", "NOTE-A2", "NOTE-B1"}
	pull := func(step, want string) {
		time.Sleep(60 * time.Millisecond)
		p, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: snap})
		if err != nil {
			t.Fatalf("%s: %v", step, err)
		}
		var out []string
		for _, b := range p.Blocks {
			for _, line := range strings.Split(b.Text, "\n") {
				for _, m := range marks {
					if strings.Contains(line, m) {
						out = append(out, m)
					}
				}
			}
		}
		if got := sortNotes(out); got != sortNotes(strings.Fields(want)) {
			t.Errorf("%s: prompt has %q, want %q", step, got, want)
		}
	}
	must := func(note chat.StarredNote, err error) chat.StarredNote {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return note
	}
	str := func(s string) *string { return &s }
	flag := func(b bool) *bool { return &b }
	pull("start", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE")
	a := must(sp.Chat.CreateStarred(ctx, created.ID, chat.StarredCreateInput{Title: "Alpha", Text: "NOTE-A1"}))
	pull("add note A", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A1")
	b := must(sp.Chat.CreateStarred(ctx, created.ID, chat.StarredCreateInput{Title: "Beta", Text: "NOTE-B1"}))
	pull("add note B", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A1 NOTE-B1")
	g := must(sp.Chat.CreateStarred(ctx, created.ID, chat.StarredCreateInput{EntryID: entry.ID, LorebookID: book.ID, BookScope: "chat"}))
	pull("star entry", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A1 NOTE-B1")
	notes, err := sp.Chat.ReorderStarred(ctx, created.ID, []string{g.ID, b.ID, a.ID})
	if err != nil {
		t.Fatal(err)
	}
	pull("reorder", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A1 NOTE-B1")
	rev := map[string]int64{}
	for _, n := range notes {
		rev[n.ID] = n.Revision
	}
	patch := func(step, want, id string, p chat.StarredPatch) {
		n := must(sp.Chat.PatchStarred(ctx, created.ID, id, rev[id], p))
		rev[id] = n.Revision
		pull(step, want)
	}
	patch("edit note text", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2 NOTE-B1", a.ID, chat.StarredPatch{Text: str("NOTE-A2")})
	patch("edit note title", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2 NOTE-B1", a.ID, chat.StarredPatch{Title: str("Gamma")})
	patch("comment only", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2 NOTE-B1", a.ID, chat.StarredPatch{Comment: str("x")})
	patch("disable note", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-B1", a.ID, chat.StarredPatch{Enabled: flag(false)})
	patch("enable note", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2 NOTE-B1", a.ID, chat.StarredPatch{Enabled: flag(true)})
	// Autosave writes often; only the text that stands when the prompt is built counts.
	for _, text := range []string{"NOTE-A1", "NOTE-A1 and", "NOTE-A1 and more", "NOTE-A2"} {
		n := must(sp.Chat.PatchStarred(ctx, created.ID, a.ID, rev[a.ID], chat.StarredPatch{Text: str(text)}))
		rev[a.ID] = n.Revision
	}
	pull("several saves", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2 NOTE-B1")
	if err := sp.Chat.DeleteStarred(ctx, created.ID, g.ID, rev[g.ID]); err != nil {
		t.Fatal(err)
	}
	pull("unstar entry", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2 NOTE-B1")
	if err := sp.Chat.DeleteStarred(ctx, created.ID, b.ID, rev[b.ID]); err != nil {
		t.Fatal(err)
	}
	pull("delete note B", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2")
	pull("next turn", "GATE-LORE ROW-ONE ROW-TWO ROW-THREE NOTE-A2")
}
