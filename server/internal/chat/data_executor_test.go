package chat

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func dataInvocation(chatID string) commands.Invocation {
	return commands.Invocation{Meta: commands.RequestMeta{ChatID: chatID}}
}

func summaryCmd(turn commands.RowSelector, value string) commands.DataCommand {
	return commands.DataCommand{
		Scope:    commands.ScopeChat,
		Target:   "turn",
		Selector: turn,
		Field:    "summary",
		HasField: true,
		Value:    value,
	}
}

func TestExecuteDataSummaryUpdatesRowAndPublishes(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Data"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "user row"})
	target := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "reply text", Meta: RowMeta{Phase: "reply"}})
	env.clock.Advance(time.Second)
	ch, unsub := env.subscribeChanges()
	defer unsub()

	res, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{TurnID: target.ID}, "short summary"), dataInvocation(created.ID))
	if err != nil {
		t.Fatalf("ExecuteData summary: %v", err)
	}
	if res.Kind != commands.ResultSummaryWrite || res.Message != "row summary updated" {
		t.Fatalf("result = %+v", res)
	}
	if res.Data["row_id"] != target.ID || res.Data["field"] != "summary" {
		t.Fatalf("result data = %+v", res.Data)
	}
	row := env.chatRowInDB(created.ID, target.ID)
	if row.Summary != "short summary" || row.Text != "reply text" ||
		row.Revision != target.Revision+1 || row.UpdatedAt != env.nowMs() {
		t.Fatalf("updated row = %+v", row)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeSummary ||
		changes[0].ChatID != created.ID || changes[0].OldestTouched != target.ID ||
		changes[0].RefID != target.ID {
		t.Fatalf("changes = %+v", changes)
	}

	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{TurnID: "missing-row"}, "x"), dataInvocation(created.ID)); err == nil {
		t.Fatal("missing row summary = nil error")
	} else {
		ae := mustAppErr(t, err, apperr.CodeNotFound)
		if ae.Message != "turn not found" {
			t.Fatalf("missing row message = %q, want turn not found", ae.Message)
		}
	}
}

// The shipped preplan writes a summary onto every reply right after it commits;
// earlier variants must stay selectable.
func TestVariantSelectionSurvivesSummaryWrite(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Variants"})
	row := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "two", Meta: RowMeta{Phase: "reply"}})
	if _, err := env.mgr.BindStageRow(ctx, created.ID, "main", row.ID); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"one", "two"} {
		if _, err := env.mgr.AddStageCandidate(ctx, created.ID, "main", text); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{TurnID: row.ID}, "s"), dataInvocation(created.ID)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.SelectStageCandidate(ctx, created.ID, "main", 0); err != nil {
		t.Fatal(err)
	}
	if err := env.mgr.FlushSelections(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	if got := env.chatRowInDB(created.ID, row.ID); got.Text != "one" || got.Summary != "" {
		t.Fatalf("selected row = %+v", got)
	}
}

