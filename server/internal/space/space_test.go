package space_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/space"
)

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func newTestClock() *testClock {
	return &testClock{now: time.UnixMilli(1700000000000)}
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func loadShippedDefaults(t *testing.T) *defaults.Manager {
	t.Helper()
	dir := filepath.Join("..", "..", "defaults")
	d, err := defaults.Load(dir)
	if err != nil {
		t.Fatalf("defaults.Load(%q): %v", dir, err)
	}
	return d
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func TestPathHelpers(t *testing.T) {
	dataDir := t.TempDir()
	got := map[string]string{
		"profile dir": space.ProfileDir(dataDir, "acct1"),
		"profile db":  space.ProfileDBPath(dataDir, "acct1"),
		"chat dir":    space.ChatDir(dataDir, "acct1"),
		"secret key":  space.SecretKeyPath(dataDir, "acct1"),
	}
	want := map[string]string{
		"profile dir": filepath.Join(dataDir, "users", "acct1"),
		"profile db":  filepath.Join(dataDir, "users", "acct1", "profile.db"),
		"chat dir":    filepath.Join(dataDir, "users", "acct1", "chats"),
		"secret key":  filepath.Join(dataDir, "users", "acct1", "secret.key"),
	}
	for name := range want {
		if got[name] != want[name] {
			t.Errorf("%s = %q, want %q", name, got[name], want[name])
		}
	}
}

func TestLazyOpenMigratesAndSeeds(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	defs := loadShippedDefaults(t)
	clk := newTestClock()
	m := space.NewManager(dataDir, defs, clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acc-lazy"
	if fileExists(space.ProfileDir(dataDir, accountID)) {
		t.Fatal("space directory exists before first BeginUse")
	}

	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	if sp == nil {
		t.Fatal("BeginUse returned nil space")
	}
	if sp.AccountID != accountID {
		t.Fatalf("AccountID = %q, want %q", sp.AccountID, accountID)
	}
	if sp.DB == nil || sp.Profile == nil || sp.Seeds == nil || sp.Notify == nil {
		t.Fatal("BeginUse returned space with nil manager")
	}
	if sp.DB.Path() != space.ProfileDBPath(dataDir, accountID) {
		t.Fatalf("DB.Path() = %q, want %q", sp.DB.Path(), space.ProfileDBPath(dataDir, accountID))
	}
	if !fileExists(space.ProfileDBPath(dataDir, accountID)) {
		t.Fatal("profile.db was not created on first BeginUse")
	}
	if !fileExists(space.SecretKeyPath(dataDir, accountID)) {
		t.Fatal("secret.key was not created by space open")
	}

	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if snap.Revision == 0 {
		t.Fatal("profile config revision = 0, want seeded config")
	}
	shippedValues := defs.ProfileValues()
	for _, path := range []string{
		"generation.api_slots",
		"generation.connection_slots",
		"generation.max_global_jobs",
		"generation.max_chat_jobs",
	} {
		got, ok := config.GetPath(snap.Values, path)
		if !ok {
			t.Fatalf("seeded profile config missing %s", path)
		}
		want, ok := config.GetPath(shippedValues, path)
		if !ok {
			t.Fatalf("shipped defaults missing %s", path)
		}
		if got != want {
			t.Fatalf("%s = %v, want shipped %v", path, got, want)
		}
	}

	prov, err := sp.Seeds.Provenance(ctx)
	if err != nil {
		t.Fatalf("Provenance: %v", err)
	}
	if len(prov) == 0 {
		t.Fatal("Provenance returned no leaves for shipped defaults")
	}
	for _, p := range prov {
		if p.Status != "seeded" {
			t.Errorf("provenance %s.%s status = %q, want seeded", p.Unit, p.Path, p.Status)
		}
		if p.Unit == "promptbook" || p.Unit == "quick_replies" {
			// Their provenance tracks shipped library entries rather than
			// profile config leaves.
			continue
		}
		path := p.Path
		if strings.HasPrefix(path, "prompting.regex.") { // one rule of the list
			path = path[:strings.LastIndex(path, ".")]
		}
		if _, ok := config.GetPath(snap.Values, path); !ok {
			t.Errorf("provenance path %s missing from profile config", p.Path)
		}
		if p.UpdatedAt != clk.Now().UnixMilli() {
			t.Errorf("provenance %s updated_at = %d, want %d", p.Path, p.UpdatedAt, clk.Now().UnixMilli())
		}
	}
	release()

	// Manual edit survives close + reopen; ApplyMissing is idempotent and never
	// overwrites an edited leaf.
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{"generation": map[string]any{"api_slots": 5}}, nil); err != nil {
		t.Fatalf("Profile.Patch: %v", err)
	}
	release() // idempotent second call

	spSame, releaseSame, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse (second): %v", err)
	}
	if spSame != sp {
		t.Fatal("space reopened while still open and pinned")
	}
	releaseSame()

	if err := m.Close(ctx); err != nil {
		t.Fatalf("Manager.Close: %v", err)
	}

	m2 := space.NewManager(dataDir, defs, clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m2.Close(ctx) })
	spReopen, releaseReopen, err := m2.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse after reopen: %v", err)
	}
	defer releaseReopen()
	if spReopen == sp {
		t.Fatal("space pointer reused after Manager.Close")
	}
	reopened, err := spReopen.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get after reopen: %v", err)
	}
	if reopened.Revision != snap.Revision+1 {
		t.Fatalf("profile config revision after reopen = %d, want %d (ApplyMissing must not rewrite)", reopened.Revision, snap.Revision+1)
	}
	gotSlots, _ := config.GetPath(reopened.Values, "generation.api_slots")
	if gotSlots != float64(5) {
		t.Fatalf("edited generation.api_slots = %v, want 5 after reopen", gotSlots)
	}
	provReopen, err := spReopen.Seeds.Provenance(ctx)
	if err != nil {
		t.Fatalf("Provenance after reopen: %v", err)
	}
	foundEdited := false
	for _, p := range provReopen {
		if p.Path == "generation.api_slots" {
			foundEdited = true
			if p.Status != "edited" {
				t.Fatalf("generation.api_slots provenance = %q, want edited", p.Status)
			}
		} else if p.Status != "seeded" {
			t.Fatalf("%s provenance = %q, want seeded", p.Path, p.Status)
		}
	}
	if !foundEdited {
		t.Fatal("generation.api_slots provenance missing after reopen")
	}
}

