package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
)

func containsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func TestRenderFinalRoleAppliesAcrossMain(t *testing.T) {
	blocks := []Block{
		{Source: SourceChatTurn, Role: "user", Text: "prompt"},
		{Source: SourceActionWriter, Role: "system", Text: "rule"},
		{Source: SourceFinalInstruction, Role: "user", Text: "final instruction"},
		{Source: SourceTransientTurn, Role: "user", Text: "main line"},
	}
	msgs := RenderMessages(blocks, RenderRules{FinalRole: "system"})
	if len(msgs) != 3 {
		t.Fatalf("messages = %d, want 3: %+v", len(msgs), msgs)
	}
	if msgs[0].Role != "user" || msgs[0].Content != "prompt" {
		t.Fatalf("prompt message = %+v", msgs[0])
	}
	if msgs[1].Role != "system" || !strings.Contains(msgs[1].Content, "final instruction") {
		t.Fatalf("final instruction role not applied across main: %+v", msgs[1])
	}
	if !strings.Contains(msgs[1].Content, "rule\n\nfinal instruction") {
		t.Fatalf("final instruction did not merge as system: %q", msgs[1].Content)
	}
	if msgs[2].Role != "user" || msgs[2].Content != "main line" {
		t.Fatalf("main message = %+v", msgs[2])
	}

	// Without a final instruction the trailing post instruction is rewritten
	// across the main too; the main block keeps its own role.
	postOnly := []Block{
		{Source: SourceCardPostInstruction, Role: "user", Text: "post rule"},
		{Source: SourceTransientTurn, Role: "user", Text: "main line"},
	}
	got := RenderMessages(postOnly, RenderRules{FinalRole: "system"})
	if len(got) != 2 || got[0].Role != "system" || got[1].Role != "user" || got[1].Content != "main line" {
		t.Fatalf("post-only final role = %+v", got)
	}
}

func TestBuildProfileReportsTrimOver(t *testing.T) {
	plan := ProfilePlan{
		Kind:       ProfileScene,
		Prefix:     []Block{{Source: SourceCardInstruction, Role: "system", Text: strings.Repeat("p", 50)}},
		MaxWindow:  10,
		TrimPrefix: 1,
	}
	payload := BuildProfile(plan, ProfileOptions{Count: runeTokenizer{}.Count})
	if !payload.OverWindow() {
		t.Fatal("TrimInfo.Over was discarded: OverWindow false")
	}
	if len(payload.Warnings) == 0 || !strings.Contains(strings.Join(payload.Warnings, " "), "exceed context window") {
		t.Fatalf("trim over warning missing: %v", payload.Warnings)
	}
}

func TestExplicitZeroBudgetSettings(t *testing.T) {
	configured := ResolveLoreSettings(LoreSettings{
		Percent: 25, TransientPercent: 0, AppendTokens: 0, AppendPercent: 0,
		Configured: true,
	})
	if configured.TransientPercent != 0 || configured.AppendTokens != 0 || configured.AppendPercent != 0 {
		t.Fatalf("configured explicit zeros rewritten: %+v", configured)
	}
	partial := ResolveLoreSettings(LoreSettings{Percent: 25})
	if partial.TransientPercent != 0 || partial.AppendPercent != 0 {
		t.Fatalf("partial explicit zeros rewritten: %+v", partial)
	}
	unconfigured := ResolveLoreSettings(LoreSettings{})
	if unconfigured.TransientPercent != DefaultLoreTransientPercent || unconfigured.AppendPercent != DefaultLoreAppendPercent {
		t.Fatalf("unconfigured defaults = %+v", unconfigured)
	}
	cfg := loreBudgetConfig(1000, configured)
	if cap := lore.AppendCapFor(cfg, 250, 0, 0); cap != 0 {
		t.Fatalf("zero append sides cap = %d, want 0", cap)
	}

	zero := 0
	resolved := resolveBudgetConfig(ScrollBudgetConfig{
		CurrentTurnPercent: &zero, CurrentTurnTokens: &zero, RecentRounds: &zero,
	})
	if resolved.RecentRounds != 0 || resolved.CurrentTurnPercent != 0 || resolved.CurrentTurnTokens != 0 {
		t.Fatalf("explicit zero budget config rewritten: %+v", resolved)
	}
	if got := currentTurnBuffer(resolved, 1000); got != 0 {
		t.Fatalf("zero current-turn buffer = %d, want 0", got)
	}
	defaults := resolveBudgetConfig(ScrollBudgetConfig{})
	if defaults.RecentRounds != DefaultRecentRounds || defaults.CurrentTurnPercent != DefaultCurrentTurnPercent {
		t.Fatalf("absent budget defaults = %+v", defaults)
	}
	explicitRecent := resolveBudgetConfig(ScrollBudgetConfig{RecentRounds: &zero})
	if explicitRecent.RecentRounds != 0 {
		t.Fatalf("recent_rounds 0 = %d", explicitRecent.RecentRounds)
	}
}

