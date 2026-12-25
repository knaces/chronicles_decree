package chat

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestBranchCopiesPrefixSettingsLorebookStarredAndHooks(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Greeting A", "Greeting B"}})
	env.connections["c1"] = true
	env.promptbooks["p1"] = true
	src := env.createChat(CreateInput{
		Name: "Source", UniverseID: "u1", Scenario: "night", ConnectionID: "c1", PromptbookRefs: []string{"p1"},
	})
	g := env.rows(src.ID)[0]
	u1 := env.appendRow(src.ID, RowInput{Role: "user", Text: "u1 text"})
	a1 := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a1 text", Meta: RowMeta{Phase: "reply"}})
	p1 := env.appendRow(src.ID, RowInput{Role: "assistant", MemberID: "1", Text: "p1 text", Origin: "party", Meta: RowMeta{Phase: "party"}})
	u2 := env.appendRow(src.ID, RowInput{Role: "user", Text: "u2 text"})
	a2 := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a2 suffix text", Meta: RowMeta{Phase: "reply"}})
	_ = u2
	_ = a2

	if _, err := env.mgr.PatchSettings(ctx, src.ID, 1, map[string]any{
		"context.settings.max_tokens": 2048,
		"actions.toggles.db":          true,
	}, nil); err != nil {
		t.Fatalf("PatchSettings source: %v", err)
	}
	book := env.appendLorebook(t, src.ID, "Lore Book")
	entry, err := env.mgr.CreateLorebookEntry(ctx, src.ID, book.ID, LorebookEntryInput{
		Key: "Entry1", Position: 3, Spec: json.RawMessage(`{"description":"Entry body","transient":true}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	quick, err := env.mgr.CreateStarred(ctx, src.ID, StarredCreateInput{Title: "Quick", Text: "Quick body"})
	if err != nil {
		t.Fatal(err)
	}
	attach, err := env.mgr.CreateStarred(ctx, src.ID, StarredCreateInput{EntryID: entry.ID, LorebookID: book.ID, BookScope: "chat", Comment: "ref"})
	if err != nil {
		t.Fatal(err)
	}
	_ = quick

	srcRowsBefore := env.rows(src.ID)
	srcSettingsBefore, err := env.mgr.GetSettings(ctx, src.ID)
	if err != nil {
		t.Fatal(err)
	}
	srcBooksBefore, err := env.mgr.ListLorebooks(ctx, src.ID)
	if err != nil {
		t.Fatal(err)
	}
	srcNotesBefore, err := env.mgr.ListStarred(ctx, src.ID)
	if err != nil {
		t.Fatal(err)
	}

	var (
		hookCalls    int
		hookSrcRows  int
		hookDstRows  int
		hookDstBooks int
		initCalls    int
	)
	env.mgr.hooks.InitChat = append(env.mgr.hooks.InitChat, func(ctx context.Context, tx storage.Tx) error {
		initCalls++
		return nil
	})
	env.mgr.hooks.CloneChat = append(env.mgr.hooks.CloneChat, func(ctx context.Context, srcTx, dstTx storage.Tx) error {
		hookCalls++
		if err := srcTx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&hookSrcRows); err != nil {
			return err
		}
		if err := dstTx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&hookDstRows); err != nil {
			return err
		}
		if err := dstTx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_lorebook`).Scan(&hookDstBooks); err != nil {
			return err
		}
		return nil
	})

	ch, unsub := env.subscribeChanges()
	defer unsub()
	env.clock.Advance(time.Millisecond)
	branch, err := env.mgr.Branch(ctx, src.ID, p1.ID, "  Branched  ")
	if err != nil {
		t.Fatalf("Branch: %v", err)
	}
	if branch.ID == src.ID || branch.Name != "Branched" || branch.Revision != 1 ||
		branch.CreatedAt != env.nowMs() || branch.UpdatedAt != env.nowMs() {
		t.Fatalf("branch chat = %+v", branch)
	}
	if hookCalls != 1 || hookSrcRows != 6 || hookDstRows != 4 || hookDstBooks != 2 {
		t.Fatalf("clone hook calls=%d srcRows=%d dstRows=%d dstBooks=%d, want 1/6/4/2",
			hookCalls, hookSrcRows, hookDstRows, hookDstBooks)
	}
	if initCalls != 0 {
		t.Fatalf("branch ran InitChat hooks %d times", initCalls)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("branch published changes: %+v", changes)
	}

	// Prefix rows copied up to through row (mid-turn shorter tail) preserving
	// ids/positions/meta/text/timestamps/revisions.
	branchState := env.state(branch.ID, 50)
	if len(branchState.Rows) != 4 {
		t.Fatalf("branch rows = %d, want 4", len(branchState.Rows))
	}
	wantPrefix := []Row{g, u1, a1, p1}
	for i, w := range wantPrefix {
		got := branchState.Rows[i]
		if got.ID != w.ID || got.Position != w.Position || got.Role != w.Role || got.Author != w.Author ||
			got.MemberID != w.MemberID || got.Text != w.Text || got.Origin != w.Origin ||
			!reflect.DeepEqual(got.Meta, w.Meta) || got.CreatedAt != w.CreatedAt || got.UpdatedAt != w.UpdatedAt ||
			got.Revision != w.Revision {
			t.Errorf("branch row %d = %+v, want %+v", i, got, w)
		}
		if got.Parent != w.Parent || got.TurnOrdinal != w.TurnOrdinal {
			t.Errorf("branch row %d derived = %s/%d, want %s/%d", i, got.Parent, got.TurnOrdinal, w.Parent, w.TurnOrdinal)
		}
	}
	// FTS rebuilt for copied rows and suffix excluded.
	if hits, _ := env.mgr.SearchChat(ctx, branch.ID, "a1", 0); len(hits) != 1 || hits[0].Row.ID != a1.ID {
		t.Fatalf("branch FTS a1 = %+v", hits)
	}
	if hits, _ := env.mgr.SearchChat(ctx, branch.ID, "suffix", 0); len(hits) != 0 {
		t.Fatalf("branch FTS contains uncopied suffix: %+v", hits)
	}

	// Settings copied verbatim.
	branchSettings, err := env.mgr.GetSettings(ctx, branch.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(branchSettings, srcSettingsBefore) {
		t.Fatalf("branch settings = %+v, want %+v", branchSettings, srcSettingsBefore)
	}
	// Lorebooks/entries/starred copied preserving ids/revisions/spec.
	branchBooks, _ := env.mgr.ListLorebooks(ctx, branch.ID)
	if !reflect.DeepEqual(branchBooks, srcBooksBefore) {
		t.Fatalf("branch books = %+v, want %+v", branchBooks, srcBooksBefore)
	}
	for _, b := range srcBooksBefore {
		_, srcEntries, _ := env.mgr.GetLorebook(ctx, src.ID, b.ID)
		_, dstEntries, err := env.mgr.GetLorebook(ctx, branch.ID, b.ID)
		if err != nil || !reflect.DeepEqual(dstEntries, srcEntries) {
			t.Fatalf("branch book %s entries = %+v, err %v; want %+v", b.Name, dstEntries, err, srcEntries)
		}
	}
	branchNotes, _ := env.mgr.ListStarred(ctx, branch.ID)
	if !reflect.DeepEqual(branchNotes, srcNotesBefore) {
		t.Fatalf("branch notes = %+v, want %+v", branchNotes, srcNotesBefore)
	}
	_ = attach

	// Source untouched.
	if got := env.rows(src.ID); !reflect.DeepEqual(got, srcRowsBefore) {
		t.Fatalf("branch mutated source rows")
	}
	afterSettings, _ := env.mgr.GetSettings(ctx, src.ID)
	if !reflect.DeepEqual(afterSettings, srcSettingsBefore) {
		t.Fatalf("branch mutated source settings")
	}
	afterNotes, _ := env.mgr.ListStarred(ctx, src.ID)
	if !reflect.DeepEqual(afterNotes, srcNotesBefore) {
		t.Fatalf("branch mutated source starred notes")
	}
}

func TestBranchValidationGuardsAndHookFailureCleanup(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	src := env.createChat(CreateInput{Name: "Src"})
	u := env.appendRow(src.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})

	if _, err := env.mgr.Branch(ctx, src.ID, a.ID, "  "); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank branch name err = %v", err)
	}
	if _, err := env.mgr.Branch(ctx, src.ID, "", "Name"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank through err = %v", err)
	}
	if _, err := env.mgr.Branch(ctx, src.ID, "missing", "Name"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing through err = %v", err)
	}
	if _, err := env.mgr.Branch(ctx, "missing", a.ID, "Name"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing source err = %v", err)
	}
	// Missing source DB file is NotFound.
	ghost := env.createChat(CreateInput{Name: "Ghost"})
	if err := env.store.Delete(ctx, ghost.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.Branch(ctx, ghost.ID, "x", "Name"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing source file err = %v", err)
	}

	// Source live-action guard refuses branch with 409 naming action/job.
	if err := env.mgr.BeginLiveAction(ctx, src.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.Branch(ctx, src.ID, a.ID, "Blocked"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("branch under live action err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["action_id"] != "act1" || ae.Details["job_id"] != "job1" {
			t.Fatalf("branch guard details = %#v", ae.Details)
		}
	}
	env.mgr.ReleaseLiveAction(src.ID, "act1")

	// Failing clone hook rolls back destination DB and cleans up files/registry.
	env.mgr.hooks.CloneChat = append(env.mgr.hooks.CloneChat, func(ctx context.Context, srcTx, dstTx storage.Tx) error {
		var n int
		if err := dstTx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return errString("clone saw empty destination")
		}
		return errString("clone hook failed")
	})
	beforeChats, _ := env.mgr.List(ctx)
	beforeFiles := len(env.chatFiles())
	if _, err := env.mgr.Branch(ctx, src.ID, a.ID, "Failing"); err == nil {
		t.Fatal("Branch with failing clone hook = nil, want error")
	}
	afterChats, _ := env.mgr.List(ctx)
	if len(afterChats) != len(beforeChats) {
		t.Fatalf("failed branch left registry rows: %d -> %d", len(beforeChats), len(afterChats))
	}
	if got := len(env.chatFiles()); got != beforeFiles {
		t.Fatalf("failed branch left chat files: %d -> %d", beforeFiles, got)
	}
	// Removing failing hook allows branch to succeed.
	env.mgr.hooks.CloneChat = nil
	branch, err := env.mgr.Branch(ctx, src.ID, a.ID, "Good")
	if err != nil {
		t.Fatalf("Branch after hook removal: %v", err)
	}
	if branch.ID == src.ID {
		t.Fatal("branch reused source id")
	}
	rows := env.rows(branch.ID)
	if len(rows) != 2 || rows[0].ID != u.ID || rows[1].ID != a.ID {
		t.Fatalf("branch through assistant rows = %v", rowIDs(rows))
	}
}