func TestBeginUsePinsPreventsIdleClose(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: 10 * time.Minute})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp1, release1, err := m.BeginUse(ctx, "acct-pin")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}

	clk.Advance(11 * time.Minute)
	sp2, release2, err := m.BeginUse(ctx, "acct-pin")
	if err != nil {
		t.Fatalf("BeginUse while pinned: %v", err)
	}
	if sp2 != sp1 {
		t.Fatal("pinned space was replaced by idle sweep")
	}
	if _, err := sp2.Profile.Get(ctx); err != nil {
		t.Fatalf("pinned space DB unusable after TTL: %v", err)
	}
	release2()
	release1()

	// Both releases dropped busy to zero; idle TTL measured from release time.
	clk.Advance(9 * time.Minute)
	sp3, release3, err := m.BeginUse(ctx, "acct-pin")
	if err != nil {
		t.Fatalf("BeginUse before TTL expiry: %v", err)
	}
	if sp3 != sp1 {
		t.Fatal("space closed before IdleTTL elapsed")
	}
	release3()

	clk.Advance(10 * time.Minute)
	sp4, release4, err := m.BeginUse(ctx, "acct-pin")
	if err != nil {
		t.Fatalf("BeginUse after TTL expiry: %v", err)
	}
	defer release4()
	if sp4 == sp1 {
		t.Fatal("space was not closed and reopened after IdleTTL")
	}
	if _, err := sp4.Profile.Get(ctx); err != nil {
		t.Fatalf("reopened space DB unusable: %v", err)
	}
}

