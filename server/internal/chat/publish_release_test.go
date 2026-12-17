package chat

import (
	"context"
	"fmt"
	"testing"
	"time"

	"chronicles-decree/server/internal/scroll"
)

func TestDirtySelectionFlushPublishesAfterSessionRelease(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.mgr.debounce = time.Hour
	chat := env.createChat(CreateInput{Name: "FlushRelease"})
	row := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "v1", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})

	if _, err := env.mgr.BindStageRow(ctx, chat.ID, "main", row.ID); err != nil {
		t.Fatalf("BindStageRow: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "v1"); err != nil {
		t.Fatalf("AddStageCandidate v1: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "v2"); err != nil {
		t.Fatalf("AddStageCandidate v2: %v", err)
	}
	if _, err := env.mgr.SelectStageCandidate(ctx, chat.ID, "main", 1); err != nil {
		t.Fatalf("SelectStageCandidate: %v", err)
	}

	var (
		observed []scroll.Change
		failures []string
	)
	env.mgr.onPublish = func(change scroll.Change) {
		observed = append(observed, change)
		waitCtx, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
		defer cancel()
		sess, err := env.store.Acquire(waitCtx, change.ChatID)
		if err != nil {
			failures = append(failures, fmt.Sprintf("%s: session acquire during publish: %v", change.Kind, err))
			return
		}
		sess.Release()
	}

	if err := env.mgr.FlushSelections(ctx, chat.ID); err != nil {
		t.Fatalf("FlushSelections: %v", err)
	}
	if len(failures) != 0 {
		t.Fatalf("dirty flush published while session held: %v", failures)
	}
	if len(observed) != 1 || observed[0].Kind != scroll.ChangeEdited || observed[0].RefID != row.ID {
		t.Fatalf("dirty flush published = %+v, want one ChangeEdited", observed)
	}

	// No-op flush publishes nothing.
	before := len(observed)
	if err := env.mgr.FlushSelections(ctx, chat.ID); err != nil {
		t.Fatalf("second FlushSelections: %v", err)
	}
	if len(observed) != before {
		t.Fatalf("no-op flush published %+v", observed[before:])
	}

	// A mutation that flushes a dirty selection publishes both the flushed
	// change and its own change only after the session releases.
	if _, err := env.mgr.SelectStageCandidate(ctx, chat.ID, "main", 0); err != nil {
		t.Fatalf("SelectStageCandidate second: %v", err)
	}
	if _, err := env.mgr.AppendRow(ctx, chat.ID, RowInput{Role: "assistant", Text: "after flush", Position: posPtr(5000), Meta: RowMeta{Phase: "reply"}}); err != nil {
		t.Fatalf("AppendRow flush: %v", err)
	}
	if len(failures) != 0 {
		t.Fatalf("mutation flush published while session held: %v", failures)
	}
	got := observed[before:]
	if len(got) != 2 || got[0].Kind != scroll.ChangeEdited || got[1].Kind != scroll.ChangeAppended {
		t.Fatalf("mutation flush publishes = %+v, want ChangeEdited then ChangeAppended", got)
	}
}

func TestPublishHappensAfterSessionRelease(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "PublishRelease"})

	var (
		observed []scroll.Change
		failures []string
	)
	env.mgr.onPublish = func(change scroll.Change) {
		observed = append(observed, change)
		waitCtx, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
		defer cancel()
		sess, err := env.store.Acquire(waitCtx, change.ChatID)
		if err != nil {
			failures = append(failures, fmt.Sprintf("%s: session acquire during publish: %v", change.Kind, err))
			return
		}
		sess.Release()
		if _, err := env.mgr.GetSettings(waitCtx, change.ChatID); err != nil {
			failures = append(failures, fmt.Sprintf("%s: manager read during publish: %v", change.Kind, err))
		}
	}
	assertPublishes := func(step string, start int, want ...scroll.ChangeKind) {
		t.Helper()
		if len(failures) != 0 {
			t.Fatalf("%s: publishing observed a held session: %v", step, failures)
		}
		got := observed[start:]
		if len(got) != len(want) {
			kinds := make([]scroll.ChangeKind, len(got))
			for i, change := range got {
				kinds[i] = change.Kind
			}
			t.Fatalf("%s: published %d changes %v, want %d %v", step, len(got), kinds, len(want), want)
		}
		for i := range want {
			if got[i].Kind != want[i] {
				t.Fatalf("%s: change %d kind = %q, want %q", step, i, got[i].Kind, want[i])
			}
		}
	}

	start := len(observed)
	u1 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u1", Position: posPtr(0)})
	assertPublishes("AppendRow user", start, scroll.ChangeAppended)

	start = len(observed)
	a1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a1", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	assertPublishes("AppendRow assistant", start, scroll.ChangeAppended)

	start = len(observed)
	p1 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "p1", Origin: "party", Meta: RowMeta{Phase: "party"}, Position: posPtr(2000)})
	assertPublishes("AppendRow party", start, scroll.ChangeAppended)

	start = len(observed)
	u2 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2", Position: posPtr(3000)})
	assertPublishes("AppendRow second user", start, scroll.ChangeAppended)

	start = len(observed)
	a2 := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a2", Position: posPtr(4000), Meta: RowMeta{Phase: "reply"}})
	assertPublishes("AppendRow second assistant", start, scroll.ChangeAppended)

	start = len(observed)
	edited, err := env.mgr.EditRow(ctx, chat.ID, a1.ID, a1.Revision, "a1 edited")
	if err != nil {
		t.Fatalf("EditRow: %v", err)
	}
	assertPublishes("EditRow", start, scroll.ChangeEdited)

	start = len(observed)
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p1.ID, u1.ID, a1.ID); err != nil {
		t.Fatalf("MoveRow: %v", err)
	}
	assertPublishes("MoveRow", start, scroll.ChangeReordered)

	start = len(observed)
	if err := env.mgr.DeleteRange(ctx, chat.ID, p1.ID, p1.ID); err != nil {
		t.Fatalf("DeleteRange: %v", err)
	}
	assertPublishes("DeleteRange", start, scroll.ChangeDeleted)

	start = len(observed)
	if err := env.mgr.DeleteResponse(ctx, chat.ID, a1.ID, edited.Revision); err != nil {
		t.Fatalf("DeleteResponse: %v", err)
	}
	assertPublishes("DeleteResponse", start, scroll.ChangeDeleted)

	start = len(observed)
	if err := env.mgr.DeleteRow(ctx, chat.ID, u2.ID, u2.Revision); err != nil {
		t.Fatalf("DeleteRow: %v", err)
	}
	assertPublishes("DeleteRow", start, scroll.ChangeDeleted)
	_ = a2

	start = len(observed)
	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{
		"context.settings.max_tokens": 2048,
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings value: %v", err)
	}
	assertPublishes("PatchSettings value", start, scroll.ChangeSettings)

	start = len(observed)
	settings, err = env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{
		"greetings": []string{"Hello there"},
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings greeting create: %v", err)
	}
	assertPublishes("PatchSettings greeting create", start, scroll.ChangeAppended, scroll.ChangeSettings)

	start = len(observed)
	if _, err = env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{
		"greetings": []string{"Hello again"},
	}, nil); err != nil {
		t.Fatalf("PatchSettings greeting edit: %v", err)
	}
	assertPublishes("PatchSettings greeting edit", start, scroll.ChangeEdited, scroll.ChangeSettings)

	start = len(observed)
	if _, err := env.mgr.BeginSend(ctx, chat.ID, "send boundary"); err != nil {
		t.Fatalf("BeginSend: %v", err)
	}
	assertPublishes("BeginSend", start, scroll.ChangeAppended)
}