func TestIgnoreBudgetSelectionParityAndAppendCap(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	conn := testConn(8192)

	// Tiny ceiling: ignore_budget baked and transient entries stay while
	// regular entries are trimmed; dropped diagnostics name synthesized ids.
	ignoreEntry := alwaysOnLore("i1", "Pinned", strings.Repeat("I", 50))
	ignoreEntry.IgnoreBudget = true
	ignoreTransient := alwaysOnLore("i2", "PinnedTrans", strings.Repeat("T", 30))
	ignoreTransient.Transient = true
	ignoreTransient.IgnoreBudget = true
	regular := alwaysOnLore("r1", "Regular", strings.Repeat("R", 50))
	regularTransient := alwaysOnLore("r2", "RegularTrans", strings.Repeat("S", 30))
	regularTransient.Transient = true
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{ignoreEntry, regular, ignoreTransient, regularTransient},
		Scroll: ScrollSettings{Lore: LoreSettings{
			Configured: true, Tokens: 1, Percent: 0,
			TransientPercent: 40, AppendPercent: 10,
		}},
	}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-ignore-parity", Profile: ProfileScene, ScopeID: "main"}
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("rebuild pull: %v", err)
	}
	baked := blocksBySource(first.Blocks, SourceLorebookBaked)
	if len(baked) != 1 || !strings.Contains(baked[0].Text, "[G1,Ri1]") || strings.Contains(baked[0].Text, "[G1,Rr1]") {
		t.Fatalf("baked ignore selection = %+v", baked)
	}
	transient := blocksBySource(first.Blocks, SourceLorebookTransient)
	if len(transient) != 1 || !strings.Contains(transient[0].Text, "[G1,Ri2]") || strings.Contains(transient[0].Text, "[G1,Rr2]") {
		t.Fatalf("transient ignore selection = %+v", transient)
	}
	if first.Budget == nil || first.Budget.Hard.Lore <= 1 {
		t.Fatalf("ignore_budget lore not counted in hard budget: %+v", first.Budget)
	}
	act := first.LoreActivation
	if act == nil || !containsString(act.Baked, "Pinned") || !containsString(act.Transient, "PinnedTrans") ||
		!containsString(act.Dropped, "Regular") || !containsString(act.Dropped, "RegularTrans") {
		t.Fatalf("lore activation = %+v", act)
	}
	if containsString(act.Dropped, "") {
		t.Fatalf("blank dropped diagnostic: %v", act.Dropped)
	}
	// Append path refreshes transient with the same ignore exemption.
	second, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("append pull: %v", err)
	}
	trans2 := blocksBySource(second.Blocks, SourceLorebookTransient)
	if len(trans2) != 1 || !strings.Contains(trans2[0].Text, "[G1,Ri2]") || strings.Contains(trans2[0].Text, "[G1,Rr2]") {
		t.Fatalf("append transient ignore selection = %+v", trans2)
	}

	// Append cap excludes ignore_budget usage from the shared pool so a
	// regular append can still use its configured allowance.
	ignoreBig := alwaysOnLore("big1", "BigPinned", strings.Repeat("P", 450))
	ignoreBig.IgnoreBudget = true
	regularGate := alwaysOnLore("g1", "Gate", strings.Repeat("g", 140))
	regularGate.Keywords = []string{"gate"}
	snap2 := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{ignoreBig, regularGate},
		Scroll: ScrollSettings{Lore: LoreSettings{
			Configured: true, Tokens: 600, Percent: 0,
			TransientPercent: 40, AppendTokens: 200, AppendPercent: 0,
		}},
	}
	src2 := &memSource{snap: snap2}
	win2 := Window{ChatID: "chat-ignore-cap", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src2, PullRequest{Window: win2, Connection: conn}); err != nil {
		t.Fatalf("cap initial pull: %v", err)
	}
	snap2.Rows = append(snap2.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: "the gate opens"})
	src2.snap = snap2
	capPull, err := eng.Pull(ctx, src2, PullRequest{Window: win2, Connection: conn})
	if err != nil {
		t.Fatalf("cap append pull: %v", err)
	}
	if capPull.Rebuilt {
		t.Fatalf("regular append forced rebuild: %+v", capPull.Warnings)
	}
	appends := blocksBySource(capPull.Blocks, SourceLorebookAppend)
	if len(appends) != 1 || !strings.Contains(appends[0].Text, strings.Repeat("g", 20)) {
		t.Fatalf("ignore usage incorrectly consumed append cap; appends=%+v deferred=%+v",
			appends, capPull.LoreActivation.Deferred)
	}
}