func TestExecuteDataLastReplySelectorsByOwner(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "LastReply"})
	env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "1", Origin: "greeting", Meta: RowMeta{Phase: "greeting"}, Text: "greeting",
	})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "user one"})
	env.appendRow(created.ID, RowInput{Role: "assistant", Text: "main reply", Meta: RowMeta{Phase: "reply"}})
	env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "1", Origin: "party", Meta: RowMeta{Phase: "party"}, Text: "party reply 1",
	})
	env.appendRow(created.ID, RowInput{
		Role: "assistant", Origin: "universe", Meta: RowMeta{Phase: "universe"}, Text: "universe reply 1",
	})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "user two"})
	member2 := env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "2", Origin: "party", Meta: RowMeta{Phase: "party"}, Text: "member 2 reply",
	})
	universeNewest := env.appendRow(created.ID, RowInput{
		Role: "assistant", Origin: "universe", Meta: RowMeta{Phase: "universe"}, Text: "universe reply 2",
	})
	member1Newest := env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "1", Origin: "party", Meta: RowMeta{Phase: "party"}, Text: "party reply 2",
	})
	// A newer greeting row with a member id must still be ignored by lastreply.
	env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "7", Origin: "greeting", Meta: RowMeta{Phase: "greeting"}, Text: "late greeting",
	})

	cases := []struct {
		name   string
		sel    commands.RowSelector
		entry  string
		value  string
		wantID string
	}{
		{"universe", commands.RowSelector{NewestReply: true, Owner: "universe"}, "", "uni summary", universeNewest.ID},
		{"party", commands.RowSelector{NewestReply: true, Owner: "party"}, "", "party summary", member1Newest.ID},
		{"member", commands.RowSelector{NewestReply: true, Owner: "2"}, "", "member summary", member2.ID},
		{"member one", commands.RowSelector{NewestReply: true, Owner: "1"}, "", "member one summary", member1Newest.ID},
		{"entry fallback", commands.RowSelector{NewestReply: true}, "universe", "fallback summary", universeNewest.ID},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cmd := summaryCmd(tc.sel, tc.value)
			cmd.Entry = tc.entry
			res, err := env.mgr.ExecuteData(ctx, cmd, dataInvocation(created.ID))
			if err != nil {
				t.Fatalf("ExecuteData: %v", err)
			}
			if res.Kind != commands.ResultSummaryWrite || res.Data["row_id"] != tc.wantID {
				t.Fatalf("result = %+v, want row %q", res, tc.wantID)
			}
			if got := env.chatRowInDB(created.ID, tc.wantID); got.Summary != tc.value {
				t.Fatalf("row summary = %q, want %q", got.Summary, tc.value)
			}
		})
	}

	// Greeting rows are excluded even when they match the identity.
	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{NewestReply: true, Owner: "7"}, "nope"), dataInvocation(created.ID)); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("greeting owner err = %v, want not_found", err)
	}
	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{NewestReply: true, Owner: "99"}, "nope"), dataInvocation(created.ID)); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown owner err = %v, want not_found", err)
	}
	// A newer universe-origin reply still wins over older normal main replies.
	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{NewestReply: true, Owner: "universe"}, "latest"), dataInvocation(created.ID)); err != nil {
		t.Fatalf("universe summary: %v", err)
	}
	if got := env.chatRowInDB(created.ID, universeNewest.ID); got.Summary != "latest" {
		t.Fatalf("universe summary = %q, want latest", got.Summary)
	}
}

func TestExecuteDataUniverseOwnerMatchesMainReply(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()

	// No universe-origin rows: the newest normal main reply is selected.
	onlyMain := env.createChat(CreateInput{Name: "UniverseMainOnly"})
	env.appendRow(onlyMain.ID, RowInput{
		Role: "assistant", MemberID: "1", Origin: "greeting", Meta: RowMeta{Phase: "greeting"}, Text: "greeting",
	})
	env.appendRow(onlyMain.ID, RowInput{Role: "user", Text: "user one"})
	mainReply := env.appendRow(onlyMain.ID, RowInput{Role: "assistant", Text: "main reply", Meta: RowMeta{Phase: "reply"}})
	res, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{NewestReply: true, Owner: "universe"}, "main summary"), dataInvocation(onlyMain.ID))
	if err != nil {
		t.Fatalf("ExecuteData main reply: %v", err)
	}
	if res.Data["row_id"] != mainReply.ID {
		t.Fatalf("selected row = %v, want main reply %q", res.Data["row_id"], mainReply.ID)
	}
	if got := env.chatRowInDB(onlyMain.ID, mainReply.ID); got.Summary != "main summary" {
		t.Fatalf("main summary = %q, want main summary", got.Summary)
	}

	// Older universe row plus newer normal main reply: newest main reply wins.
	mixed := env.createChat(CreateInput{Name: "UniverseMainNewer"})
	env.appendRow(mixed.ID, RowInput{Role: "user", Text: "u1"})
	oldUniverse := env.appendRow(mixed.ID, RowInput{
		Role: "assistant", Origin: "universe", Meta: RowMeta{Phase: "universe"}, Text: "old universe",
	})
	env.appendRow(mixed.ID, RowInput{Role: "user", Text: "u2"})
	newMain := env.appendRow(mixed.ID, RowInput{Role: "assistant", Text: "new main", Meta: RowMeta{Phase: "reply"}})
	res, err = env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{NewestReply: true, Owner: "universe"}, "newest main"), dataInvocation(mixed.ID))
	if err != nil {
		t.Fatalf("ExecuteData mixed: %v", err)
	}
	if res.Data["row_id"] != newMain.ID {
		t.Fatalf("mixed selected row = %v, want newest main reply %q", res.Data["row_id"], newMain.ID)
	}
	if got := env.chatRowInDB(mixed.ID, oldUniverse.ID); got.Summary != "" {
		t.Fatalf("older universe row summary = %q, want untouched", got.Summary)
	}
	if got := env.chatRowInDB(mixed.ID, newMain.ID); got.Summary != "newest main" {
		t.Fatalf("newest main summary = %q, want newest main", got.Summary)
	}
}

