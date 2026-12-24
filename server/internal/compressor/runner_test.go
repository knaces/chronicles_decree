package compressor

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type runnerLog struct {
	mu    sync.Mutex
	lines []string
}

func (l *runnerLog) logf(format string, args ...any) {
	l.mu.Lock()
	l.lines = append(l.lines, strings.TrimSpace(fmt.Sprintf(format, args...)))
	l.mu.Unlock()
}

func (l *runnerLog) text() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(l.lines, "\n")
}

func enabledCfg() Config {
	return Config{
		Enabled:         true,
		Rate:            0.5,
		KeepTurns:       8,
		MinChars:        20,
		MaxPerScan:      4,
		Endpoint:        "http://127.0.0.1:1",
		Model:           "m",
		Quantize:        "auto",
		Timeout:         time.Second,
		ForceTokens:     []string{"\n"},
		DropConsecutive: true,
		Engines:         []EngineConfig{{ID: "server", Enabled: true}},
	}
}

func sidecarUp(context.Context, string) (bool, string) { return true, "" }

func TestRunnerTickDisabledAndOff(t *testing.T) {
	scanCalls := 0
	healthyCalls := 0
	logs := &runnerLog{}
	for _, cfg := range []Config{
		{Enabled: false, Rate: 0.65},
		{Enabled: true, Rate: 0, Engines: []EngineConfig{{ID: "server", Enabled: true}}},
		{Enabled: true, Rate: 0.65, Engines: []EngineConfig{{ID: "browser", Enabled: true}}},
	} {
		runner := NewRunner(
			func(context.Context) (Config, error) { return cfg, nil },
			func(context.Context, string) (bool, string) { healthyCalls++; return true, "" },
			func(context.Context, Config, Provider) error { scanCalls++; return nil },
			nil,
			logs.logf,
		)
		runner.tick(context.Background())
	}
	if scanCalls != 0 || healthyCalls != 0 {
		t.Fatalf("disabled/off invoked scan=%d healthy=%d", scanCalls, healthyCalls)
	}
}

func TestRunnerScansOnlyWhileSidecarIsUp(t *testing.T) {
	up := false
	scans := 0
	runner := NewRunner(
		func(context.Context) (Config, error) { return enabledCfg(), nil },
		func(_ context.Context, endpoint string) (bool, string) {
			if endpoint != "http://127.0.0.1:1" {
				t.Fatalf("health asked for %q", endpoint)
			}
			return up, "down"
		},
		func(_ context.Context, cfg Config, p Provider) error {
			scans++
			if cfg.KeepTurns != 8 || p.Name() != "llmlingua2" {
				t.Fatalf("scan cfg=%+v provider=%q", cfg, p.Name())
			}
			return nil
		},
		nil,
		(&runnerLog{}).logf,
	)
	runner.tick(context.Background())
	if scans != 0 {
		t.Fatal("scanned without a usable sidecar")
	}
	if ready, reason := runner.ServerReady(context.Background(), enabledCfg()); ready || reason != "down" {
		t.Fatalf("ServerReady = %v, %q", ready, reason)
	}
	up = true
	runner.tick(context.Background())
	if scans != 1 {
		t.Fatalf("scans after recovery = %d, want 1", scans)
	}
}

// Failures pause the server engine with one log line, and it always resumes.
func TestRunnerPausesAndRetriesAfterFailures(t *testing.T) {
	var status, calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&calls, 1)
		if code := atomic.LoadInt32(&status); code != http.StatusOK {
			w.WriteHeader(int(code))
			_, _ = w.Write([]byte(`{"error":"sidecar says no"}`))
			return
		}
		_, _ = w.Write([]byte(`{"text":"short"}`))
	}))
	defer srv.Close()
	now := time.Unix(1000, 0)
	logs := &runnerLog{}
	cfg := enabledCfg()
	cfg.Endpoint = srv.URL
	var errs []error
	runner := NewRunner(
		func(context.Context) (Config, error) { return cfg, nil },
		sidecarUp,
		func(ctx context.Context, cfg Config, p Provider) error {
			errs = nil
			for range 5 {
				out, err := p.Compress(ctx, "text", cfg.Rate)
				errs = append(errs, err)
				if err != nil && out != "text" {
					t.Fatalf("failed call returned %q", out)
				}
				if errors.Is(err, ErrUnavailable) {
					return nil
				}
			}
			return nil
		},
		func() time.Time { return now },
		logs.logf,
	)
	tick := func(code, wantCalls int) {
		t.Helper()
		atomic.StoreInt32(&status, int32(code))
		atomic.StoreInt32(&calls, 0)
		runner.tick(context.Background())
		if got := int(atomic.LoadInt32(&calls)); got != wantCalls {
			t.Fatalf("status %d: calls = %d, want %d (errs %v)", code, got, wantCalls, errs)
		}
	}
	// Still loading: one request, a short pause, no growth.
	tick(503, 1)
	if ready, reason := runner.ServerReady(context.Background(), cfg); ready || !strings.Contains(reason, "sidecar says no") {
		t.Fatalf("paused ServerReady = %v, %q", ready, reason)
	}
	tick(503, 0)
	now = now.Add(notReadyPause)
	tick(503, 1)
	now = now.Add(notReadyPause)
	if got := strings.Count(logs.text(), "sidecar says no"); got != 1 {
		t.Fatalf("log lines = %d, want 1:\n%s", got, logs.text())
	}
	// Request errors may belong to one text, so three in a row pause.
	tick(500, 3)
	now = now.Add(minFailurePause)
	tick(500, 3)
	now = now.Add(minFailurePause)
	tick(500, 0) // the second pause is longer
	now = now.Add(minFailurePause)
	tick(200, 5)
	if ready, _ := runner.ServerReady(context.Background(), cfg); !ready {
		t.Fatal("success did not clear the pause")
	}
	// A changed model is tried at once.
	tick(500, 3)
	cfg.Model = "other"
	tick(200, 5)
}

