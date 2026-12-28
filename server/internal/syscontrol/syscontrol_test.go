package syscontrol

import (
	"context"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/companion"
)

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func TestNewStatusAndListen(t *testing.T) {
	clock := &testClock{now: time.UnixMilli(1_700_000_000_000)}
	mgr := New("v1.2.3", "127.0.0.1:8080", clock.Now)
	st := mgr.Status(context.Background())
	if st.Version != "v1.2.3" || st.Listen != "127.0.0.1:8080" || st.StartedAt != clock.Now().UnixMilli() {
		t.Fatalf("initial status = %+v", st)
	}
	if st.RestartRequired || st.RestartReasons == nil || len(st.RestartReasons) != 0 {
		t.Fatalf("restart fields = %+v", st)
	}
	mgr.SetListen("127.0.0.1:9090")
	if got := mgr.Status(context.Background()).Listen; got != "127.0.0.1:9090" {
		t.Fatalf("SetListen = %q", got)
	}
}

func TestRestartReasonsIdempotentAndClear(t *testing.T) {
	mgr := New("v1", "addr", nil)
	ctx := context.Background()
	mgr.MarkRestartRequired("listen")
	mgr.MarkRestartRequired("listen")
	mgr.MarkRestartRequired("restore_pending")
	mgr.MarkRestartRequired("")
	st := mgr.Status(ctx)
	if !st.RestartRequired || len(st.RestartReasons) != 2 ||
		st.RestartReasons[0] != "listen" || st.RestartReasons[1] != "restore_pending" {
		t.Fatalf("reasons = %+v", st)
	}
	// Status returns a copy of reasons.
	st.RestartReasons[0] = "mutated"
	if got := mgr.Status(ctx).RestartReasons[0]; got != "listen" {
		t.Fatalf("status reasons mutated: %q", got)
	}
	mgr.ClearRestartRequired("listen")
	mgr.ClearRestartRequired("unknown")
	st = mgr.Status(ctx)
	if !st.RestartRequired || len(st.RestartReasons) != 1 || st.RestartReasons[0] != "restore_pending" {
		t.Fatalf("after clear = %+v", st)
	}
	mgr.ClearRestartRequired("restore_pending")
	st = mgr.Status(ctx)
	if st.RestartRequired || len(st.RestartReasons) != 0 {
		t.Fatalf("after clear all = %+v", st)
	}
}

func TestStatusProvidersAggregated(t *testing.T) {
	mgr := New("v9", "127.0.0.1:8080", nil)
	comp := companion.Status{Enabled: true, State: companion.StateRunning, Running: true, Liveness: true, Ready: true}
	compression := CompressionStatus{
		Enabled: true, Ready: true,
		Engines: []CompressionEngineStatus{
			{ID: "server", Enabled: true, Ready: true},
			{ID: "browser", Enabled: true, Ready: false},
		},
	}
	type pending struct {
		Source string `json:"source"`
	}
	pendingVal := pending{Source: "backup-1"}
	pendingPresent := true
	var pendingErr error
	var pendingArg any = pendingVal

	mgr.SetCompanionStatus(func() companion.Status { return comp })
	mgr.SetCompressionStatus(func() CompressionStatus { return compression })
	mgr.SetPendingRestore(func() (any, bool, error) {
		return pendingArg, pendingPresent, pendingErr
	})
	st := mgr.Status(context.Background())
	if st.Companion.State != companion.StateRunning || !st.Companion.Ready ||
		!st.Compression.Enabled || !st.Compression.Ready {
		t.Fatalf("provider status = %+v", st)
	}
	if len(st.Compression.Engines) != 2 || st.Compression.Engines[0].ID != "server" ||
		!st.Compression.Engines[0].Enabled || !st.Compression.Engines[0].Ready ||
		st.Compression.Engines[1].ID != "browser" || !st.Compression.Engines[1].Enabled || st.Compression.Engines[1].Ready {
		t.Fatalf("compression engines = %+v", st.Compression.Engines)
	}
	if got, ok := st.PendingRestore.(pending); !ok || got.Source != "backup-1" {
		t.Fatalf("pending restore = %#v", st.PendingRestore)
	}

	// Providers are read dynamically (no cached second copy).
	comp.State = companion.StateUnready
	comp.Ready = false
	compression.Ready = false
	pendingPresent = false
	st = mgr.Status(context.Background())
	if st.Companion.State != companion.StateUnready || st.Companion.Ready ||
		st.Compression.Ready || st.PendingRestore != nil {
		t.Fatalf("dynamic provider status = %+v", st)
	}

	pendingPresent = true
	pendingErr = errTest
	st = mgr.Status(context.Background())
	if st.PendingRestore != nil {
		t.Fatalf("pending error should omit value: %#v", st.PendingRestore)
	}
	pendingErr = nil
	pendingArg = nil
	pendingPresent = false
	if st := mgr.Status(context.Background()); st.PendingRestore != nil {
		t.Fatalf("nil pending = %#v", st.PendingRestore)
	}
}

