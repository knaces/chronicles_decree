package httpapi_test

import (
	"slices"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

func (f *e2eFixture) imageAt(t *testing.T, chatID string, pos int64) {
	t.Helper()
	if err := f.sp.Chat.WriteTx(f.ctx, chatID, func(tx storage.Tx) error {
		_, err := tx.Exec(f.ctx, `INSERT INTO chat_image (id, position, status, width, height, created_at, updated_at, revision) VALUES ('img', ?, 'ready', 1, 1, 1, 1, 1)`, pos)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// An image made right after a reply takes the place planned for a party
// member. The members then speak between the reply and the image.
func TestPartySpeaksBeforeImageInItsPlace(t *testing.T) {
	f := newE2EFixture(t)
	alice, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Alice"})
	if err != nil {
		t.Fatal(err)
	}
	bob, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Bob"})
	if err != nil {
		t.Fatal(err)
	}
	members := []map[string]any{e2ePartyMember("Alice", alice.ID, true, []string{"probability:1"}), e2ePartyMember("Bob", bob.ID, true, []string{"probability:1"})}
	say := func(texts ...string) {
		for _, text := range texts {
			f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
		}
	}
	chatID := f.newChat(t, "image slot")
	zero := int64(0)
	user := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "Scene", Position: &zero})
	f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Main", Meta: chat.RowMeta{Phase: "reply"}})
	f.putParty(t, chatID, "parallel", "off", members)
	f.imageAt(t, chatID, 2000)
	check := func(want ...string) {
		t.Helper()
		rows := f.dbRows(t, chatID)
		var got []string
		for _, r := range rows {
			got = append(got, r.Text)
		}
		if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] || !slices.Contains(got, want[2]) || !slices.Contains(got, want[3]) {
			t.Fatalf("rows = %v, want %v", got, want)
		}
		if last := rows[len(rows)-1].Position; last >= 2000 {
			t.Fatalf("a party reply landed at %d, after the image", last)
		}
	}
	say("one", "two")
	f.partyFlowJob(t, chatID, "party", map[string]any{}, "p")
	check("Scene", "Main", "one", "two")
	say("new main", "three", "four")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{"keepThrough": user.ID, "stages": []map[string]any{{"stage": "main"}, {"stage": "party"}}}, "r")
	check("Scene", "new main", "three", "four")
}

// A regenerate of an earlier turn takes the pictures of the later turns out of
// the story, where they no longer take a place.
func TestRegenerateRemovesPicturesOfLaterTurns(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Pictures")
	first := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "one"})
	f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "r1", Meta: chat.RowMeta{Phase: "reply"}})
	second := f.appendRow(t, chatID, chat.RowInput{Role: "user", Text: "two"})
	f.imageAt(t, chatID, 900000)
	if err := f.sp.Chat.WriteTx(f.ctx, chatID, func(tx storage.Tx) error {
		_, err := tx.Exec(f.ctx, `UPDATE chat_image SET anchor_turn_id = ?, storage_path = 'images/c/img.png'`, second.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.queueTexts("new r1")
	f.runAction(t, chatID, "regenerate", map[string]any{"keepThrough": first.ID, "stages": []map[string]any{{"stage": "main"}}}, "r")
	var left, last int64
	if err := f.sp.Chat.ReadTx(f.ctx, chatID, func(tx storage.Tx) error {
		if err := tx.QueryRow(f.ctx, `SELECT COUNT(*) FROM chat_image WHERE removed = 1 AND anchor_turn_id IS NULL`).Scan(&left); err != nil {
			return err
		}
		var err error
		last, err = f.sp.Chat.NextHistoryPositionTx(f.ctx, chatID, tx)
		return err
	}); err != nil || left != 1 || last > 10000 {
		t.Errorf("removed pictures = %d, next position = %d, %v", left, last, err)
	}
}
