package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// valueChat is a chat whose card tracks one value, s.x, starting at 0.
type valueChat struct {
	t  *testing.T
	sp *Space
	id string
}

func newValueChat(t *testing.T) valueChat {
	sp, _, _, _ := newInternalSpace(t)
	ctx := context.Background()
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "W", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
		UID: "d", Raw: json.RawMessage(`{"ext_uid":"d","namespaces":[{"name":"s"}],"init":{"s":{"x":0}}}`)}}}})
	if err != nil {
		t.Fatal(err)
	}
	c, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "C", UniverseID: card.ID})
	if err != nil {
		t.Fatal(err)
	}
	return valueChat{t, sp, c.ID}
}
func (r valueChat) add(role, text string, variants ...string) string {
	r.t.Helper()
	row, err := r.sp.Chat.AppendRow(context.Background(), r.id, chat.RowInput{Role: role, Text: text})
	if err != nil {
		r.t.Fatal(err)
	}
	if len(variants) > 0 {
		raw, _ := json.Marshal(variants)
		if err := r.sp.Chat.WriteTx(context.Background(), r.id, func(tx storage.Tx) error {
			_, err := tx.Exec(context.Background(), "UPDATE chat_row SET variants_json = ? WHERE id = ?", string(raw), row.ID)
			return err
		}); err != nil {
			r.t.Fatal(err)
		}
	}
	return row.ID
}
func (r valueChat) set(row, value string) {
	r.t.Helper()
	if _, err := r.sp.Commands.Execute(context.Background(), "/store d s x set "+value, commands.RequestMeta{ChatID: r.id,
		Context: commands.ContextGenerated, Reply: commands.ReplyContext{RowID: row}}); err != nil {
		r.t.Fatal(err)
	}
}
func (r valueChat) revision(row string) int64 {
	got, err := r.sp.Chat.GetRow(context.Background(), r.id, row)
	if err != nil {
		r.t.Fatal(err)
	}
	return got.Revision
}
func (r valueChat) del(row string) {
	r.t.Helper()
	if err := r.sp.Chat.DeleteRow(context.Background(), r.id, row, r.revision(row)); err != nil {
		r.t.Fatal(err)
	}
}
func (r valueChat) pick(row string, i int) {
	r.t.Helper()
	if _, err := r.sp.Chat.SelectVariant(context.Background(), r.id, row, r.revision(row), i); err != nil {
		r.t.Fatal(err)
	}
}
func (r valueChat) want(step, value string) {
	r.t.Helper()
	v, err := r.sp.Extensions.StoreValues(context.Background(), r.id, "")
	if err != nil {
		r.t.Fatal(err)
	}
	raw, _ := json.Marshal(v["s"])
	if string(raw) != `{"x":`+value+`}` {
		r.t.Errorf("%s: %s, want x=%s", step, raw, value)
	}
}

// Every reply restates the same value; deleting the older one must keep it.
func TestRestatedValueSurvivesOlderDelete(t *testing.T) {
	r := newValueChat(t)
	r.add("user", "u1")
	a := r.add("assistant", "a1")
	r.set(a, "1")
	r.add("user", "u2")
	b := r.add("assistant", "a2")
	r.set(b, "1")
	r.del(a)
	r.want("second reply still says 1", "1")
}

// The version that wrote is not showing while an older reply is deleted.
func TestHiddenVersionReturnsAfterOlderDelete(t *testing.T) {
	r := newValueChat(t)
	r.add("user", "u1")
	a := r.add("assistant", "a1")
	r.set(a, "1")
	r.add("user", "u2")
	b := r.add("assistant", "b1", "b1", "b2")
	r.set(b, "2")
	r.pick(b, 1)
	r.want("other version", "1")
	r.del(a)
	r.want("older deleted", "0")
	r.pick(b, 0)
	r.want("first version again", "2")
}

// A new version of a member's reply that comes out with the same text.
func TestRewriteWithSameTextStoresOnce(t *testing.T) {
	ctx := context.Background()
	r := newValueChat(t)
	r.add("user", "u1")
	r.add("assistant", "main")
	row, err := r.sp.Chat.AppendRow(ctx, r.id, chat.RowInput{Role: "assistant", Text: "She nods.", Origin: "party", MemberID: "1", Meta: chat.RowMeta{Phase: "party"}})
	if err != nil {
		t.Fatal(err)
	}
	r.set(row.ID, "{{= s.x + 1 }}")
	r.want("first", "1")
	r.sp.Chat.SetStageRunner(chat.StageRunnerFunc(func(ctx context.Context, req chat.StageRunRequest) error {
		out, _, err := r.sp.Chat.SettleStage(ctx, r.id, req.Stages[0].Stage, chat.StageCommitInput{Role: "assistant", Origin: "party",
			MemberID: "1", Text: "She nods.", Meta: chat.RowMeta{Phase: "party"}, RewriteRowID: req.RewriteRowID})
		if err != nil {
			return err
		}
		r.set(out.ID, "{{= s.x + 1 }}")
		return nil
	}))
	if err := r.sp.Chat.RewritePartyReply(ctx, r.id, row.ID, chat.StagePlan{Stage: "party:1", Role: "assistant", Origin: "party", MemberID: "1", Meta: chat.RowMeta{Phase: "party"}}); err != nil {
		t.Fatal(err)
	}
	r.want("rewritten", "1")
}

