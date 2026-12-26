package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func TestPayloadLoreActivationReportsBakedAndTransient(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192)

	mood := alwaysOnLore("2", "Mood", "The mood is tense.")
	mood.Transient = true
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{alwaysOnLore("1", "Gate", "The gate is sealed."), mood},
	}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-lore-act", Profile: ProfileScene, ScopeID: "main"}
	payload, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	act := payload.LoreActivation
	if act == nil {
		t.Fatal("Payload.LoreActivation is nil")
	}
	if len(act.Baked) != 1 || act.Baked[0] != "Gate" {
		t.Fatalf("Baked = %v, want [Gate]", act.Baked)
	}
	if len(act.Transient) != 1 || act.Transient[0] != "Mood" {
		t.Fatalf("Transient = %v, want [Mood]", act.Transient)
	}
	if len(act.Appends) != 0 || len(act.Deferred) != 0 || len(act.Dropped) != 0 {
		t.Fatalf("unexpected appends/deferred/dropped: %+v", act)
	}
	if act.Budget != 1229 || act.Used <= 0 || act.Used > act.Budget {
		t.Fatalf("Budget=%d Used=%d, want budget 1229 and 0<used<=budget", act.Budget, act.Used)
	}
	if act.Warnings == nil {
		t.Fatal("Warnings is nil, want non-nil slice")
	}

	preview, err := eng.Preview(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	if preview.LoreActivation == nil || len(preview.LoreActivation.Baked) != 1 ||
		len(preview.LoreActivation.Transient) != 1 {
		t.Fatalf("preview lore activation = %+v", preview.LoreActivation)
	}
}

func TestPayloadLoreActivationReportsDroppedAndDeferredAppends(t *testing.T) {
	ctx := context.Background()

	// Tight ceiling drops both always-on baked entries.
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	conn := testConn(8192)
	tight := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{
			alwaysOnLore("1", "Alpha", "Alpha reference text."),
			alwaysOnLore("2", "Beta", "Beta reference text."),
		},
		Scroll: ScrollSettings{Lore: LoreSettings{Tokens: 1}},
	}
	win := Window{ChatID: "chat-lore-drop", Profile: ProfileScene, ScopeID: "main"}
	dropped, err := eng.Pull(ctx, &memSource{snap: tight}, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("tight Pull: %v", err)
	}
	act := dropped.LoreActivation
	if act == nil {
		t.Fatal("tight LoreActivation is nil")
	}
	if len(act.Baked) != 0 {
		t.Fatalf("tight Baked = %v, want empty", act.Baked)
	}
	if len(act.Dropped) != 2 || act.Dropped[0] != "Alpha" || act.Dropped[1] != "Beta" {
		t.Fatalf("Dropped = %v, want [Alpha Beta]", act.Dropped)
	}
	if act.Budget != 1 || act.Used != 0 {
		t.Fatalf("tight Budget=%d Used=%d, want 1/0", act.Budget, act.Used)
	}

	// Pending lorebook additions append in reference id order; one short
	// append fits the append cap while a long one is deferred.
	clock2 := newTestClock()
	eng2 := newEngineForTest(clock2, func() float64 { return 0.5 })
	snap := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
	}
	src := &memSource{snap: snap}
	win2 := Window{ChatID: "chat-lore-append", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng2.Pull(ctx, src, PullRequest{Window: win2, Connection: conn}); err != nil {
		t.Fatalf("initial Pull: %v", err)
	}
	snap.ChatLore = []lore.Entry{
		alwaysOnLore("8", "Short", "Short append."),
		alwaysOnLore("9", "Long", strings.Repeat("x", 500)),
	}
	src.snap = snap
	eng2.ApplyChange(ctx, Change{ChatID: win2.ChatID, Kind: ChangeLorebook, RefID: "8", Action: LorebookAdded})
	eng2.ApplyChange(ctx, Change{ChatID: win2.ChatID, Kind: ChangeLorebook, RefID: "9", Action: LorebookAdded})
	rolled, err := eng2.Pull(ctx, src, PullRequest{Window: win2, Connection: conn})
	if err != nil {
		t.Fatalf("rolled Pull: %v", err)
	}
	if rolled.Rebuilt {
		t.Fatal("pending lorebook append forced a rebuild")
	}
	act2 := rolled.LoreActivation
	if act2 == nil {
		t.Fatal("rolled LoreActivation is nil")
	}
	if len(act2.Appends) != 1 || act2.Appends[0] != "Short" {
		t.Fatalf("Appends = %v, want [Short]", act2.Appends)
	}
	if len(act2.Deferred) != 1 || act2.Deferred[0] != "Long" {
		t.Fatalf("Deferred = %v, want [Long]", act2.Deferred)
	}
	if len(act2.Warnings) == 0 || !strings.Contains(strings.Join(act2.Warnings, "; "), "deferred") {
		t.Fatalf("Warnings = %v, want deferred warning", act2.Warnings)
	}
}