func TestExecuteDataBackRoleOriginOwnerAndTurnFilters(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Filters"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "u1"})
	normal1 := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "normal1", Meta: RowMeta{Phase: "reply"}})
	party7 := env.appendRow(created.ID, RowInput{
		Role: "assistant", MemberID: "7", Origin: "party", Meta: RowMeta{Phase: "party"}, Text: "party7",
	})
	universeRow := env.appendRow(created.ID, RowInput{
		Role: "assistant", Origin: "universe", Meta: RowMeta{Phase: "universe"}, Text: "universe",
	})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "u2"})
	normal2 := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "normal2", Meta: RowMeta{Phase: "reply"}})

	back0 := intPtr(0)
	back1 := intPtr(1)
	back2 := intPtr(2)

	cases := []struct {
		name    string
		sel     commands.RowSelector
		value   string
		wantID  string
		wantErr apperr.Code
	}{
		{"newest assistant", commands.RowSelector{Back: back0, Role: "assistant"}, "b0a", normal2.ID, ""},
		{"second assistant", commands.RowSelector{Back: back1, Role: "assistant"}, "b1a", universeRow.ID, ""},
		{"third assistant", commands.RowSelector{Back: back2, Role: "assistant"}, "b2a", party7.ID, ""},
		{"newest normal origin", commands.RowSelector{Back: back0, Origin: "normal"}, "o0", normal2.ID, ""},
		{"second normal origin", commands.RowSelector{Back: back1, Role: "assistant", Origin: "normal"}, "o1", normal1.ID, ""},
		{"member owner", commands.RowSelector{Back: back0, Owner: "7"}, "owner7", party7.ID, ""},
		{"universe owner main reply", commands.RowSelector{Back: back0, Owner: "universe"}, "ownerUni", normal2.ID, ""},
		{"universe owner origin filter", commands.RowSelector{Back: back0, Owner: "universe", Origin: "universe"}, "ownerUniOrigin", universeRow.ID, ""},
		{"party owner role assistant", commands.RowSelector{Back: back0, Owner: "party", Role: "assistant"}, "ownerParty", party7.ID, ""},
		{"out of range", commands.RowSelector{Back: intPtr(5), Role: "assistant"}, "range", "", apperr.CodeNotFound},
		{"turn with matching filters", commands.RowSelector{TurnID: party7.ID, Role: "assistant", Origin: "party", Owner: "7"}, "turn-ok", party7.ID, ""},
		{"turn role mismatch", commands.RowSelector{TurnID: party7.ID, Role: "user"}, "turn-role", "", apperr.CodeNotFound},
		{"turn origin mismatch", commands.RowSelector{TurnID: party7.ID, Origin: "normal"}, "turn-origin", "", apperr.CodeNotFound},
		{"turn owner mismatch", commands.RowSelector{TurnID: party7.ID, Owner: "8"}, "turn-owner", "", apperr.CodeNotFound},
		{"turn missing", commands.RowSelector{TurnID: "nope"}, "turn-missing", "", apperr.CodeNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := env.mgr.ExecuteData(ctx, summaryCmd(tc.sel, tc.value), dataInvocation(created.ID))
			if tc.wantErr != "" {
				mustAppErr(t, err, tc.wantErr)
				return
			}
			if err != nil {
				t.Fatalf("ExecuteData: %v", err)
			}
			rowID, _ := res.Data["row_id"].(string)
			if rowID != tc.wantID {
				t.Fatalf("selected row = %q, want %q", rowID, tc.wantID)
			}
			if got := env.chatRowInDB(created.ID, tc.wantID); got.Summary != tc.value {
				t.Fatalf("summary = %q, want %q", got.Summary, tc.value)
			}
		})
	}
}

