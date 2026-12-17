package party

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/storage"
)

func TestSlotMathVectors(t *testing.T) {
	if got := MemberStage("1"); got != "party:1" {
		t.Fatalf("MemberStage = %q", got)
	}
	if StageGroup != "party:group" {
		t.Fatalf("StageGroup = %q", StageGroup)
	}
	if got := UniverseStage(1); got != "universe:1" {
		t.Fatalf("UniverseStage(1) = %q", got)
	}
	if got := UniverseStage(0); got != "universe:1" {
		t.Fatalf("UniverseStage(0) = %q", got)
	}
	if got := UniverseStage(-3); got != "universe:1" {
		t.Fatalf("UniverseStage(-3) = %q", got)
	}
	if got := MainPosition(0); got != 1000 {
		t.Fatalf("MainPosition(0) = %d", got)
	}
	if got := MainPosition(500); got != 1500 {
		t.Fatalf("MainPosition(500) = %d", got)
	}
	if got := MemberPosition(MainPosition(500), 1); got != 2500 {
		t.Fatalf("MemberPosition(1500,1) = %d", got)
	}
	if got := MemberPosition(MainPosition(500), 2); got != 3500 {
		t.Fatalf("MemberPosition(1500,2) = %d", got)
	}
	if got := MemberPosition(1000, 3); got != 4000 {
		t.Fatalf("MemberPosition(1000,3) = %d", got)
	}
	if got := UniverseReactionPosition(1500, 2, 0); got != 4500 {
		t.Fatalf("UniverseReactionPosition(1500,2,0) = %d", got)
	}
	if got := UniverseReactionPosition(1500, 2, 1); got != 5500 {
		t.Fatalf("UniverseReactionPosition(1500,2,1) = %d", got)
	}
	if got := UniverseReactionPosition(MainPosition(0), 2, 0); got != 4000 {
		t.Fatalf("UniverseReactionPosition(1000,2,0) = %d", got)
	}
	if got := UniverseReactionPosition(MainPosition(0), 1, 0); got != 3000 {
		t.Fatalf("UniverseReactionPosition(1000,1,0) = %d, want 3000 after grouped party", got)
	}
}

func TestPartyAndUniverseStageSlots(t *testing.T) {
	members := []Member{{ID: "1", Name: "Alice"}, {ID: "2", Name: "Bob"}}
	main := MainPosition(0)

	individual := PartyStageSlots(main, members, false)
	wantIndividual := []StageSlot{
		{Stage: "party:1", Position: 2000, MemberID: "1", Kind: "party"},
		{Stage: "party:2", Position: 3000, MemberID: "2", Kind: "party"},
	}
	if !reflect.DeepEqual(individual, wantIndividual) {
		t.Fatalf("individual slots = %+v, want %+v", individual, wantIndividual)
	}
	grouped := PartyStageSlots(main, members, true)
	wantGrouped := []StageSlot{{Stage: StageGroup, Position: 2000, MemberID: "", Kind: "party"}}
	if !reflect.DeepEqual(grouped, wantGrouped) {
		t.Fatalf("grouped slots = %+v, want %+v", grouped, wantGrouped)
	}
	empty := PartyStageSlots(main, nil, false)
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty party slots = %#v", empty)
	}
	emptyGroup := PartyStageSlots(main, nil, true)
	if emptyGroup == nil || len(emptyGroup) != 0 {
		t.Fatalf("empty grouped slots = %#v", emptyGroup)
	}

	// Individual party (2 stages): universe slots start at main+3*1000.
	wantGroupedUniverse := []StageSlot{{Stage: "universe:1", Position: 4000, MemberID: "", Kind: "universe"}}
	if got := UniverseStageSlots(main, len(individual), UniverseReactionGrouped, members); !reflect.DeepEqual(got, wantGroupedUniverse) {
		t.Fatalf("grouped universe slots = %+v", got)
	}
	wantIndividualUniverse := []StageSlot{
		{Stage: "universe:1", Position: 4000, MemberID: "1", Kind: "universe"},
		{Stage: "universe:2", Position: 5000, MemberID: "2", Kind: "universe"},
	}
	if got := UniverseStageSlots(main, len(individual), UniverseReactionIndividual, members); !reflect.DeepEqual(got, wantIndividualUniverse) {
		t.Fatalf("individual universe slots = %+v", got)
	}
	// Grouped party (1 stage): universe starts at main+2000 with no gap.
	wantGroupedPartyGroupedUniverse := []StageSlot{{Stage: "universe:1", Position: 3000, MemberID: "", Kind: "universe"}}
	if got := UniverseStageSlots(main, len(grouped), UniverseReactionGrouped, members); !reflect.DeepEqual(got, wantGroupedPartyGroupedUniverse) {
		t.Fatalf("grouped party + grouped universe slots = %+v", got)
	}
	wantGroupedPartyIndividualUniverse := []StageSlot{
		{Stage: "universe:1", Position: 3000, MemberID: "1", Kind: "universe"},
		{Stage: "universe:2", Position: 4000, MemberID: "2", Kind: "universe"},
	}
	if got := UniverseStageSlots(main, len(grouped), UniverseReactionIndividual, members); !reflect.DeepEqual(got, wantGroupedPartyIndividualUniverse) {
		t.Fatalf("grouped party + individual universe slots = %+v", got)
	}
	for _, mode := range []string{UniverseReactionOff, UniverseReactionUser, "weird", ""} {
		if got := UniverseStageSlots(main, 2, mode, members); got == nil || len(got) != 0 {
			t.Fatalf("universe slots mode %q = %#v, want non-nil empty", mode, got)
		}
	}
	if got := UniverseStageSlots(main, 2, UniverseReactionGrouped, nil); got == nil || len(got) != 0 {
		t.Fatalf("universe slots empty reacting = %#v", got)
	}
}

