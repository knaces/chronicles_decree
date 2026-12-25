package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/scroll"
)

// Compressed lore arrives for profile and chat books without a new revision,
// leaves a sent prompt as it is, and shows from the next rebuild on.
func TestLoreCompressionKeepsSentPrefix(t *testing.T) {
	f := newCompressionTestFixture(t, false, nil)
	ctx := context.Background()
	sp := f.sp

	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "World"})
	if err != nil {
		t.Fatal(err)
	}
	userEntry, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "Harbor", Spec: json.RawMessage(`{"description":"The harbor is old and very quiet."}`)})
	if err != nil {
		t.Fatal(err)
	}
	ch := createCompressionTestChat(t, sp, "lore")
	appendCompressionTestRow(t, sp, ch.ID, "user", "hello", 0)
	settings, err := sp.Chat.GetSettings(ctx, ch.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, ch.ID, settings.Revision, map[string]any{chat.SettingLorebookRefs: []any{book.ID}}, nil); err != nil {
		t.Fatal(err)
	}
	chatBook, err := sp.Chat.CreateLorebook(ctx, ch.ID, "Notes")
	if err != nil {
		t.Fatal(err)
	}
	chatEntry, err := sp.Chat.CreateLorebookEntry(ctx, ch.ID, chatBook.ID, chat.LorebookEntryInput{Key: "Gate", Spec: json.RawMessage(`{"description":"The gate is closed at night.","ignore_budget":true}`)})
	if err != nil {
		t.Fatal(err)
	}

	mcw := 8000
	win := scroll.PullRequest{Window: scroll.Window{ChatID: ch.ID, Profile: scroll.ProfileScene}, Connection: scroll.ConnectionSnapshot{ContextSize: mcw}}
	prompt := func(wantRebuilt bool) string {
		t.Helper()
		payload, err := sp.Scroll.Pull(ctx, sp.PromptSource(), win)
		if err != nil {
			t.Fatal(err)
		}
		if payload.Rebuilt != wantRebuilt {
			t.Fatalf("rebuilt = %v, want %v", payload.Rebuilt, wantRebuilt)
		}
		var b strings.Builder
		for _, block := range payload.Blocks {
			b.WriteString(block.Text + "\n")
		}
		return b.String()
	}
	eventually := func(what string, cond func() bool) {
		t.Helper()
		waitCompressionTest(t, compressionCleanupTimeout, what, cond)
	}
	var before string
	eventually("lore edits to settle", func() bool {
		payload, err := sp.Scroll.Pull(ctx, sp.PromptSource(), win)
		return err == nil && !payload.Rebuilt
	})
	before = prompt(false)
	if !strings.Contains(before, "The harbor is old") || !strings.Contains(before, "The gate is closed") {
		t.Fatalf("prompt misses lore:\n%s", before)
	}

	provider := &recordingCompressionProvider{}
	w := newTestCompressionWorker(sp, t.Logf)
	if err := w.ScanCompression(ctx, compressionTestConfig(), provider); err != nil {
		t.Fatal(err)
	}
	stored, err := sp.Lorebooks.GetEntry(ctx, book.ID, userEntry.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, chatEntries, err := sp.Chat.GetLorebook(ctx, ch.ID, chatBook.ID)
	if err != nil {
		t.Fatal(err)
	}
	texts := map[string]string{}
	for key, raw := range map[string]json.RawMessage{"user": stored.Spec, "chat": chatEntries[0].Spec} {
		var spec lore.Spec
		if err := json.Unmarshal(raw, &spec); err != nil {
			t.Fatal(err)
		}
		if spec.Compressed == "" || spec.CompressedModel == "" || spec.CompressedAt == 0 {
			t.Fatalf("%s entry not compressed: %+v", key, spec)
		}
		texts[key] = spec.Compressed
	}
	if stored.Revision != userEntry.Revision || chatEntries[0].Revision != chatEntry.Revision {
		t.Fatal("compressed text changed an entry revision")
	}
	if after := prompt(false); after != before {
		t.Fatalf("late compressed text changed the sent prompt:\n%s", after)
	}
	calls := len(provider.recordedCalls())
	if err := w.ScanCompression(ctx, compressionTestConfig(), provider); err != nil {
		t.Fatal(err)
	}
	if got := len(provider.recordedCalls()); got != calls {
		t.Fatalf("second scan made %d calls", got-calls)
	}

	sp.Scroll.ApplyChange(ctx, scroll.Change{Kind: scroll.ChangeProfile})
	rebuilt := prompt(true)
	for key, text := range texts {
		if !strings.Contains(rebuilt, text) {
			t.Fatalf("rebuilt prompt misses compressed %s entry %q:\n%s", key, text, rebuilt)
		}
	}

	edited, err := sp.Lorebooks.UpdateEntry(ctx, book.ID, stored.ID, stored.Revision, lorebook.EntryUpdate{Spec: json.RawMessage(`{"description":"The harbor burned down."}`)})
	if err != nil || strings.Contains(string(edited.Spec), "compressed") {
		t.Fatalf("edit kept stale compressed text: %s, %v", edited.Spec, err)
	}
}
