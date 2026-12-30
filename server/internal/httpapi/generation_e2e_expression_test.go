package httpapi_test

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
)

func (f *e2eFixture) feelings(t *testing.T, kind, id string, names ...string) {
	t.Helper()
	for _, name := range names {
		if _, err := f.sp.Media.AddMany(context.Background(), kind, id, [][]byte{entityMediaTestPNG(t)}, []string{"expression:" + name}, ""); err != nil {
			t.Fatal(err)
		}
	}
}

func TestGenerationE2EExpressions(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Feelings")
	send := func(t *testing.T, typ, reply string) (chat.Row, string, []actionSSEFrame) {
		t.Helper()
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: reply[:len(reply)/2]}, {Kind: "text", Text: reply[len(reply)/2:]}}})
		payload := map[string]any{"text": "next"}
		if typ != "send" {
			payload = map[string]any{}
		}
		resp, _ := f.openActionSSE(t, chatID, typ, payload, t.Name()+typ)
		frames := readE2EFrames(t, resp, nil)
		if last := frames[len(frames)-1].Event; last != "job_done" {
			t.Fatalf("last frame = %s: %s", last, frames[len(frames)-1].Data)
		}
		for _, frame := range frames {
			if strings.Contains(string(frame.Data), "expression>") || strings.Contains(string(frame.Data), "<expr") {
				t.Errorf("the tag was sent to the client: %s %s", frame.Event, frame.Data)
			}
		}
		rows := f.dbRows(t, chatID)
		return rows[len(rows)-1], f.fake.LastRequest().AllMessageText(), frames
	}
	want := func(t *testing.T, row chat.Row, text, expression string) {
		t.Helper()
		if row.Text != text || row.Meta.Expression != expression {
			t.Errorf("row = %q (%q), want %q (%q)", row.Text, row.Meta.Expression, text, expression)
		}
	}
	command := func(t *testing.T, text string, status int) {
		t.Helper()
		f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": text}).expect(t, status)
	}

	t.Run("no pictures, no instruction", func(t *testing.T) {
		row, prompt, _ := send(t, "send", "She smiles.")
		want(t, row, "She smiles.", "")
		if strings.Contains(prompt, "<expression>") {
			t.Error("the model was told about expressions without any picture")
		}
	})
	f.feelings(t, "universe", f.card.ID, "joy", "anger")

	t.Run("model chooses", func(t *testing.T) {
		row, prompt, frames := send(t, "send", "She smiles.\n\n<expression>Anger</expression>")
		want(t, row, "She smiles.", "anger")
		commits := e2eCommitRows(t, frames)
		if last := commits[len(commits)-1]; last.ID != row.ID || last.Meta.Expression != "anger" || last.Revision != row.Revision {
			t.Errorf("last commit event = %+v", last)
		}
		if !strings.Contains(prompt, "E2E World: joy, anger") {
			t.Errorf("prompt lacks the list: %s", prompt)
		}
	})
	t.Run("keywords when the name is unknown", func(t *testing.T) {
		row, _, _ := send(t, "send", "She smiles. <expression>melancholy</expression>")
		want(t, row, "She smiles.", "joy")
	})
	t.Run("a tag left open shows nothing", func(t *testing.T) {
		row, _, _ := send(t, "send", "He shouts.\n<expression>joy\nMore story.")
		want(t, row, "He shouts.\n\nMore story.", "")
	})
	t.Run("variants keep their own", func(t *testing.T) {
		first, _, _ := send(t, "send", "One. <expression>joy</expression>")
		second, _, _ := send(t, "regenerate", "Two. <expression>anger</expression>")
		want(t, second, "Two.", "anger")
		if len(second.Variants) != 2 || second.Variants[0] != first.Text {
			t.Fatalf("variants = %v", second.Variants)
		}
		pick := func(index int) chat.Row {
			rows := f.dbRows(t, chatID)
			row := rows[len(rows)-1]
			f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/rows/"+url.PathEscape(row.ID)+"/variants/select",
				map[string]any{"expected_revision": row.Revision, "index": index}).expect(t, http.StatusOK)
			rows = f.dbRows(t, chatID)
			return rows[len(rows)-1]
		}
		want(t, pick(0), "One.", "joy")
		row := pick(1)
		want(t, row, "Two.", "anger")
		edited, err := f.sp.Chat.EditRow(context.Background(), chatID, row.ID, row.Revision, "Two, edited.")
		if err != nil {
			t.Fatal(err)
		}
		want(t, edited, "Two, edited.", "anger")
		want(t, pick(0), "One.", "joy")
	})
	t.Run("command", func(t *testing.T) {
		last := func() chat.Row { rows := f.dbRows(t, chatID); return rows[len(rows)-1] }
		command(t, "/expression anger", http.StatusOK)
		want(t, last(), "One.", "anger")
		command(t, "/expression none", http.StatusOK)
		want(t, last(), "One.", "")
		command(t, "/expression turn="+last().ID+" joy", http.StatusOK)
		want(t, last(), "One.", "joy")
		// The row the UI reads back carries the choice too.
		var listed struct {
			Rows []chat.Row `json:"rows"`
		}
		f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/rows", nil).decode(t, &listed)
		if n := len(listed.Rows); n == 0 || listed.Rows[n-1].Meta.Expression != "joy" {
			t.Errorf("listed rows lack the expression: %+v", listed.Rows)
		}
		command(t, "/expression bored", http.StatusBadRequest)
		command(t, "/expression", http.StatusBadRequest)
	})
	t.Run("a command tag can calculate and decide", func(t *testing.T) {
		row, _, _ := send(t, "send", `Quiet. <db>/if 2 * 3 > 5 :: /expression {{= lower("JOY") }} :: /expression anger</db>`)
		want(t, row, "Quiet.", "joy")
	})
	t.Run("modes", func(t *testing.T) {
		f.patchSettings(t, chatID, map[string]any{"expressions.mode": "keywords"})
		row, prompt, _ := send(t, "send", "She smiles.")
		want(t, row, "She smiles.", "joy")
		if strings.Contains(prompt, "<expression>") {
			t.Error("keywords mode still instructs the model")
		}
		f.patchSettings(t, chatID, map[string]any{"expressions.mode": "off"})
	})
	t.Run("off", func(t *testing.T) {
		row, _, _ := send(t, "send", "She smiles.")
		want(t, row, "She smiles.", "")
		f.patchSettings(t, chatID, map[string]any{"expressions.mode": "auto"})
	})
	t.Run("party members use their own sheet", func(t *testing.T) {
		sheet, err := f.sp.Characters.Create(context.Background(), character.SheetInput{Name: "Mira"})
		if err != nil {
			t.Fatal(err)
		}
		f.feelings(t, "character", sheet.ID, "fear", "fear")
		member := e2ePartyMember("Mira", sheet.ID, true, []string{"probability:1"})
		roster := f.putParty(t, chatID, "grouped", "off", []map[string]any{member, e2ePartyMember("Bob", "", true, []string{"probability:1"})})
		row, prompt, _ := send(t, "party", `<turn character="Mira">Run! <expression>fear</expression></turn>`)
		want(t, row, "Run!", "fear")
		if !strings.Contains(prompt, "Mira: fear\n") {
			t.Error("prompt lacks the member's list")
		}
		if strings.Contains(prompt, "E2E World: joy") {
			t.Error("the party call lists the universe card's feelings")
		}
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/expressions", nil)
		resp.expect(t, http.StatusOK)
		var out httpapi.ChatExpressionsResponse
		resp.decode(t, &out)
		if len(out.Speakers) != 2 || out.Speakers[0].EntityID != f.card.ID || len(out.Speakers[0].Pictures) != 2 ||
			out.Speakers[1].MemberID != roster.Members[0].ID || len(out.Speakers[1].Pictures) != 2 {
			t.Errorf("speakers = %+v", out.Speakers)
		}
	})
}