func TestIdleSweepSkipsBusyAndClosesIdle(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: 5 * time.Minute})
	t.Cleanup(func() { _ = m.Close(ctx) })

	spA1, releaseA, err := m.BeginUse(ctx, "acct-a")
	if err != nil {
		t.Fatalf("BeginUse A: %v", err)
	}
	releaseA()

	clk.Advance(4 * time.Minute)
	spB1, releaseB, err := m.BeginUse(ctx, "acct-b")
	if err != nil {
		t.Fatalf("BeginUse B: %v", err)
	}
	releaseB() // A idle 4m (<5m), B just used

	clk.Advance(2 * time.Minute)
	spB2, releaseB2, err := m.BeginUse(ctx, "acct-b")
	if err != nil {
		t.Fatalf("BeginUse B second: %v", err)
	}
	if spB2 != spB1 {
		t.Fatal("B was swept before its idle TTL elapsed")
	}
	releaseB2() // A idle 6m >= 5m, closed by sweep; B lastUsed refreshed

	spA2, releaseA2, err := m.BeginUse(ctx, "acct-a")
	if err != nil {
		t.Fatalf("BeginUse A reopen: %v", err)
	}
	defer releaseA2()
	if spA2 == spA1 {
		t.Fatal("A was not closed by idle sweep")
	}
	if _, err := spA2.Profile.Get(ctx); err != nil {
		t.Fatalf("A reopened DB unusable: %v", err)
	}

	spB3, releaseB3, err := m.BeginUse(ctx, "acct-b")
	if err != nil {
		t.Fatalf("BeginUse B third: %v", err)
	}
	defer releaseB3()
	if spB3 != spB1 {
		t.Fatal("B should still be open (idle < TTL)")
	}
}

func TestIdleSweepSkipsBusySpace(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Minute})
	t.Cleanup(func() { _ = m.Close(ctx) })

	spA, releaseA, err := m.BeginUse(ctx, "acct-busy")
	if err != nil {
		t.Fatalf("BeginUse A: %v", err)
	}
	clk.Advance(10 * time.Minute)

	// Opening B triggers a sweep; A is pinned so it must stay open.
	spB, releaseB, err := m.BeginUse(ctx, "acct-other")
	if err != nil {
		t.Fatalf("BeginUse B: %v", err)
	}
	releaseB()

	spA2, releaseA2, err := m.BeginUse(ctx, "acct-busy")
	if err != nil {
		t.Fatalf("BeginUse A again: %v", err)
	}
	if spA2 != spA {
		t.Fatal("busy space was closed by idle sweep")
	}
	if spB == spA {
		t.Fatal("distinct accounts share a space")
	}
	releaseA2()
	releaseA()
}

func TestIdleTTLDisabled(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: 0})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp1, release1, err := m.BeginUse(ctx, "acct-none")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	release1()
	clk.Advance(24 * time.Hour)
	sp2, release2, err := m.BeginUse(ctx, "acct-none")
	if err != nil {
		t.Fatalf("BeginUse second: %v", err)
	}
	defer release2()
	if sp2 != sp1 {
		t.Fatal("IdleTTL <= 0 must disable idle sweeping")
	}
}