func TestCurrentTurnOverflowAndPendingDoubleCount(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	win := Window{ChatID: "chat-ct", Profile: ProfileScene, ScopeID: "main"}

	// MainContinue: the assistant row in the current-turn group is mandatory
	// CT; overflowing MCW is a hard error rather than a silent overage.
	rows := []Row{
		{ID: "u1", Position: 1, Role: "user", Text: "hi"},
		{ID: "a1", Position: 2, Role: "assistant", Text: strings.Repeat("a", 100)},
	}
	src := &memSource{snap: Snapshot{Rows: rows}}
	_, err := eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-ct-continue", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainContinue}},
		Connection: testConn(60),
	})
	if err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("MainContinue overflow err = %v, want validation", err)
	}
	if !strings.Contains(err.Error(), "current turn") || !strings.Contains(err.Error(), "60") {
		t.Fatalf("MainContinue overflow message = %v", err)
	}

	// MainTurnRefs referencing an assistant row charges the referenced main
	// block to CT in addition to the current user row.
	_, err = eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-ct-refs", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainTurnRefs, TurnIDs: []string{"a1"}}},
		Connection: testConn(60),
	})
	if err == nil || !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "current turn") {
		t.Fatalf("MainTurnRefs overflow err = %v", err)
	}
	_ = win

	// MainText overflow charges the synthetic main text to CT and names it.
	_, err = eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-ct-main", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: strings.Repeat("x", 100)}},
		Connection: testConn(60),
	})
	if err == nil || !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "current turn") {
		t.Fatalf("MainText overflow err = %v", err)
	}

	// Pending committed rows must not double-count the previous main text.
	baseSnap := Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "seed"}}}
	baseSrc := &memSource{snap: baseSnap}
	oldMain := strings.Repeat("x", 50)
	first, err := eng.Pull(ctx, baseSrc, PullRequest{
		Window:     Window{ChatID: "chat-pending", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: oldMain}},
		Connection: testConn(200),
	})
	if err != nil {
		t.Fatalf("pending base pull: %v", err)
	}
	// Room for the new committed reply and new main but not for counting the
	// committed prior main a second time via pending.
	smallConn := testConn(first.TotalTokens + 10)
	snap2 := baseSnap
	snap2.Rows = append(snap2.Rows,
		Row{ID: "u1", Position: 2, Role: "user", Text: oldMain},
		Row{ID: "a1", Position: 3, Role: "assistant", Text: "ok"},
	)
	baseSrc.snap = snap2
	second, err := eng.Pull(ctx, baseSrc, PullRequest{
		Window:     Window{ChatID: "chat-pending", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "new"}},
		Connection: smallConn,
	})
	if err != nil {
		t.Fatalf("pending second pull: %v", err)
	}
	if second.Rebuilt {
		t.Fatalf("pending double-counted committed main and rebuilt: total=%d window=%d", second.TotalTokens, smallConn.ContextSize)
	}
	if second.TotalTokens > smallConn.ContextSize {
		t.Fatalf("pending total %d > window %d", second.TotalTokens, smallConn.ContextSize)
	}
}