func TestExecuteDataValidationErrors(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Validate"})
	row := env.appendRow(created.ID, RowInput{Role: "user", Text: "hi"})
	validSel := commands.RowSelector{TurnID: row.ID}
	validCmd := func() commands.DataCommand {
		return commands.DataCommand{
			Scope: commands.ScopeChat, Target: "turn", Selector: validSel,
			Field: "summary", HasField: true, Value: "x",
		}
	}
	cases := []struct {
		name    string
		cmd     func() commands.DataCommand
		chatID  string
		wantErr apperr.Code
	}{
		{"scope app", func() commands.DataCommand { c := validCmd(); c.Scope = commands.ScopeApp; return c }, created.ID, apperr.CodeValidation},
		{"scope empty", func() commands.DataCommand { c := validCmd(); c.Scope = ""; return c }, created.ID, apperr.CodeValidation},
		{"target row", func() commands.DataCommand { c := validCmd(); c.Target = "row"; return c }, created.ID, apperr.CodeValidation},
		{"hasField false", func() commands.DataCommand { c := validCmd(); c.HasField = false; return c }, created.ID, apperr.CodeValidation},
		{"field empty", func() commands.DataCommand { c := validCmd(); c.Field = ""; return c }, created.ID, apperr.CodeValidation},
		{"field unknown", func() commands.DataCommand { c := validCmd(); c.Field = "text"; return c }, created.ID, apperr.CodeValidation},
		{"missing chat id", validCmd, "   ", apperr.CodeValidation},
		{"no selector", func() commands.DataCommand { c := validCmd(); c.Selector = commands.RowSelector{}; return c }, created.ID, apperr.CodeValidation},
		{"newestreply no owner", func() commands.DataCommand {
			c := validCmd()
			c.Selector = commands.RowSelector{NewestReply: true}
			return c
		}, created.ID, apperr.CodeValidation},
		{"negative back", func() commands.DataCommand {
			c := validCmd()
			c.Selector = commands.RowSelector{Back: intPtr(-1)}
			return c
		}, created.ID, apperr.CodeValidation},
		{"unknown chat", validCmd, "unknown-chat", apperr.CodeNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := env.mgr.ExecuteData(ctx, tc.cmd(), dataInvocation(tc.chatID))
			mustAppErr(t, err, tc.wantErr)
		})
	}
}