func TestDeleteRefusesBusyThenRemovesAndReopens(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	defs := loadShippedDefaults(t)
	clk := newTestClock()
	m := space.NewManager(dataDir, defs, clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-del"
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	events, unsub := sp.Notify.Subscribe("space")
	defer unsub()

	if err := m.Delete(ctx, accountID); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("Delete while pinned = %v, want apperr.Busy", err)
	}
	if !fileExists(space.ProfileDir(dataDir, accountID)) {
		t.Fatal("rejected Delete removed space directory")
	}
	if _, err := sp.Profile.Get(ctx); err != nil {
		t.Fatalf("pinned space unusable after rejected Delete: %v", err)
	}
	_ = events

	release()
	if err := m.Delete(ctx, accountID); err != nil {
		t.Fatalf("Delete after release: %v", err)
	}
	if fileExists(space.ProfileDir(dataDir, accountID)) {
		t.Fatal("space directory still exists after Delete")
	}
	if _, ok := <-events; ok {
		t.Fatal("notify subscriber channel not closed on space Close/Delete")
	}
	if _, err := sp.Profile.Get(ctx); err == nil {
		t.Fatal("profile DB still usable after Delete closed it")
	}
	if err := m.Delete(ctx, accountID); err != nil {
		t.Fatalf("second Delete (idempotent) = %v, want nil", err)
	}
	if err := m.Delete(ctx, "never-opened"); err != nil {
		t.Fatalf("Delete absent account = %v, want nil", err)
	}

	for _, bad := range []string{"", ".", "..", "../x", "a/b", `a\b`, ".hidden", "trail.", "a:b", "a\x00b"} {
		if err := m.Delete(ctx, bad); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("Delete(%q) = %v, want validation error", bad, err)
		}
		if _, _, err := m.BeginUse(ctx, bad); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("BeginUse(%q) = %v, want validation error", bad, err)
		}
	}

	// Reopen after delete recreates a clean seeded space.
	sp2, release2, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse after delete: %v", err)
	}
	if sp2 == sp {
		t.Fatal("space pointer reused after Delete")
	}
	snap, err := sp2.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get after delete/reopen: %v", err)
	}
	if snap.Revision == 0 {
		t.Fatal("clean reopened profile config revision = 0, want seeded config")
	}
	prov, err := sp2.Seeds.Provenance(ctx)
	if err != nil {
		t.Fatalf("Provenance after delete/reopen: %v", err)
	}
	if len(prov) == 0 {
		t.Fatal("reopened space not seeded")
	}
	for _, p := range prov {
		if p.Status != "seeded" {
			t.Errorf("provenance %s after reopen = %q, want seeded", p.Path, p.Status)
		}
	}
	release2()
	if err := m.Delete(ctx, accountID); err != nil {
		t.Fatalf("final Delete: %v", err)
	}
}

func TestReleaseIdempotent(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: 5 * time.Minute})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp1, release1, err := m.BeginUse(ctx, "acct-rel")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	release1()
	release1()

	// If release had decremented the busy counter twice, busy would be -1 and
	// this new pin would leave it at 0, letting Delete succeed.
	sp2, release2, err := m.BeginUse(ctx, "acct-rel")
	if err != nil {
		t.Fatalf("BeginUse second: %v", err)
	}
	if sp2 != sp1 {
		t.Fatal("space changed between BeginUse calls")
	}
	if err := m.Delete(ctx, "acct-rel"); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("Delete after double release + repin = %v, want apperr.Busy", err)
	}
	release2()

	// Idle sweep still works after idempotent releases.
	clk.Advance(6 * time.Minute)
	sp3, release3, err := m.BeginUse(ctx, "acct-rel")
	if err != nil {
		t.Fatalf("BeginUse third: %v", err)
	}
	if sp3 == sp1 {
		t.Fatal("space identity unexpectedly cached; sweep did not fire or test invalid")
	}
	release3()
	if err := m.Delete(ctx, "acct-rel"); err != nil {
		t.Fatalf("Delete after release: %v", err)
	}
}

func TestConcurrentBeginUseAndNotify(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const accountID = "acct-concurrent"
	const workers = 12
	const iterations = 15

	spaces := make(chan *space.Space, workers*iterations)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		w := w
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < iterations; i++ {
				sp, release, err := m.BeginUse(ctx, accountID)
				if err != nil {
					t.Errorf("worker %d BeginUse: %v", w, err)
					return
				}
				spaces <- sp
				if _, err := sp.Profile.Get(ctx); err != nil {
					t.Errorf("worker %d Profile.Get: %v", w, err)
				}
				ch, unsub := sp.Notify.Subscribe("hot")
				sp.Notify.Publish("hot", w*iterations+i)
				select {
				case _, ok := <-ch:
					if !ok {
						t.Errorf("worker %d subscriber closed unexpectedly", w)
					}
				default:
				}
				unsub()
				release()
				release() // idempotent under concurrency
			}
		}()
	}
	wg.Wait()
	close(spaces)

	var first *space.Space
	for sp := range spaces {
		if first == nil {
			first = sp
		} else if sp != first {
			t.Fatalf("concurrent BeginUse returned distinct spaces for one account")
		}
	}
	if first == nil {
		t.Fatal("no space opened")
	}
	if err := m.Delete(ctx, accountID); err != nil {
		t.Fatalf("Delete after concurrent use: %v", err)
	}
}

