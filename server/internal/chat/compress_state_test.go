package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/compress"
)

// A text marked to be compressed again stays in use until the new one is there.
// What the user wrote is not touched.
func TestCompressAgain(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	id := env.createChat(CreateInput{Name: "Again"}).ID
	engine := env.appendRow(id, RowInput{Role: "assistant", Text: "a row an engine compressed", Meta: RowMeta{Phase: "reply"}})
	byHand := env.appendRow(id, RowInput{Role: "assistant", Text: "a row the user compressed", Meta: RowMeta{Phase: "reply"}})
	plain := env.appendRow(id, RowInput{Role: "assistant", Text: "a row nobody compressed", Meta: RowMeta{Phase: "reply"}})
	if ok, err := env.mgr.WriteCompressed(ctx, id, engine.ID, engine.Text, "old", "", "m"); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if err := env.mgr.SetCompressed(ctx, id, byHand.ID, "mine"); err != nil {
		t.Fatal(err)
	}
	n, err := env.mgr.CompressAgain(ctx, id, []string{engine.ID, byHand.ID, plain.ID, "gone"})
	if err != nil || n != 1 {
		t.Fatalf("marked %d, %v; want 1", n, err)
	}
	if got, err := env.mgr.GetRow(ctx, id, engine.ID); err != nil || got.CompressedText != "old" {
		t.Fatalf("text in use = %q, %v", got.CompressedText, err)
	}
	cands, err := env.mgr.ScanCompressed(ctx, id, compress.ScanPolicy{})
	if err != nil || len(cands) != 2 || cands[0].TurnID != engine.ID || cands[1].TurnID != plain.ID {
		t.Fatalf("candidates = %+v, %v", cands, err)
	}
	if ok, err := env.mgr.WriteCompressed(ctx, id, engine.ID, engine.Text, "new", "", "m"); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if ok, err := env.mgr.WriteCompressed(ctx, id, engine.ID, engine.Text, "late", "", "m"); err != nil || ok {
		t.Fatalf("a second write went through: %v, %v", ok, err)
	}
}