func TestBudgetRegimesHardMinimumTightAndNormal(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })

	// Hard-minimum error: instructions + CT + ignore_budget lore + retention
	// floor cannot fit MCW; names MCW and each overrunning component.
	ignore := alwaysOnLore("l1", "Pinned", strings.Repeat("p", 50))
	ignore.IgnoreBudget = true
	regular := alwaysOnLore("l2", "Regular", strings.Repeat("r", 200))
	rows := make([]Row, 0, 4)
	for i := 0; i < 4; i++ {
		rows = append(rows, Row{ID: "u" + string(rune('1'+i)), Position: i + 1, Role: "user", Text: strings.Repeat("a", 10)})
	}
	hardSnap := Snapshot{
		Rows:     rows,
		Card:     &Card{Name: "C", Instructions: []Instruction{{ID: "i", Name: "i", Text: strings.Repeat("i", 60), Required: true}}},
		ChatLore: []lore.Entry{ignore, regular},
	}
	_, err := eng.Pull(ctx, &memSource{snap: hardSnap}, PullRequest{
		Window:     Window{ChatID: "chat-hard-min", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: strings.Repeat("m", 30)}},
		Connection: testConn(150),
	})
	if err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("hard-minimum err = %v, want validation", err)
	}
	for _, want := range []string{"MCW 150", "instructions", "current turn", "ignore_budget lore", "recent rounds floor"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("hard-minimum error missing %q: %v", want, err)
		}
	}

	// Tight context: mandatory fits with AT=0, warning is surfaced, payload is
	// usable and each growing turn rebuilds inside MCW.
	zero := 0
	tightConn := testConn(100)
	tightConn.Scroll = &ConnectionScroll{Budget: ScrollBudgetConfig{RecentRounds: &zero}}
	tightSnap := Snapshot{
		Rows: []Row{{ID: "r0", Position: 1, Role: "user", Text: "seed"}},
		Card: &Card{Name: "T", Instructions: []Instruction{{ID: "i", Name: "i", Text: strings.Repeat("i", 60), Required: true}}},
	}
	tightSrc := &memSource{snap: tightSnap}
	tightWin := Window{ChatID: "chat-tight", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: strings.Repeat("m", 40)}}
	tight, err := eng.Pull(ctx, tightSrc, PullRequest{Window: tightWin, Connection: tightConn})
	if err != nil {
		t.Fatalf("tight pull: %v", err)
	}
	if tight.TotalTokens > 100 {
		t.Fatalf("tight total %d > 100", tight.TotalTokens)
	}
	if !strings.Contains(strings.Join(tight.Warnings, " "), "tight context") {
		t.Fatalf("tight warning missing: %v", tight.Warnings)
	}
	for i := 0; i < 2; i++ {
		tightSnap.Rows = append(tightSnap.Rows, Row{ID: "r" + string(rune('1'+i)), Position: i + 2, Role: "user", Text: "grow"})
		tightSrc.snap = tightSnap
		next, perr := eng.Pull(ctx, tightSrc, PullRequest{Window: tightWin, Connection: tightConn})
		if perr != nil {
			t.Fatalf("tight turn %d: %v", i, perr)
		}
		if !next.Rebuilt {
			t.Fatalf("tight turn %d did not rebuild", i)
		}
		if next.TotalTokens > 100 {
			t.Fatalf("tight turn %d total %d > 100", i, next.TotalTokens)
		}
		if !strings.Contains(strings.Join(next.Warnings, " "), "tight context") {
			t.Fatalf("tight turn %d warning missing: %v", i, next.Warnings)
		}
	}

	// Normal operation: several turns of living appends fit between rebuilds.
	normalSnap := Snapshot{Rows: []Row{{ID: "n0", Position: 1, Role: "user", Text: "start"}}}
	normalSrc := &memSource{snap: normalSnap}
	normalWin := Window{ChatID: "chat-normal", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, normalSrc, PullRequest{Window: normalWin, Connection: testConn(4096)}); err != nil {
		t.Fatalf("normal initial: %v", err)
	}
	for i := 0; i < 3; i++ {
		keyword := "gate" + string(rune('1'+i))
		entry := alwaysOnLore("n"+string(rune('1'+i)), "Append"+string(rune('1'+i)), "Small lore "+keyword)
		entry.Keywords = []string{keyword}
		normalSnap.ChatLore = append(normalSnap.ChatLore, entry)
		normalSnap.Rows = append(normalSnap.Rows, Row{ID: "nt" + string(rune('1'+i)), Position: i + 2, Role: "user", Text: "the " + keyword + " opens"})
		normalSrc.snap = normalSnap
		// The row triggers the entry on the append path without a rebuild.
		p, err := eng.Pull(ctx, normalSrc, PullRequest{Window: normalWin, Connection: testConn(4096)})
		if err != nil {
			t.Fatalf("normal turn %d: %v", i, err)
		}
		if p.Rebuilt {
			t.Fatalf("normal turn %d rebuilt too early", i)
		}
		if got := blocksBySource(p.Blocks, SourceLorebookAppend); len(got) != i+1 {
			t.Fatalf("normal turn %d appends = %d, want %d", i, len(got), i+1)
		}
	}
}