var errTest = testError("pending failed")

type testError string

func (e testError) Error() string { return string(e) }

func TestRestartChannelsCoalesced(t *testing.T) {
	ctx := context.Background()
	mgr := New("v1", "addr", nil)
	ch := mgr.RestartRequested()
	select {
	case <-ch:
		t.Fatal("restart signaled before request")
	default:
	}
	mgr.RequestRestart()
	select {
	case <-ch:
	default:
		t.Fatal("RequestRestart did not close channel")
	}
	mgr.RequestRestart()
	if mgr.RestartRequested() != ch {
		t.Fatal("RestartRequested returned a different channel")
	}

	// Concurrent requests coalesce onto one closed channel.
	mgr2 := New("v1", "addr", nil)
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			mgr2.RequestRestart()
		}()
	}
	wg.Wait()
	select {
	case <-mgr2.RestartRequested():
	default:
		t.Fatal("concurrent requests did not signal")
	}

	// Without a listener to move, listening again is a restart.
	mgr3 := New("v1", "addr", nil)
	if err := mgr3.Relisten(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case <-mgr3.RestartRequested():
	default:
		t.Fatal("Relisten did not signal")
	}
}

func TestRelistenMovesWithoutRestart(t *testing.T) {
	ctx := context.Background()
	mgr := New("v1", "addr", nil)
	fail := errTest
	mgr.SetRelisten(func(context.Context) error { return fail })
	mgr.MarkRestartRequired("listen")
	if err := mgr.Relisten(ctx); err != errTest {
		t.Fatalf("err = %v", err)
	}
	if !mgr.Status(ctx).RestartRequired {
		t.Fatal("a failed move cleared its reason")
	}
	mgr.SetRelisten(func(context.Context) error { return nil })
	if err := mgr.Relisten(ctx); err != nil || mgr.Status(ctx).RestartRequired {
		t.Fatalf("err = %v, status = %+v", err, mgr.Status(ctx))
	}
	select {
	case <-mgr.RestartRequested():
		t.Fatal("moving asked for a restart")
	default:
	}
}

func TestSameAddress(t *testing.T) {
	for _, tc := range []struct {
		a, b string
		want bool
	}{
		{"0.0.0.0:80", "[::]:80", true},
		{":80", "0.0.0.0:80", true},
		{"0.0.0.0:80", "0.0.0.0:81", false},
		{"127.0.0.1:80", "0.0.0.0:80", false},
		{"127.0.0.1:80", "127.0.0.1:80", true},
	} {
		if got := SameAddress(tc.a, tc.b); got != tc.want {
			t.Errorf("SameAddress(%q, %q) = %v", tc.a, tc.b, got)
		}
	}
}

func TestConcurrentStatusAndUpdates(t *testing.T) {
	mgr := New("v1", "addr", nil)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 50; j++ {
				mgr.MarkRestartRequired("r")
				_ = mgr.Status(context.Background())
				mgr.ClearRestartRequired("r")
				mgr.SetListen("addr")
			}
		}(i)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for j := 0; j < 50; j++ {
			mgr.RequestRestart()
		}
	}()
	wg.Wait()
}
