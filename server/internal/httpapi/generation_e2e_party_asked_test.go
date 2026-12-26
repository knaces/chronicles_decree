package httpapi_test

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
)

// Asked members reply whatever the party's switches say, on top of everything
// the latest turn has, and the switches stay as they are.
func TestGenerationE2EAskedMembersReply(t *testing.T) {
	f := newE2EFixture(t)
	var silent any // what the last ask reported
	ask := func(t *testing.T, chatID, key string, ids ...string) []chat.Row {
		t.Helper()
		before := len(f.dbRows(t, chatID))
		payload := map[string]any{"member_ids": ids}
		job := f.partyFlowJob(t, chatID, "party", payload, key)
		if job.State != "done" || job.Kind != "reply" {
			t.Fatalf("job = %+v, want a finished reply", job)
		}
		var finished httpapi.ActionResponse // the same key answers with the finished action
		f.submitAction(t, chatID, "party", payload, key).decode(t, &finished)
		silent = finished.Outcome["silent"]
		return f.dbRows(t, chatID)[before:]
	}
	queue := func(texts ...string) {
		for _, text := range texts {
			f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		}
	}
	// party builds muted members that would never speak by themselves.
	party := func(t *testing.T, name string, rows ...chat.RowInput) (chatID string, ids []string) {
		t.Helper()
		chatID = f.newChat(t, name)
		for _, row := range rows {
			f.appendRow(t, chatID, row)
		}
		members := make([]map[string]any, 0, 3)
		for _, n := range []string{"Alice", "Bob", "Cara"} {
			m := e2ePartyMember(n, "", false, []string{"keyword:never"})
			m["enabled"], m["trigger_mode"] = false, "sticky"
			m["overrides"] = map[string]any{"instruction_append": "MARK-" + n}
			members = append(members, m)
		}
		for _, m := range f.putParty(t, chatID, "grouped", "grouped", members).Members {
			ids = append(ids, m.ID)
		}
		settings, err := f.sp.Chat.GetSettings(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.sp.Chat.PatchSettings(f.ctx, chatID, settings.Revision, map[string]any{"party.enabled": false}, nil); err != nil {
			t.Fatalf("PatchSettings: %v", err)
		}
		return chatID, ids
	}
	scene := []chat.RowInput{chatRow("user", "Scene"), chatRow("assistant", "Main reply")}

	t.Run("one after another on a limit of one, in the asked order", func(t *testing.T) {
		chatID, ids := party(t, "Asked In Turn", scene...)
		roster, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		queue("cara speaks", "alice speaks")
		added := ask(t, chatID, "asked-turn", ids[2], ids[0])
		if len(added) != 2 || added[0].Text != "cara speaks" || added[1].Text != "alice speaks" ||
			added[0].Author != "Cara" || added[0].Origin != "party" || added[0].TurnOrdinal != 0 || added[1].TurnOrdinal != 0 {
			t.Fatalf("added rows = %+v", added)
		}
		if text := f.fake.LastRequest().AllMessageText(); !strings.Contains(text, "MARK-Alice") || !strings.Contains(text, "cara speaks") {
			t.Fatalf("the second call misses the first reply:\n%s", text)
		}

		// Asking again adds a reply and keeps the ones that are there.
		queue("cara again")
		again := ask(t, chatID, "asked-again", ids[2])
		if rows := f.dbRows(t, chatID); len(rows) != 5 || len(again) != 1 || len(again[0].Variants) != 0 {
			t.Fatalf("rows after asking again = %+v", rows)
		}
		text, last := f.fake.LastRequest().AllMessageText(), -1
		for _, want := range []string{"Scene", "Main reply", "cara speaks", "alice speaks"} {
			at := strings.LastIndex(text, want)
			if at <= last || strings.Count(text, want) != 1 {
				t.Fatalf("%q is missing, repeated or out of order:\n%s", want, text)
			}
			last = at
		}

		if silent != nil {
			t.Fatalf("silent = %v after a reply", silent)
		}

		// The prompt offers no way to stay silent, and silence is reported.
		queue("OFFSTAGE", "cara still speaks", `<turn character="Bob"></turn>`)
		if rows := ask(t, chatID, "asked-silent", ids[0], ids[2], ids[1]); len(rows) != 1 || rows[0].Text != "cara still speaks" {
			t.Fatalf("silent members wrote %+v", rows)
		}
		if want := []any{ids[0], ids[1]}; !reflect.DeepEqual(silent, want) {
			t.Fatalf("silent = %v, want %v", silent, want)
		}
		text = f.fake.LastRequest().AllMessageText()
		if strings.Contains(text, "OFFSTAGE") || strings.Contains(text, "></turn>") || !strings.Contains(text, "Bob acts or speaks") {
			t.Fatalf("the prompt of an asked reply allows silence:\n%s", text)
		}
		after, err := f.sp.Party.Get(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		for i, m := range after.Members {
			if m.Enabled || m.Present != roster.Members[i].Present {
				t.Fatalf("asking changed a switch: %+v", m)
			}
		}
	})

	t.Run("without a reply yet", func(t *testing.T) {
		for name, row := range map[string]chat.RowInput{
			"user message": chatRow("user", "Anyone there?"),
			"greeting":     {Role: "assistant", Text: "Welcome all.", Origin: "greeting", Meta: chat.RowMeta{Phase: "greeting"}},
		} {
			chatID, ids := party(t, "Asked "+name, row)
			queue("bob speaks")
			added := ask(t, chatID, "asked-"+strings.Fields(name)[0], ids[1])
			if len(added) != 1 || added[0].Text != "bob speaks" || added[0].Parent == "" {
				t.Fatalf("%s: added rows = %+v", name, added)
			}
			if text := f.fake.LastRequest().AllMessageText(); strings.Count(text, row.Text) != 1 {
				t.Fatalf("%s: the prompt should hold it once:\n%s", name, text)
			}
		}
	})

	t.Run("refused requests", func(t *testing.T) {
		chatID, ids := party(t, "Asked Refused", scene...)
		for i, members := range [][]string{{}, {""}, {"nobody"}, {ids[0], ids[0]}} {
			f.submitAction(t, chatID, "party", map[string]any{"member_ids": members}, "asked-bad-"+string(rune('a'+i))).
				expect(t, http.StatusBadRequest)
		}
		f.submitAction(t, chatID, "party", map[string]any{}, "asked-off").expect(t, http.StatusBadRequest)
	})

	t.Run("together when the limits allow it", func(t *testing.T) {
		f.allowConcurrentCalls(t, 2)
		chatID, ids := party(t, "Asked Together", scene...)
		base := f.fake.RequestCount()
		for _, n := range []string{"Alice", "Bob"} {
			f.fake.Queue(e2eReply{Match: "MARK-" + n, Events: []e2eEvent{{Kind: "text", Text: n + " speaks"}}})
		}
		var texts []string
		for _, row := range ask(t, chatID, "asked-together", ids[0], ids[1]) {
			texts = append(texts, row.Text)
		}
		if want := []string{"Alice speaks", "Bob speaks"}; !reflect.DeepEqual(texts, want) {
			t.Fatalf("texts = %q, want %q", texts, want)
		}
		for i := base; i < base+2; i++ {
			if text := f.fake.RequestAt(i).AllMessageText(); strings.Contains(text, "Alice speaks") || strings.Contains(text, "Bob speaks") {
				t.Fatalf("a parallel call sees another reply:\n%s", text)
			}
		}
	})
}