func TestExecuteDataLiveGuardOwnerBypassAndSelectionFlush(t *testing.T) {
	env := newChatEnvWithDebounce(t, 5*time.Second)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Guards"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "original", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	rowCmd := summaryCmd(commands.RowSelector{TurnID: a.ID}, "summary text")
	compressedCmd := commands.DataCommand{
		Scope: commands.ScopeChat, Target: "turn", Selector: commands.RowSelector{TurnID: a.ID},
		Field: "compressed_text", HasField: true, Value: "compressed text",
	}
	if err := env.mgr.BeginLiveAction(ctx, created.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
		t.Fatalf("BeginLiveAction: %v", err)
	}
	for _, tc := range []struct {
		name string
		cmd  commands.DataCommand
	}{
		{"summary", rowCmd},
		{"compressed", compressedCmd},
	} {
		_, err := env.mgr.ExecuteData(ctx, tc.cmd, dataInvocation(created.ID))
		ae := mustAppErr(t, err, apperr.CodeConflict)
		if ae.Details["action_id"] != "act1" || ae.Details["job_id"] != "job1" || ae.Details["kind"] != "reply" {
			t.Fatalf("%s live conflict details = %#v", tc.name, ae.Details)
		}
	}
	if got := env.chatRowInDB(created.ID, a.ID); got.Summary != "" || got.CompressedText != "" || got.Revision != a.Revision {
		t.Fatalf("guarded data commands mutated row: %+v", got)
	}
	if env.leaseExists(created.ID, a.ID) {
		t.Fatal("guarded compressed command created lease")
	}

	// Owner context bypass permits the owning action's command.
	owner := WithActionOwner(ctx, "act1")
	if _, err := env.mgr.ExecuteData(owner, rowCmd, dataInvocation(created.ID)); err != nil {
		t.Fatalf("owner ExecuteData summary: %v", err)
	}
	if got := env.chatRowInDB(created.ID, a.ID); got.Summary != "summary text" || got.Revision != a.Revision+1 {
		t.Fatalf("owner summary row = %+v", got)
	}
	env.mgr.ReleaseLiveAction(created.ID, "act1")

	// Pending selection flushes before the data command selects its row.
	if _, err := env.mgr.BindStageRow(ctx, created.ID, "main", a.ID); err != nil {
		t.Fatalf("BindStageRow: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, created.ID, "main", "flushed text"); err != nil {
		t.Fatalf("AddStageCandidate: %v", err)
	}
	if _, err := env.mgr.SelectCandidate(ctx, created.ID, "main", 0); err != nil {
		t.Fatalf("SelectCandidate: %v", err)
	}
	res, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{TurnID: a.ID}, "after flush summary"), dataInvocation(created.ID))
	if err != nil {
		t.Fatalf("ExecuteData with dirty selection: %v", err)
	}
	if res.Data["row_id"] != a.ID {
		t.Fatalf("selected row = %v, want %q", res.Data["row_id"], a.ID)
	}
	got := env.chatRowInDB(created.ID, a.ID)
	if got.Text != "flushed text" || got.Summary != "after flush summary" || got.Revision != a.Revision+3 {
		t.Fatalf("row after flush+summary = %+v, want text flushed, revision %d", got, a.Revision+3)
	}
	stage, ok := env.mgr.StageState(created.ID, "main")
	if !ok || stage.Dirty || stage.RowRevision != a.Revision+2 {
		t.Fatalf("stage after command flush = %+v ok=%v", stage, ok)
	}
}