// Another universe card starts its values when a running chat switches to it;
// going back keeps what the chat stored.
func TestUniverseSwitchSeedsStartingValues(t *testing.T) {
	ctx := context.Background()
	r := newValueChat(t)
	card, err := r.sp.Universes.Create(ctx, universe.CardInput{Name: "W2", Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
		UID: "e", Raw: json.RawMessage(`{"ext_uid":"e","namespaces":[{"name":"s"}],"init":{"s":{"x":7}}}`)}}}})
	if err != nil {
		t.Fatal(err)
	}
	st, err := r.sp.Chat.GetSettings(ctx, r.id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.sp.Chat.PatchSettings(ctx, r.id, st.Revision, map[string]any{"universe_id": card.ID}, nil); err != nil {
		t.Fatal(err)
	}
	r.want("new universe", "7")
	if _, err := r.sp.Commands.Execute(ctx, "/store e s x set 8", commands.RequestMeta{ChatID: r.id, Context: commands.ContextComposer}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", card.ID} {
		st, err := r.sp.Chat.GetSettings(ctx, r.id)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := r.sp.Chat.PatchSettings(ctx, r.id, st.Revision, map[string]any{"universe_id": id}, nil); err != nil {
			t.Fatal(err)
		}
	}
	r.want("back again", "8")
}

// Two speakers say the same words and store other values. Each keeps its own
// when the turn is written again, and when a run that writes nothing brings the
// replaced replies back.
func TestSameWordsKeepTheValuesOfTheirSpeaker(t *testing.T) {
	ctx := context.Background()
	r := newValueChat(t)
	user := r.add("user", "u1")
	type reply struct{ member, text, value string }
	var replies []reply
	r.sp.Chat.SetStageRunner(chat.StageRunnerFunc(func(ctx context.Context, req chat.StageRunRequest) error {
		for i, next := range replies {
			stage := "party:" + next.member
			if _, err := r.sp.Chat.ReserveStage(ctx, r.id, stage, req.PrimaryPosition+int64(i+1)*chat.PositionGap); err != nil {
				return err
			}
			row, _, err := r.sp.Chat.SettleStage(ctx, r.id, stage, chat.StageCommitInput{Role: "assistant", Origin: "party",
				MemberID: next.member, Text: next.text, Meta: chat.RowMeta{Phase: "party"},
				PriorVariants: req.PriorVariants, PriorRowIDs: req.PriorRowIDs, PriorMarks: req.PriorMarks})
			if err != nil {
				return err
			}
			r.set(row.ID, next.value)
		}
		return nil
	}))
	run := func(next ...reply) []chat.Row {
		t.Helper()
		replies = next
		if err := r.sp.Chat.RegenerateTurn(ctx, r.id, user, nil); err != nil {
			t.Fatal(err)
		}
		rows, err := r.sp.Chat.AllRows(ctx, r.id)
		if err != nil {
			t.Fatal(err)
		}
		return rows[1:]
	}
	// The later reply decides the value, so the second one is looked at first.
	check := func(step string, rows []chat.Row, first, second string) {
		t.Helper()
		if len(rows) != 2 {
			t.Fatalf("%s: %d replies", step, len(rows))
		}
		r.pick(rows[1].ID, 0)
		r.want(step+", second speaker", second)
		r.pick(rows[0].ID, 0)
		r.want(step+", second speaker still decides", second)
		r.del(rows[1].ID)
		r.want(step+", first speaker", first)
	}

	run(reply{"1", "Yes.", "1"}, reply{"2", "Yes.", "2"})
	check("written again", run(reply{"1", "a", "3"}, reply{"2", "b", "4"}), "1", "2")

	run(reply{"1", "Yes.", "1"}, reply{"2", "Yes.", "2"})
	run(reply{"1", "a", "3"}, reply{"2", "b", "4"})
	check("brought back", run(), "1", "2")

	// The second speaker is not picked again: its values go to nobody.
	run(reply{"1", "Yes.", "1"}, reply{"2", "Yes.", "2"})
	rows := run(reply{"1", "a", "3"})
	r.pick(rows[0].ID, 0)
	r.want("alone", "1")
}