func TestLLMLinguaUnreachableIsUnavailable(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	_, err := NewLLMLingua(srv.URL, LLMLinguaOptions{Timeout: 5 * time.Second}).Compress(context.Background(), "text", 0.5)
	if !errors.Is(err, ErrUnavailable) || errors.Is(err, errNotReady) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
}

func TestRunnerOverlapSkipsWhileScanRunning(t *testing.T) {
	logs := &runnerLog{}
	cfg := enabledCfg()
	started := make(chan struct{})
	release := make(chan struct{})
	done := make(chan struct{})
	var calls int32
	runner := NewRunner(
		func(context.Context) (Config, error) { return cfg, nil },
		sidecarUp,
		func(context.Context, Config, Provider) error {
			if atomic.AddInt32(&calls, 1) == 1 {
				close(started)
				<-release
			}
			return nil
		},
		nil,
		logs.logf,
	)
	go func() {
		runner.tick(context.Background())
		close(done)
	}()
	<-started
	runner.tick(context.Background()) // must skip while the first scan is running
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("overlapping scan ran: calls=%d", got)
	}
	close(release)
	<-done
	runner.tick(context.Background())
	if got := atomic.LoadInt32(&calls); got != 2 {
		t.Fatalf("scan after completion = %d", got)
	}
}

func TestRunnerConfigAndScanErrorsLogged(t *testing.T) {
	logs := &runnerLog{}
	cfgErr := errors.New("config broke")
	runner := NewRunner(
		func(context.Context) (Config, error) { return Config{}, cfgErr },
		nil,
		func(context.Context, Config, Provider) error {
			t.Fatal("scan must not run on config error")
			return nil
		},
		nil,
		logs.logf,
	)
	runner.tick(context.Background())
	if !strings.Contains(logs.text(), "config unavailable: config broke") {
		t.Fatalf("logs = %s", logs.text())
	}

	logs2 := &runnerLog{}
	runner2 := NewRunner(
		func(context.Context) (Config, error) { return enabledCfg(), nil },
		sidecarUp,
		func(context.Context, Config, Provider) error { return errors.New("scan boom") },
		nil,
		logs2.logf,
	)
	runner2.tick(context.Background())
	if !strings.Contains(logs2.text(), "scan: scan boom") {
		t.Fatalf("logs = %s", logs2.text())
	}

	logs3 := &runnerLog{}
	runner3 := NewRunner(
		func(context.Context) (Config, error) { return enabledCfg(), nil },
		sidecarUp,
		func(context.Context, Config, Provider) error { return context.Canceled },
		nil,
		logs3.logf,
	)
	runner3.tick(context.Background())
	if logs3.text() != "" {
		t.Fatalf("canceled scan logged: %s", logs3.text())
	}
}

func TestRunnerCloseCancelsInFlightAndIdempotent(t *testing.T) {
	logs := &runnerLog{}
	cfg := enabledCfg()
	started := make(chan struct{})
	canceled := make(chan struct{})
	runner := NewRunner(
		func(context.Context) (Config, error) { return cfg, nil },
		sidecarUp,
		func(ctx context.Context, _ Config, _ Provider) error {
			close(started)
			<-ctx.Done()
			close(canceled)
			return ctx.Err()
		},
		nil,
		logs.logf,
	)
	runner.tickEvery = time.Hour
	runner.Start()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("scan did not start")
	}
	closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := runner.Close(closeCtx); err != nil {
		t.Fatalf("Close: %v", err)
	}
	select {
	case <-canceled:
	default:
		t.Fatal("in-flight scan context was not canceled")
	}
	if err := runner.Close(context.Background()); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if err := NewRunner(nil, nil, nil, nil, nil).Close(context.Background()); err != nil {
		t.Fatalf("close before start: %v", err)
	}
}

func TestRunnerEnqueueWakesLoop(t *testing.T) {
	logs := &runnerLog{}
	cfg := enabledCfg()
	scans := make(chan struct{}, 4)
	var count int32
	runner := NewRunner(
		func(context.Context) (Config, error) { return cfg, nil },
		sidecarUp,
		func(context.Context, Config, Provider) error {
			atomic.AddInt32(&count, 1)
			scans <- struct{}{}
			return nil
		},
		nil,
		logs.logf,
	)
	runner.tickEvery = time.Hour
	runner.Start()
	select {
	case <-scans:
	case <-time.After(2 * time.Second):
		t.Fatal("initial scan did not run")
	}
	runner.Enqueue("acct-1")
	select {
	case <-scans:
	case <-time.After(2 * time.Second):
		t.Fatal("enqueue did not wake loop")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := runner.Close(ctx); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if got := atomic.LoadInt32(&count); got != 2 {
		t.Fatalf("scan count = %d", got)
	}
	runner.Enqueue("after-close") // must not panic or block
}