func TestExecuteDataSummaryPreservesCompressionAndFTSAndHelperConflicts(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Summary"})
	target := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "searchable original", Meta: RowMeta{Phase: "reply"}})
	env.seedRowCompression(created.ID, target.ID, "old summary", "old compressed", "old model", env.nowMs()+100000)

	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{TurnID: target.ID}, "new summary"), dataInvocation(created.ID)); err != nil {
		t.Fatalf("ExecuteData summary: %v", err)
	}
	row := env.chatRowInDB(created.ID, target.ID)
	if row.Summary != "new summary" || row.Text != "searchable original" ||
		row.CompressedText != "old compressed" || row.CompressedModel != "old model" || row.CompressedAt == 0 ||
		row.Revision != target.Revision+1 {
		t.Fatalf("summary update changed other columns: %+v", row)
	}
	if !env.leaseExists(created.ID, target.ID) {
		t.Fatal("summary update revoked compression lease")
	}
	if hits, _ := env.mgr.SearchChat(ctx, created.ID, "searchable", 0); len(hits) != 1 || hits[0].Row.ID != target.ID {
		t.Fatalf("summary update broke FTS: %+v", hits)
	}

	// Helper CAS conflict returns current row; missing row returns turn not found.
	sess, err := env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	casErr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, herr := env.mgr.editRowSummaryTx(ctx, tx, target.ID, target.Revision, "stale", env.nowMs())
		return herr
	})
	sess.Release()
	if !apperr.Is(casErr, apperr.CodeConflict) {
		t.Fatalf("editRowSummaryTx stale err = %v, want conflict", casErr)
	}
	ae, _ := apperr.From(casErr)
	cur, ok := ae.Details["current"].(Row)
	if !ok || cur.ID != target.ID || cur.Revision != row.Revision || cur.Summary != "new summary" {
		t.Fatalf("summary conflict current = %#v", ae.Details["current"])
	}
	sess, err = env.store.Acquire(ctx, created.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	missingErr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, herr := env.mgr.editRowSummaryTx(ctx, tx, "missing-row", 1, "x", env.nowMs())
		return herr
	})
	sess.Release()
	if !apperr.Is(missingErr, apperr.CodeNotFound) {
		t.Fatalf("editRowSummaryTx missing err = %v, want not_found", missingErr)
	}
	if ae, _ := apperr.From(missingErr); ae.Message != "turn not found" {
		t.Fatalf("editRowSummaryTx missing message = %q", ae.Message)
	}
}

func TestExecuteDataCompressedTextSuccessAndNoOps(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Compress"})
	env.appendRow(created.ID, RowInput{Role: "user", Text: "user row"})
	target := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "reply text", Meta: RowMeta{Phase: "reply"}})
	env.clock.Advance(time.Second)
	ch, unsub := env.subscribeChanges()
	defer unsub()

	cmd := commands.DataCommand{
		Scope: commands.ScopeChat, Target: "turn", Selector: commands.RowSelector{TurnID: target.ID},
		Field: "compressed_text", HasField: true, Value: "tiny summary",
	}
	res, err := env.mgr.ExecuteData(ctx, cmd, dataInvocation(created.ID))
	if err != nil {
		t.Fatalf("ExecuteData compressed_text: %v", err)
	}
	if res.Kind != commands.ResultRowChange || res.Message != "row compressed text updated" {
		t.Fatalf("result = %+v", res)
	}
	if res.Data["row_id"] != target.ID || res.Data["field"] != "compressed_text" || res.Data["written"] != true {
		t.Fatalf("result data = %+v", res.Data)
	}
	row := env.chatRowInDB(created.ID, target.ID)
	if row.CompressedText != "tiny summary" || row.CompressedAt != env.nowMs() ||
		row.CompressedModel != "" || row.UpdatedAt != env.nowMs() || row.Revision != target.Revision+1 {
		t.Fatalf("compressed row = %+v", row)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeCompression ||
		changes[0].ChatID != created.ID || changes[0].OldestTouched != target.ID ||
		changes[0].RefID != target.ID {
		t.Fatalf("changes = %+v", changes)
	}

	// Already compressed: toast written:false, no mutation, no publish.
	if res, err := env.mgr.ExecuteData(ctx, cmd, dataInvocation(created.ID)); err != nil {
		t.Fatalf("ExecuteData already compressed: %v", err)
	} else if res.Kind != commands.ResultToast || res.Message != "compressed text not written (stale, already compressed, or leased)" ||
		res.Data["written"] != false || res.Data["row_id"] != target.ID {
		t.Fatalf("already compressed result = %+v", res)
	}
	if after := env.chatRowInDB(created.ID, target.ID); after.Revision != row.Revision || after.CompressedText != "tiny summary" {
		t.Fatalf("already compressed mutated row: %+v", after)
	}
	if chg := drainChanges(ch); len(chg) != 0 {
		t.Fatalf("already compressed published %+v", chg)
	}

	// Active lease without token: toast written:false, no mutation, no publish.
	leased := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "leased text", Meta: RowMeta{Phase: "reply"}})
	drainChanges(ch)
	env.seedRowCompression(created.ID, leased.ID, "", "", "", env.nowMs()+100000)
	leasedCmd := commands.DataCommand{
		Scope: commands.ScopeChat, Target: "turn", Selector: commands.RowSelector{TurnID: leased.ID},
		Field: "compressed_text", HasField: true, Value: "should not write",
	}
	if res, err := env.mgr.ExecuteData(ctx, leasedCmd, dataInvocation(created.ID)); err != nil {
		t.Fatalf("ExecuteData leased: %v", err)
	} else if res.Kind != commands.ResultToast || res.Data["written"] != false {
		t.Fatalf("leased result = %+v", res)
	}
	if after := env.chatRowInDB(created.ID, leased.ID); after.CompressedText != "" {
		t.Fatalf("leased row compressed_text = %q, want empty", after.CompressedText)
	}
	if chg := drainChanges(ch); len(chg) != 0 {
		t.Fatalf("leased published %+v", chg)
	}

	// compress validation errors propagate (empty text).
	emptyCmd := cmd
	emptyCmd.Value = ""
	if _, err := env.mgr.ExecuteData(ctx, emptyCmd, dataInvocation(created.ID)); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty compressed value err = %v, want validation", err)
	}
}