type stubStageReserver struct {
	calls   int
	stages  []chat.Stage
	drops   []string
	err     error
	failAt  int // 1-based reserve call to fail; 0 fails every call
	dropErr error
}

func (s *stubStageReserver) ReserveStage(ctx context.Context, chatID, stage string, position int64) (chat.Stage, error) {
	s.calls++
	if s.err != nil && (s.failAt == 0 || s.calls == s.failAt) {
		return chat.Stage{}, s.err
	}
	s.stages = append(s.stages, chat.Stage{ChatID: chatID, Stage: stage, Position: position})
	return s.stages[len(s.stages)-1], nil
}

func (s *stubStageReserver) DropStage(ctx context.Context, chatID, stage string) error {
	s.drops = append(s.drops, stage)
	return s.dropErr
}

func TestReserveStageSlotsStub(t *testing.T) {
	slots := []StageSlot{
		{Stage: "party:1", Position: 2000, MemberID: "1", Kind: "party"},
		{Stage: "universe:1", Position: 4000, Kind: "universe"},
	}
	empty, err := ReserveStageSlots(context.Background(), nil, "c", nil)
	if err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("empty reserve = %#v, %v", empty, err)
	}
	if _, err := ReserveStageSlots(context.Background(), nil, "c", slots); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("nil reserver = %v, want not configured", err)
	}
	stub := &stubStageReserver{}
	got, err := ReserveStageSlots(context.Background(), stub, "c", slots)
	if err != nil || stub.calls != 2 || len(got) != 2 ||
		got[0].Stage != "party:1" || got[0].Position != 2000 ||
		got[1].Stage != "universe:1" || got[1].Position != 4000 {
		t.Fatalf("stub reserve = %+v, calls=%d, err=%v", got, stub.calls, err)
	}
	boom := errors.New("boom")
	failing := &stubStageReserver{err: boom}
	got, err = ReserveStageSlots(context.Background(), failing, "c", slots)
	if !errors.Is(err, boom) || got != nil || failing.calls != 1 {
		t.Fatalf("failing reserve = %+v, calls=%d, err=%v", got, failing.calls, err)
	}

	// Duplicate stage names reject before reserving any slot.
	dupSlots := []StageSlot{
		{Stage: "party:1", Position: 2000},
		{Stage: " party:1 ", Position: 3000},
	}
	dupStub := &stubStageReserver{}
	if got, err := ReserveStageSlots(context.Background(), dupStub, "c", dupSlots); !apperr.Is(err, apperr.CodeValidation) || got != nil {
		t.Fatalf("duplicate stage reserve = %+v, %v, want validation", got, err)
	}
	if dupStub.calls != 0 || len(dupStub.drops) != 0 {
		t.Fatalf("duplicate validation touched reserver: calls=%d drops=%v", dupStub.calls, dupStub.drops)
	}

	// Failure at slot i drops earlier slots in reverse order and returns the
	// original reserve error even when cleanup drops error.
	three := []StageSlot{
		{Stage: "party:1", Position: 2000},
		{Stage: "party:2", Position: 3000},
		{Stage: "universe:1", Position: 4000},
	}
	rollback := &stubStageReserver{err: boom, failAt: 3, dropErr: errors.New("drop failed")}
	got, err = ReserveStageSlots(context.Background(), rollback, "c", three)
	if !errors.Is(err, boom) || err.Error() != "boom" || got != nil {
		t.Fatalf("rollback reserve = %+v, err=%v, want original boom", got, err)
	}
	if rollback.calls != 3 {
		t.Fatalf("rollback calls = %d, want 3", rollback.calls)
	}
	if !reflect.DeepEqual(rollback.drops, []string{"party:2", "party:1"}) {
		t.Fatalf("rollback drops = %v, want reverse [party:2 party:1]", rollback.drops)
	}
}