func TestNotifyBusPubSub(t *testing.T) {
	bus := space.NewNotifyBus()
	defer bus.Close()

	chA, unsubA := bus.Subscribe("chat:1")
	chB, unsubB := bus.Subscribe("chat:1")
	chOther, unsubOther := bus.Subscribe("chat:2")
	defer unsubOther()

	payload := map[string]int{"n": 1}
	bus.Publish("chat:1", payload)
	bus.Publish("chat:1", "two")

	for name, ch := range map[string]<-chan space.Event{"A": chA, "B": chB} {
		ev1 := receiveEvent(t, ch, name)
		if ev1.Topic != "chat:1" {
			t.Fatalf("%s event topic = %q, want chat:1", name, ev1.Topic)
		}
		if got, ok := ev1.Payload.(map[string]int); !ok || got["n"] != 1 {
			t.Fatalf("%s first payload = %#v", name, ev1.Payload)
		}
		ev2 := receiveEvent(t, ch, name)
		if ev2.Payload != "two" {
			t.Fatalf("%s second payload = %#v, want two", name, ev2.Payload)
		}
	}

	select {
	case ev := <-chOther:
		t.Fatalf("unexpected event on other topic: %#v", ev)
	default:
	}

	unsubA()
	unsubA() // idempotent
	if _, ok := <-chA; ok {
		t.Fatal("unsubscribed channel not closed")
	}
	bus.Publish("chat:1", "three")
	ev3 := receiveEvent(t, chB, "B")
	if ev3.Payload != "three" {
		t.Fatalf("B payload after A unsubscribe = %#v, want three", ev3.Payload)
	}
	if ev, ok := <-chA; ok {
		t.Fatalf("unsubscribed channel received event: %#v", ev)
	}
	unsubB()
}

func TestNotifyBusOverflowNonBlocking(t *testing.T) {
	bus := space.NewNotifyBus()
	defer bus.Close()

	ch, unsub := bus.Subscribe("t")
	defer unsub()
	for i := 0; i < space.NotifyBufferSize+10; i++ {
		bus.Publish("t", i)
	}
	count := 0
	for {
		select {
		case ev := <-ch:
			if ev.Payload != count {
				t.Fatalf("event %d payload = %v, want %d", count, ev.Payload, count)
			}
			count++
		default:
			if count != space.NotifyBufferSize {
				t.Fatalf("buffered events = %d, want %d", count, space.NotifyBufferSize)
			}
			return
		}
	}
}

func TestNotifyBusClose(t *testing.T) {
	bus := space.NewNotifyBus()
	ch1, unsub1 := bus.Subscribe("t")

	bus.Close()
	bus.Close() // idempotent
	if _, ok := <-ch1; ok {
		t.Fatal("subscriber channel not closed by Bus.Close")
	}
	unsub1() // must not panic after Bus.Close

	bus.Publish("t", "ignored") // no-op on closed bus

	ch2, unsub2 := bus.Subscribe("t")
	if _, ok := <-ch2; ok {
		t.Fatal("Subscribe on closed bus must return a closed channel")
	}
	unsub2()
}

func TestNotifyBusConcurrentPublishSubscribe(t *testing.T) {
	bus := space.NewNotifyBus()
	defer bus.Close()

	var wg sync.WaitGroup
	for w := 0; w < 6; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				bus.Publish("hot", w*100+i)
			}
		}(w)
	}
	for w := 0; w < 6; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				ch, unsub := bus.Subscribe("hot")
				for j := 0; j < 4; j++ {
					select {
					case _, ok := <-ch:
						if !ok {
							break
						}
					default:
					}
				}
				unsub()
				unsub()
			}
		}()
	}
	wg.Wait()
}

func receiveEvent(t *testing.T, ch <-chan space.Event, name string) space.Event {
	t.Helper()
	select {
	case ev, ok := <-ch:
		if !ok {
			t.Fatalf("%s channel closed unexpectedly", name)
		}
		return ev
	default:
		t.Fatalf("%s channel has no buffered event", name)
		return space.Event{}
	}
}