func TestExecuteDataNeverTargetsUncommittedOverlayTail(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	created := env.createChat(CreateInput{Name: "Overlay"})
	committed := env.appendRow(created.ID, RowInput{Role: "assistant", Text: "committed text", Meta: RowMeta{Phase: "reply"}})
	if _, err := env.mgr.ReserveStage(ctx, created.ID, "main", 900000); err != nil {
		t.Fatalf("ReserveStage: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, created.ID, "main", "provisional candidate"); err != nil {
		t.Fatalf("AddStageCandidate: %v", err)
	}
	res, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{Back: intPtr(0), Role: "assistant"}, "committed summary"), dataInvocation(created.ID))
	if err != nil {
		t.Fatalf("ExecuteData with overlay: %v", err)
	}
	if res.Data["row_id"] != committed.ID {
		t.Fatalf("selected row = %v, want committed %q", res.Data["row_id"], committed.ID)
	}
	if got := env.chatRowInDB(created.ID, committed.ID); got.Summary != "committed summary" {
		t.Fatalf("committed summary = %q", got.Summary)
	}
	rows := env.rows(created.ID)
	if len(rows) != 1 || rows[0].ID != committed.ID {
		t.Fatalf("rows after data command = %+v, want only committed row", rows)
	}
	stage, ok := env.mgr.StageState(created.ID, "main")
	if !ok || len(stage.Candidates) != 1 || stage.Candidates[0] != "provisional candidate" || stage.RowID != "" {
		t.Fatalf("overlay stage changed: %+v ok=%v", stage, ok)
	}

	// A chat with only an uncommitted overlay candidate has no committed rows
	// to target.
	empty := env.createChat(CreateInput{Name: "OverlayEmpty"})
	if _, err := env.mgr.ReserveStage(ctx, empty.ID, "main", 0); err != nil {
		t.Fatalf("ReserveStage empty: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, empty.ID, "main", "provisional only"); err != nil {
		t.Fatalf("AddStageCandidate empty: %v", err)
	}
	if _, err := env.mgr.ExecuteData(ctx, summaryCmd(commands.RowSelector{Back: intPtr(0)}, "nope"), dataInvocation(empty.ID)); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("overlay-only chat err = %v, want not_found", err)
	}
}