func TestAppendAndTransientGrowthForcesRebuildOrError(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	conn := testConn(200)

	// Regular transient lore under an uncapped lore config pushes the append
	// payload over MCW: rebuild, reselect inside MCW, never silent overage.
	base := Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}}}
	src := &memSource{snap: base}
	win := Window{ChatID: "chat-transient-over", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
		t.Fatalf("transient base: %v", err)
	}
	huge := alwaysOnLore("t1", "HugeTransient", strings.Repeat("h", 300))
	huge.Transient = true
	base.ChatLore = []lore.Entry{huge}
	base.Scroll = ScrollSettings{Lore: LoreSettings{
		Configured: true, Tokens: 0, Percent: 0, TransientPercent: 40, AppendPercent: 10,
	}}
	src.snap = base
	rebuilt, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("transient over pull: %v", err)
	}
	if !rebuilt.Rebuilt {
		t.Fatalf("transient growth over MCW did not rebuild: total=%d", rebuilt.TotalTokens)
	}
	if rebuilt.TotalTokens > 200 {
		t.Fatalf("rebuilt payload over MCW: %d", rebuilt.TotalTokens)
	}
	if got := blocksBySource(rebuilt.Blocks, SourceLorebookTransient); len(got) != 0 {
		t.Fatalf("over-MCW regular transient not trimmed: %+v", got)
	}

	// ignore_budget transient growth that cannot be trimmed forces a rebuild;
	// the rebuilt mandatory minimum still does not fit -> hard error.
	base2 := Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}}}
	src2 := &memSource{snap: base2}
	win2 := Window{ChatID: "chat-ignore-over", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src2, PullRequest{Window: win2, Connection: conn}); err != nil {
		t.Fatalf("ignore base: %v", err)
	}
	ignoreTransient := alwaysOnLore("p1", "PinnedHuge", strings.Repeat("z", 300))
	ignoreTransient.Transient = true
	ignoreTransient.IgnoreBudget = true
	base2.ChatLore = []lore.Entry{ignoreTransient}
	src2.snap = base2
	_, err = eng.Pull(ctx, src2, PullRequest{Window: win2, Connection: conn})
	if err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ignore transient overage err = %v, want validation", err)
	}
	if !strings.Contains(err.Error(), "ignore_budget lore") || !strings.Contains(err.Error(), "MCW 200") {
		t.Fatalf("ignore transient overage error = %v", err)
	}

	// A pending lorebook update that appends an oversized (Updated) reference
	// pushes the payload over MCW and rebuilds; the rebuild trims it to fit.
	base3 := Snapshot{
		Rows: []Row{
			{ID: "r1", Position: 1, Role: "user", Text: "hello"},
			{ID: "r2", Position: 2, Role: "user", Text: "the gate opens"},
		},
	}
	gateEntry := alwaysOnLore("4", "Gate4", "gate info")
	gateEntry.Keywords = []string{"gate"}
	base3.ChatLore = []lore.Entry{gateEntry}
	// The small entry must fit the pool of a 200-token context.
	base3.Scroll = ScrollSettings{Lore: LoreSettings{
		Configured: true, Percent: 25, TransientPercent: 40, AppendPercent: 10,
	}}
	src3 := &memSource{snap: base3}
	win3 := Window{ChatID: "chat-pending-over", Profile: ProfileScene, ScopeID: "main"}
	first, err := eng.Pull(ctx, src3, PullRequest{Window: win3, Connection: conn})
	if err != nil {
		t.Fatalf("pending over base: %v", err)
	}
	_ = first
	// Ensure the entry is appended first (rebuild later triggers on a new row
	// if not yet appended); trigger via pending add notification.
	eng.ApplyChange(ctx, Change{ChatID: win3.ChatID, Kind: ChangeLorebook, RefID: "4", Action: LorebookAdded})
	appended, err := eng.Pull(ctx, src3, PullRequest{Window: win3, Connection: conn})
	if err != nil {
		t.Fatalf("pending over append: %v", err)
	}
	if appended.Rebuilt {
		t.Fatalf("small pending add rebuilt: %+v", appended.Warnings)
	}
	gateEntry.Description = strings.Repeat("g", 400)
	base3.ChatLore = []lore.Entry{gateEntry}
	src3.snap = base3
	eng.ApplyChange(ctx, Change{ChatID: win3.ChatID, Kind: ChangeLorebook, RefID: "4", Action: LorebookUpdated})
	updated, err := eng.Pull(ctx, src3, PullRequest{Window: win3, Connection: conn})
	if err != nil {
		t.Fatalf("pending over update: %v", err)
	}
	if !updated.Rebuilt {
		t.Fatalf("oversized pending update did not rebuild: total=%d", updated.TotalTokens)
	}
	if updated.TotalTokens > 200 {
		t.Fatalf("rebuilt pending overage total %d > 200", updated.TotalTokens)
	}
	if !strings.Contains(strings.Join(updated.Warnings, " "), "lore trimmed to fit") {
		t.Fatalf("pending overage rebuild missing trim warning: %v", updated.Warnings)
	}
}

func TestPendingBakedLoreTransientAndSurfaceEdges(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	conn := testConn(8192)

	// A baked entry edited to transient must rebuild and drop stale baked text.
	entry := alwaysOnLore("1", "Gate", "Old gate.")
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{entry},
	}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-baked-transient", Profile: ProfileScene, ScopeID: "main"}
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil || !hasBlockText(blocksBySource(first.Blocks, SourceLorebookBaked), "Old gate.") {
		t.Fatalf("initial baked = %+v err=%v", first.Blocks, err)
	}
	asTransient := entry
	asTransient.Transient = true
	snap.ChatLore = []lore.Entry{asTransient}
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: win.ChatID, Kind: ChangeLorebook, RefID: "1", Action: LorebookUpdated})
	second, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("baked->transient pull: %v", err)
	}
	if !second.Rebuilt {
		t.Fatal("baked->transient edit did not rebuild")
	}
	if baked := blocksBySource(second.Blocks, SourceLorebookBaked); len(baked) != 0 {
		t.Fatalf("stale baked survived transient edit: %+v", baked)
	}
	if transient := blocksBySource(second.Blocks, SourceLorebookTransient); len(transient) != 1 || !strings.Contains(transient[0].Text, "Old gate.") {
		t.Fatalf("transient after edit = %+v", transient)
	}

	// A baked entry edited to exclude the current surface must rebuild.
	scoped := alwaysOnLore("2", "Scoped", "Scoped text.")
	scoped.Surfaces = promptscope.Set{promptscope.User}
	snap2 := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{scoped},
	}
	src2 := &memSource{snap: snap2}
	win2 := Window{ChatID: "chat-baked-surface", Profile: ProfileScene, ScopeID: "main", Surface: promptscope.User}
	if _, err := eng.Pull(ctx, src2, PullRequest{Window: win2, Connection: conn}); err != nil {
		t.Fatalf("surface initial: %v", err)
	}
	scoped.Surfaces = promptscope.Set{promptscope.Party}
	snap2.ChatLore = []lore.Entry{scoped}
	src2.snap = snap2
	eng.ApplyChange(ctx, Change{ChatID: win2.ChatID, Kind: ChangeLorebook, RefID: "2", Action: LorebookUpdated})
	surf, err := eng.Pull(ctx, src2, PullRequest{Window: win2, Connection: conn})
	if err != nil {
		t.Fatalf("surface excluded pull: %v", err)
	}
	if !surf.Rebuilt {
		t.Fatal("baked surface exclusion did not rebuild")
	}
	if baked := blocksBySource(surf.Blocks, SourceLorebookBaked); len(baked) != 0 {
		t.Fatalf("stale baked survived surface exclusion: %+v", baked)
	}

	// An appended entry edited to transient drops the stale append and renders
	// through the transient refresh.
	triggered := alwaysOnLore("3", "Gate3", "Gate opens.")
	triggered.Keywords = []string{"gate"}
	snap3 := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{triggered},
	}
	src3 := &memSource{snap: snap3}
	win3 := Window{ChatID: "chat-append-transient", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src3, PullRequest{Window: win3, Connection: conn}); err != nil {
		t.Fatalf("append initial: %v", err)
	}
	snap3.Rows = append(snap3.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: "the gate opens"})
	src3.snap = snap3
	appended, err := eng.Pull(ctx, src3, PullRequest{Window: win3, Connection: conn})
	if err != nil || len(blocksBySource(appended.Blocks, SourceLorebookAppend)) != 1 {
		t.Fatalf("append trigger = %+v err=%v", appended.Blocks, err)
	}
	triggered.Transient = true
	snap3.ChatLore = []lore.Entry{triggered}
	src3.snap = snap3
	eng.ApplyChange(ctx, Change{ChatID: win3.ChatID, Kind: ChangeLorebook, RefID: "3", Action: LorebookUpdated})
	after, err := eng.Pull(ctx, src3, PullRequest{Window: win3, Connection: conn})
	if err != nil {
		t.Fatalf("append->transient pull: %v", err)
	}
	if appendBlocks := blocksBySource(after.Blocks, SourceLorebookAppend); len(appendBlocks) != 0 {
		t.Fatalf("stale append survived transient edit: %+v", appendBlocks)
	}
	if transient := blocksBySource(after.Blocks, SourceLorebookTransient); len(transient) != 1 || !strings.Contains(transient[0].Text, "Gate opens.") {
		t.Fatalf("transient rerender after append edge = %+v", transient)
	}
}