type stageTestEnv struct {
	ctx     context.Context
	dir     string
	store   *chat.Store
	bus     *notify.Bus
	chatMgr *chat.Manager
	party   *Manager
}

func newStageTestEnv(t *testing.T) *stageTestEnv {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	profileDB, err := storage.Open(ctx, filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	store := chat.NewStore(filepath.Join(dir, "chats"), chat.StoreOptions{})
	bus := notify.New()
	chatMgr := chat.NewManager(profileDB, store, bus, nil, chat.Options{})
	partyMgr := NewManager(store, bus, nil, Hooks{})
	t.Cleanup(func() {
		_ = chatMgr.Close()
		_ = store.Close()
		_ = profileDB.Close()
		bus.Close()
	})
	return &stageTestEnv{ctx: ctx, dir: dir, store: store, bus: bus, chatMgr: chatMgr, party: partyMgr}
}

func (e *stageTestEnv) createChat(t *testing.T, name string) string {
	t.Helper()
	created, err := e.chatMgr.Create(e.ctx, chat.CreateInput{Name: name})
	if err != nil {
		t.Fatalf("chat Create: %v", err)
	}
	// The chat layer runs InitChat hooks at creation; call InitTx directly for
	// this party manager composition.
	sess, err := e.store.Acquire(e.ctx, created.ID)
	if err != nil {
		t.Fatalf("acquire created: %v", err)
	}
	if err := sess.DB.Write(e.ctx, func(tx storage.Tx) error {
		return e.party.InitTx(e.ctx, tx)
	}); err != nil {
		sess.Release()
		t.Fatalf("party InitTx: %v", err)
	}
	sess.Release()
	return created.ID
}

func (e *stageTestEnv) rowCount(t *testing.T, chatID string) int {
	t.Helper()
	sess, err := e.store.Acquire(e.ctx, chatID)
	if err != nil {
		t.Fatalf("acquire %q: %v", chatID, err)
	}
	defer sess.Release()
	var count int
	if err := sess.DB.Read(e.ctx, func(tx storage.Tx) error {
		return tx.QueryRow(e.ctx, `SELECT COUNT(*) FROM chat_row`).Scan(&count)
	}); err != nil {
		t.Fatalf("count rows: %v", err)
	}
	return count
}

func TestReserveStageSlotsSharedChatAllocator(t *testing.T) {
	env := newStageTestEnv(t)
	ctx := env.ctx
	chatID := env.createChat(t, "Party Slots")
	if n := env.rowCount(t, chatID); n != 0 {
		t.Fatalf("chat rows before reservation = %d, want 0", n)
	}
	members := []Member{{ID: "1", Name: "Alice"}, {ID: "2", Name: "Bob"}}
	main := MainPosition(0)
	partySlots := PartyStageSlots(main, members, false)
	universeSlots := UniverseStageSlots(main, len(partySlots), UniverseReactionIndividual, members)

	reserved, err := ReserveStageSlots(ctx, env.chatMgr, chatID, partySlots)
	if err != nil {
		t.Fatalf("reserve party slots: %v", err)
	}
	if len(reserved) != 2 || reserved[0].Stage != "party:1" || reserved[0].Position != 2000 ||
		reserved[1].Stage != "party:2" || reserved[1].Position != 3000 {
		t.Fatalf("reserved party = %+v", reserved)
	}
	reservedUniverse, err := ReserveStageSlots(ctx, env.chatMgr, chatID, universeSlots)
	if err != nil {
		t.Fatalf("reserve universe slots: %v", err)
	}
	if len(reservedUniverse) != 2 || reservedUniverse[0].Stage != "universe:1" ||
		reservedUniverse[0].Position != 4000 || reservedUniverse[1].Stage != "universe:2" ||
		reservedUniverse[1].Position != 5000 {
		t.Fatalf("reserved universe = %+v", reservedUniverse)
	}
	if n := env.rowCount(t, chatID); n != 0 {
		t.Fatalf("reservation created chat rows: %d", n)
	}

	row, err := env.chatMgr.AppendRow(ctx, chatID, chat.RowInput{
		Role: "assistant", Text: "main reply", Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	if row.Position != 6000 {
		t.Fatalf("AppendRow position = %d, want 6000 (after max reserved 5000 + gap)", row.Position)
	}
	if n := env.rowCount(t, chatID); n != 1 {
		t.Fatalf("chat rows after append = %d, want 1", n)
	}

	// Grouped party slot reserves one slot at the same first party position.
	groupChatID := env.createChat(t, "Grouped Slots")
	groupSlots := PartyStageSlots(main, members, true)
	groupReserved, err := ReserveStageSlots(ctx, env.chatMgr, groupChatID, groupSlots)
	if err != nil {
		t.Fatalf("reserve grouped slot: %v", err)
	}
	if len(groupReserved) != 1 || groupReserved[0].Stage != StageGroup || groupReserved[0].Position != 2000 {
		t.Fatalf("reserved group = %+v", groupReserved)
	}
	rowGroup, err := env.chatMgr.AppendRow(ctx, groupChatID, chat.RowInput{
		Role: "assistant", Text: "after group", Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow grouped: %v", err)
	}
	if rowGroup.Position != 3000 {
		t.Fatalf("grouped AppendRow position = %d, want 3000", rowGroup.Position)
	}
	if n := env.rowCount(t, groupChatID); n != 1 {
		t.Fatalf("grouped chat rows = %d, want 1", n)
	}
}

func TestReserveStageSlotsGroupedUniverseSharedAllocator(t *testing.T) {
	env := newStageTestEnv(t)
	ctx := env.ctx
	chatID := env.createChat(t, "Grouped Universe Slots")
	members := []Member{{ID: "1", Name: "Alice"}, {ID: "2", Name: "Bob"}}
	main := MainPosition(0)
	partySlots := PartyStageSlots(main, members, true)
	universeSlots := UniverseStageSlots(main, len(partySlots), UniverseReactionGrouped, members)
	if len(partySlots) != 1 || partySlots[0].Position != 2000 {
		t.Fatalf("grouped party slots = %+v", partySlots)
	}
	if len(universeSlots) != 1 || universeSlots[0].Stage != "universe:1" ||
		universeSlots[0].Position != 3000 {
		t.Fatalf("grouped universe slots = %+v", universeSlots)
	}
	if _, err := ReserveStageSlots(ctx, env.chatMgr, chatID, partySlots); err != nil {
		t.Fatalf("reserve grouped party: %v", err)
	}
	if _, err := ReserveStageSlots(ctx, env.chatMgr, chatID, universeSlots); err != nil {
		t.Fatalf("reserve grouped universe: %v", err)
	}
	row, err := env.chatMgr.AppendRow(ctx, chatID, chat.RowInput{
		Role: "assistant", Text: "after universe", Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	if row.Position != 4000 {
		t.Fatalf("AppendRow position = %d, want 4000 (after grouped party 2000 + universe 3000)", row.Position)
	}
	if _, ok := env.chatMgr.StageState(chatID, StageGroup); !ok {
		t.Fatal("grouped party stage missing after reservation")
	}
	if _, ok := env.chatMgr.StageState(chatID, "universe:1"); !ok {
		t.Fatal("grouped universe stage missing after reservation")
	}
	if n := env.rowCount(t, chatID); n != 1 {
		t.Fatalf("chat rows = %d, want 1", n)
	}
}

func TestReserveStageSlotsRollbackSharedAllocator(t *testing.T) {
	env := newStageTestEnv(t)
	ctx := env.ctx
	chatID := env.createChat(t, "Rollback Slots")
	main := MainPosition(0)
	members := []Member{{ID: "1", Name: "Alice"}, {ID: "2", Name: "Bob"}}
	slots := PartyStageSlots(main, members, false)
	// Third slot collides with the first reserved position, forcing the chat
	// manager to reject it after the first two reservations succeeded.
	slots = append(slots, StageSlot{
		Stage: "party:3", Position: slots[0].Position, MemberID: "3", Kind: "party",
	})
	if got, err := ReserveStageSlots(ctx, env.chatMgr, chatID, slots); err == nil || got != nil {
		t.Fatalf("colliding reserve = %+v, %v, want conflict", got, err)
	}
	for _, st := range []string{"party:1", "party:2", "party:3"} {
		if _, ok := env.chatMgr.StageState(chatID, st); ok {
			t.Fatalf("stage %q leaked after rollback", st)
		}
	}
	if n := env.rowCount(t, chatID); n != 0 {
		t.Fatalf("rollback created chat rows: %d", n)
	}
	// Dropped positions are reusable.
	reused, err := ReserveStageSlots(ctx, env.chatMgr, chatID, slots[:1])
	if err != nil || len(reused) != 1 || reused[0].Position != 2000 {
		t.Fatalf("reuse after rollback = %+v, %v", reused, err)
	}
}