func TestBranchHookOrderAndInputs(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	src := env.createChat(CreateInput{Name: "Src"})
	u := env.appendRow(src.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	env.appendRow(src.ID, RowInput{Role: "assistant", Text: "suffix", Position: posPtr(2000), Meta: RowMeta{Phase: "reply"}})

	var events []string
	var branchTx BranchHookTx
	var info BranchHookInfo
	env.mgr.hooks.CloneChat = append(env.mgr.hooks.CloneChat, func(ctx context.Context, srcTx, dstTx storage.Tx) error {
		events = append(events, "clone")
		return nil
	})
	env.mgr.hooks.BranchChat = append(env.mgr.hooks.BranchChat,
		func(ctx context.Context, in BranchHookTx) error {
			events = append(events, "branch-1")
			branchTx = in
			var settingsCount, dstRows int
			if err := in.SourceTx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_settings WHERE id = 1`).Scan(&settingsCount); err != nil {
				return err
			}
			if settingsCount != 1 {
				return errString("branch hook source tx missing settings")
			}
			if err := in.DestTx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&dstRows); err != nil {
				return err
			}
			if dstRows != 2 || dstRows != len(in.CopiedRowIDs) {
				return errString("branch hook dest tx saw wrong rows")
			}
			return nil
		},
		func(ctx context.Context, in BranchHookTx) error {
			events = append(events, "branch-2")
			return nil
		},
	)
	env.mgr.hooks.AfterBranch = append(env.mgr.hooks.AfterBranch,
		func(ctx context.Context, in BranchHookInfo) error {
			events = append(events, "after-1")
			info = in
			return nil
		},
		func(ctx context.Context, in BranchHookInfo) error {
			events = append(events, "after-2")
			return nil
		},
	)
	env.mgr.hooks.RollbackBranch = append(env.mgr.hooks.RollbackBranch, func(ctx context.Context, in BranchHookInfo) {
		events = append(events, "rollback")
	})

	branch, err := env.mgr.Branch(ctx, src.ID, a.ID, "Branched")
	if err != nil {
		t.Fatalf("Branch: %v", err)
	}
	wantEvents := []string{"clone", "branch-1", "branch-2", "after-1", "after-2"}
	if !reflect.DeepEqual(events, wantEvents) {
		t.Fatalf("branch hook order = %v, want %v", events, wantEvents)
	}
	wantIDs := []string{u.ID, a.ID}
	if branchTx.SourceChatID != src.ID || branchTx.DestChatID != branch.ID ||
		branchTx.ThroughRowID != a.ID || branchTx.ThroughPosition != 1000 ||
		!reflect.DeepEqual(branchTx.CopiedRowIDs, wantIDs) ||
		branchTx.SourceTx == nil || branchTx.DestTx == nil {
		t.Fatalf("BranchChat input = %+v", branchTx)
	}
	if info.SourceChatID != src.ID || info.DestChatID != branch.ID ||
		info.ThroughRowID != a.ID || info.ThroughPosition != 1000 ||
		!reflect.DeepEqual(info.CopiedRowIDs, wantIDs) {
		t.Fatalf("AfterBranch info = %+v", info)
	}
	rows := env.rows(branch.ID)
	if len(rows) != 2 || rows[0].ID != u.ID || rows[1].ID != a.ID {
		t.Fatalf("branch rows = %v", rowIDs(rows))
	}
}

func TestBranchRollbackHooksOnFailure(t *testing.T) {
	ctx := context.Background()

	t.Run("branch chat hook failure", func(t *testing.T) {
		env := newChatEnv(t)
		src := env.createChat(CreateInput{Name: "Src"})
		u := env.appendRow(src.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		a := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})

		var calls []string
		var rollbackInfo BranchHookInfo
		afterCalled := false
		env.mgr.hooks.BranchChat = append(env.mgr.hooks.BranchChat, func(ctx context.Context, in BranchHookTx) error {
			calls = append(calls, "branch")
			return errString("branch chat hook failed")
		})
		env.mgr.hooks.AfterBranch = append(env.mgr.hooks.AfterBranch, func(ctx context.Context, in BranchHookInfo) error {
			afterCalled = true
			return nil
		})
		env.mgr.hooks.RollbackBranch = append(env.mgr.hooks.RollbackBranch,
			func(ctx context.Context, in BranchHookInfo) {
				if ctx.Err() != nil {
					t.Errorf("rollback context canceled: %v", ctx.Err())
				}
				calls = append(calls, "rollback-1")
				rollbackInfo = in
			},
			func(ctx context.Context, in BranchHookInfo) {
				calls = append(calls, "rollback-2")
			},
		)
		beforeChats, _ := env.mgr.List(ctx)
		beforeFiles := len(env.chatFiles())
		_, err := env.mgr.Branch(ctx, src.ID, a.ID, "Fail")
		if err == nil || err.Error() != "branch chat hook failed" {
			t.Fatalf("Branch with failing BranchChat = %v, want hook error", err)
		}
		if afterCalled {
			t.Fatal("AfterBranch ran after copy transaction failure")
		}
		if !reflect.DeepEqual(calls, []string{"branch", "rollback-1", "rollback-2"}) {
			t.Fatalf("rollback hook calls = %v", calls)
		}
		if rollbackInfo.SourceChatID != src.ID || rollbackInfo.DestChatID == "" ||
			rollbackInfo.DestChatID == src.ID || rollbackInfo.ThroughRowID != a.ID ||
			rollbackInfo.ThroughPosition != 1000 ||
			!reflect.DeepEqual(rollbackInfo.CopiedRowIDs, []string{u.ID, a.ID}) {
			t.Fatalf("rollback info = %+v", rollbackInfo)
		}
		afterChats, _ := env.mgr.List(ctx)
		if len(afterChats) != len(beforeChats) {
			t.Fatalf("failed branch left registry rows: %d -> %d", len(beforeChats), len(afterChats))
		}
		if got := len(env.chatFiles()); got != beforeFiles {
			t.Fatalf("failed branch left files: %d -> %d", beforeFiles, got)
		}
	})

	t.Run("after branch hook failure", func(t *testing.T) {
		env := newChatEnv(t)
		src := env.createChat(CreateInput{Name: "Src"})
		a := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a"})

		var events []string
		env.mgr.hooks.AfterBranch = append(env.mgr.hooks.AfterBranch, func(ctx context.Context, in BranchHookInfo) error {
			events = append(events, "after")
			if _, err := env.mgr.GetSettings(ctx, src.ID); err != nil {
				t.Errorf("source session held during AfterBranch: %v", err)
			}
			return errString("after branch failed")
		})
		env.mgr.hooks.RollbackBranch = append(env.mgr.hooks.RollbackBranch, func(ctx context.Context, in BranchHookInfo) {
			if ctx.Err() != nil {
				t.Errorf("rollback context canceled: %v", ctx.Err())
			}
			events = append(events, "rollback")
		})
		beforeFiles := len(env.chatFiles())
		_, err := env.mgr.Branch(ctx, src.ID, a.ID, "FailAfter")
		if err == nil || err.Error() != "after branch failed" {
			t.Fatalf("Branch with failing AfterBranch = %v, want hook error", err)
		}
		if !reflect.DeepEqual(events, []string{"after", "rollback"}) {
			t.Fatalf("after/rollback events = %v", events)
		}
		if got := len(env.chatFiles()); got != beforeFiles {
			t.Fatalf("AfterBranch failure left files: %d -> %d", beforeFiles, got)
		}
		list, _ := env.mgr.List(ctx)
		if len(list) != 1 {
			t.Fatalf("AfterBranch failure left registry rows: %+v", list)
		}
	})

	t.Run("profile insert failure runs rollback", func(t *testing.T) {
		env := newChatEnv(t)
		src := env.createChat(CreateInput{Name: "Src"})
		a := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a"})
		var events []string
		env.mgr.hooks.AfterBranch = append(env.mgr.hooks.AfterBranch, func(ctx context.Context, in BranchHookInfo) error {
			events = append(events, "after")
			if err := env.profile.Close(); err != nil {
				return err
			}
			return nil
		})
		env.mgr.hooks.RollbackBranch = append(env.mgr.hooks.RollbackBranch, func(ctx context.Context, in BranchHookInfo) {
			events = append(events, "rollback")
		})
		if _, err := env.mgr.Branch(ctx, src.ID, a.ID, "Orphan"); err == nil {
			t.Fatal("Branch with closed profile DB = nil, want error")
		}
		if !reflect.DeepEqual(events, []string{"after", "rollback"}) {
			t.Fatalf("profile insert failure events = %v", events)
		}
	})
}

func TestBranchProfileInsertFailureCleansUpDestination(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	src := env.createChat(CreateInput{Name: "Src"})
	a := env.appendRow(src.ID, RowInput{Role: "assistant", Text: "a"})
	before := len(env.chatFiles())
	if err := env.profile.Close(); err != nil {
		t.Fatalf("close profile db: %v", err)
	}
	if _, err := env.mgr.Branch(ctx, src.ID, a.ID, "Orphan"); err == nil {
		t.Fatal("Branch with closed profile DB = nil, want error")
	}
	if got := len(env.chatFiles()); got != before {
		t.Fatalf("branch profile insert failure left files: %d -> %d", before, got)
	}
}