func TestDroppedSynthesizedEntryNames(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	descEntry := characterVariantEntry(t, lore.VariantCharacterDescription, "sheet1:description", "Mira",
		lore.Spec{Description: strings.Repeat("d", 200)})
	noteEntry := characterVariantEntry(t, lore.VariantCharacterNotes, "sheet1:note:0", "Mira",
		lore.Spec{Description: strings.Repeat("n", 200)})
	snap := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "Mira hello"}},
		Characters: map[string]CharacterSheet{
			"sheet1": {
				ID: "sheet1", Name: "Mira",
				Description:      strings.Repeat("d", 200),
				DescriptionEntry: &descEntry,
				Notes:            []lore.Entry{noteEntry},
			},
		},
		Scroll: ScrollSettings{Lore: LoreSettings{
			Configured: true, Tokens: 1, Percent: 0,
			TransientPercent: 40, AppendPercent: 10,
		}},
	}
	p, err := eng.Pull(ctx, &memSource{snap: snap}, PullRequest{
		Window:     Window{ChatID: "chat-dropped-names", Profile: ProfileScene, ScopeID: "main"},
		Connection: testConn(8192),
	})
	if err != nil {
		t.Fatalf("dropped names pull: %v", err)
	}
	if p.Budget == nil {
		t.Fatal("Budget is nil")
	}
	if !containsString(p.Budget.LoreDropped, "sheet1:description") || !containsString(p.Budget.LoreDropped, "sheet1:note:0") {
		t.Fatalf("LoreDropped = %v, want synthesized ids", p.Budget.LoreDropped)
	}
	for _, name := range p.Budget.LoreDropped {
		if strings.TrimSpace(name) == "" {
			t.Fatalf("blank dropped name in %v", p.Budget.LoreDropped)
		}
	}
}

func TestPartyScopesSharePromptCacheKeyIsolatedChains(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(8192)
	windows := []Window{
		{ChatID: "chat-party-cache", Profile: ProfileScene, ScopeID: "main"},
		{ChatID: "chat-party-cache", Profile: ProfilePartyPiggyback, ScopeID: "party:1"},
		{ChatID: "chat-party-cache", Profile: ProfilePartyPiggyback, ScopeID: "party:2"},
	}
	keys := make([]EntryKey, 0, len(windows))
	for i, win := range windows {
		p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		if err != nil {
			t.Fatalf("pull %d: %v", i, err)
		}
		if i > 0 && (p.PrefixHash != "" && p.PromptCacheKey == "") {
			t.Fatalf("missing cache key for %+v", win)
		}
		keys = append(keys, keyOf(t, win, snap, conn))
		eng.RecordResponse(keys[i], "resp-"+string(rune('a'+i)))
	}
	first, _ := eng.Pull(ctx, src, PullRequest{Window: windows[0], Connection: conn})
	for i := 1; i < len(windows); i++ {
		p, _ := eng.Pull(ctx, src, PullRequest{Window: windows[i], Connection: conn})
		if p.PromptCacheKey != first.PromptCacheKey {
			t.Fatalf("party scope %d cache key = %q, want shared %q", i, p.PromptCacheKey, first.PromptCacheKey)
		}
	}
	for i, win := range windows {
		p, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		want := "resp-" + string(rune('a'+i))
		if p.PreviousResponseID != want {
			t.Fatalf("scope %s chain = %q, want %q", win.ScopeID, p.PreviousResponseID, want)
		}
	}
}

func TestRequestMacroRegexBeforeTrimAndTokenCount(t *testing.T) {
	ruleSet := regex.RuleSet{Request: []regex.Rule{{
		Name: "shrink", Find: "x+", Replace: "y",
		Targets: []string{regex.TargetUserMessage}, History: true,
	}}}
	engine, errs := regex.CompileSet(ruleSet, "Knace", "")
	if len(errs) > 0 {
		t.Fatalf("compile rules: %v", errs)
	}
	rules := RenderRules{User: "Knace", Regex: engine, Target: regex.TargetUserMessage}
	plan := ProfilePlan{
		Kind:         ProfileScene,
		Prefix:       []Block{{Source: SourceCardInstruction, Role: "system", Text: "hello {{user}}"}},
		WrappedTurns: []Block{{Source: SourceChatTurn, Role: "user", Text: strings.Repeat("x", 20)}},
		MaxWindow:    12,
		TrimPrefix:   1,
	}
	payload := BuildProfile(plan, ProfileOptions{Count: runeTokenizer{}.Count, Render: &rules})
	// "hello {{user}}" expands to "hello Knace" (11 tokens) and the history
	// turn shrinks from 20 tokens to 1; expanded total 12 fits MaxWindow.
	if payload.TotalTokens != 12 {
		t.Fatalf("transformed total = %d, want 12 (blocks=%d)", payload.TotalTokens, len(payload.Blocks))
	}
	if len(payload.Blocks) != 2 {
		t.Fatalf("trim used pre-expansion tokens and dropped kept turn: %+v", payload.Blocks)
	}
	if payload.Blocks[1].Tokens != 1 {
		t.Fatalf("history block token count = %d, want 1", payload.Blocks[1].Tokens)
	}

	// Expansion growth must be measured before trimming: raw totals fit
	// MaxWindow 15, but the expanded user name pushes over and the oldest
	// unprotected chat turn is trimmed.
	plan2 := ProfilePlan{
		Kind:   ProfileScene,
		Prefix: []Block{{Source: SourceCardInstruction, Role: "system", Text: "sys"}},
		WrappedTurns: []Block{
			{Source: SourceChatTurn, Role: "user", Text: "{{user}}"},
			{Source: SourceChatTurn, Role: "user", Text: "keep"},
		},
		MaxWindow:  15,
		TrimPrefix: 1,
	}
	expandRules := RenderRules{User: strings.Repeat("u", 20)}
	payload2 := BuildProfile(plan2, ProfileOptions{Count: runeTokenizer{}.Count, Render: &expandRules})
	if len(payload2.Blocks) != 2 {
		t.Fatalf("expanded growth not trimmed after expansion: %+v", payload2.Blocks)
	}
	if payload2.Blocks[1].Text != "keep" {
		t.Fatalf("protected newest turn not kept: %+v", payload2.Blocks)
	}
	if payload2.TotalTokens != 3+4 {
		t.Fatalf("expanded trimmed total = %d, want 7", payload2.TotalTokens)
	}
}

func TestAdvancedSharesFractionRule(t *testing.T) {
	zero := 0.0
	full := 1.0
	r, v, c := 0.5, 0.5, 0.0
	cfg := ScrollBudgetConfig{
		Mode:   "advanced",
		Shares: BudgetShares{Reserved: &r, Verbatim: &v, Compression: &c},
	}
	report, err := PlanBudget(BudgetInput{
		MCW: 1000, Config: cfg, Hard: BudgetHard{Instructions: 100, CurrentTurn: 100},
	})
	if err != nil {
		t.Fatalf("fraction shares PlanBudget: %v", err)
	}
	if report.Targets.Reserved != 400 || report.Targets.Verbatim != 400 || report.Targets.Compression != 0 {
		t.Fatalf("fraction <=1 shares = %+v", report.Targets)
	}
	// All shares <=1 summing over 1 are invalid fractions, never reinterpreted
	// as tiny percentages: fall back to Simple with warning.
	over := 0.6
	overCfg := ScrollBudgetConfig{Mode: "advanced", Shares: BudgetShares{
		Reserved: &over, Verbatim: &over, Compression: &over}}
	overReport, err := PlanBudget(BudgetInput{
		MCW: 1000, Config: overCfg, Hard: BudgetHard{Instructions: 100, CurrentTurn: 100},
	})
	if err != nil {
		t.Fatalf("over fraction PlanBudget: %v", err)
	}
	if !strings.Contains(strings.Join(overReport.Warnings, " "), "advanced shares incomplete") {
		t.Fatalf("over fractions did not fall back: %+v", overReport)
	}
	// A single 100% fraction is valid.
	reservedOnly := ScrollBudgetConfig{Mode: "advanced", Shares: BudgetShares{
		Reserved: &full, Verbatim: &zero, Compression: &zero}}
	onlyReport, err := PlanBudget(BudgetInput{
		MCW: 1000, Config: reservedOnly, Hard: BudgetHard{Instructions: 100, CurrentTurn: 100},
	})
	if err != nil {
		t.Fatalf("full reserved PlanBudget: %v", err)
	}
	if onlyReport.Targets.Reserved != onlyReport.Available || onlyReport.Targets.Verbatim != 0 ||
		onlyReport.Targets.Compression != 0 || onlyReport.Targets.Summary != 0 {
		t.Fatalf("full reserved targets = %+v", onlyReport.Targets)
	}
}

func TestCharacterNoteScopeIsChatOnly(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	descEntry := characterVariantEntry(t, lore.VariantCharacterDescription, "sheet-notes:description", "Mira",
		lore.Spec{Description: "Quiet scout."})
	noteEntry := characterVariantEntry(t, lore.VariantCharacterNotes, "sheet-notes:note:0", "Mira",
		lore.Spec{Description: "{{self}} has a secret note."})
	sheet := CharacterSheet{
		ID: "sheet-notes", Name: "Mira",
		Description:      "Quiet scout.",
		DescriptionEntry: &descEntry,
		Notes:            []lore.Entry{noteEntry},
	}
	snap := Snapshot{
		Rows:       []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		Characters: map[string]CharacterSheet{"sheet-notes": sheet},
		Party: PartyRoster{Members: []PartyMember{
			{ID: "1", Name: "Mira", CharacterID: "sheet-notes", Enabled: true, Present: true},
		}},
	}
	// The note's {{self}} keyword only scans chat rows (scope chat-only), so
	// the active-party text mentioning Mira never activates it.
	p, err := eng.Pull(ctx, &memSource{snap: snap}, PullRequest{
		Window:     Window{ChatID: "chat-note-scope", Profile: ProfileScene, ScopeID: "main"},
		Connection: testConn(8192),
	})
	if err != nil {
		t.Fatalf("note scope pull: %v", err)
	}
	if got := blocksBySource(p.Blocks, SourceLorebookTransient); len(got) != 0 {
		t.Fatalf("chat-only character note fired from active party: %+v", got)
	}
	if p.LoreActivation != nil && containsString(p.LoreActivation.Transient, "sheet-notes:note:0") {
		t.Fatalf("note activation leaked through active party: %+v", p.LoreActivation)
	}

	// The note surface is chat-only (user), so even when the chat row mentions
	// Mira, party and universe pulls never place the note.
	snap.Rows[0].Text = "Mira asks a question."
	for _, surface := range []promptscope.Surface{promptscope.Party, promptscope.Universe} {
		profile := ProfilePartyPiggyback
		if surface == promptscope.Universe {
			profile = ProfileUniverseParty
		}
		p2, err := eng.Pull(ctx, &memSource{snap: snap}, PullRequest{
			Window:     Window{ChatID: "chat-note-surface-" + string(surface), Profile: profile, ScopeID: "party:1"},
			Connection: testConn(8192),
		})
		if err != nil {
			t.Fatalf("note surface %s pull: %v", surface, err)
		}
		if got := blocksBySource(p2.Blocks, SourceLorebookTransient); len(got) != 0 {
			t.Fatalf("chat-only note leaked into %s surface: %+v", surface, got)
		}
	}
	// On the chat (user) surface the note fires as transient.
	userPull, err := eng.Pull(ctx, &memSource{snap: snap}, PullRequest{
		Window:     Window{ChatID: "chat-note-user", Profile: ProfileScene, ScopeID: "main"},
		Connection: testConn(8192),
	})
	if err != nil {
		t.Fatalf("note user pull: %v", err)
	}
	if got := blocksBySource(userPull.Blocks, SourceLorebookTransient); len(got) != 1 ||
		!strings.Contains(got[0].Text, "Mira has a secret note.") {
		t.Fatalf("chat surface note = %+v", got)
	}
}

func TestWindowInputValidation(t *testing.T) {
	if err := ValidateProfileKind("bogus"); err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid profile err = %v", err)
	}
	if err := ValidateSurface("bogus"); err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid surface err = %v", err)
	}
	if err := ValidateMainKind("bogus"); err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid main kind err = %v", err)
	}
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	src := &memSource{snap: Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hi"}}}}
	bad := []Window{
		{ChatID: "v", Profile: "bogus", ScopeID: "main"},
		{ChatID: "v", Profile: ProfileScene, Surface: "bogus", ScopeID: "main"},
		{ChatID: "v", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: "bogus"}},
	}
	for _, win := range bad {
		if _, err := eng.Pull(context.Background(), src, PullRequest{Window: win, Connection: testConn(8192)}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Pull invalid window %+v err = %v", win, err)
		}
		if _, err := eng.Preview(context.Background(), src, PullRequest{Window: win, Connection: testConn(8192)}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Preview invalid window %+v err = %v", win, err)
		}
	}
}
