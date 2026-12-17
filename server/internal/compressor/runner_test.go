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
		Provider:        "auto",
		Endpoint:        "",
		Model:           "m",
		Quantize:        "auto",
		Timeout:         time.Second,
		ForceTokens:     []string{"\n"},
		DropConsecutive: true,
	}
}

func TestRunnerTickDisabledAndOff(t *testing.T) {
	scanCalls := 0
	healthyCalls := 0
	logs := &runnerLog{}
	for _, cfg := range []Config{
		{Enabled: false, Rate: 0.65},
		{Enabled: true, Rate: 0},
	} {
		runner := NewRunner(
			func(context.Context) (Config, error) { return cfg, nil },
			func(context.Context) bool { healthyCalls++; return true },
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

func TestRunnerTickSelectsProviders(t *testing.T) {
	logs := &runnerLog{}
	var gotProviders []string
	var gotCfg Config
	healthy := false
	runner := NewRunner(
		func(context.Context) (Config, error) { return enabledCfg(), nil },
		func(context.Context) bool { return healthy },
		func(_ context.Context, cfg Config, p Provider) error {
			gotCfg = cfg
			gotProviders = append(gotProviders, p.Name())
			return nil
		},
		nil,
		logs.logf,
	)
	runner.tick(context.Background())
	healthy = true
	runner.tick(context.Background())
	cfg := enabledCfg()
	cfg.Endpoint = "http://127.0.0.1:1"
	runner.cfg = func(context.Context) (Config, error) { return cfg, nil }
	runner.tick(context.Background())
	if len(gotProviders) != 3 || gotProviders[0] != "heuristic" || gotProviders[1] != "heuristic" || gotProviders[2] != "llmlingua2" {
		t.Fatalf("providers = %v", gotProviders)
	}
	if gotCfg.Rate != 0.5 || gotCfg.KeepTurns != 8 {
		t.Fatalf("scan config = %+v", gotCfg)
	}
}

func TestRunnerProviderFailoverToHeuristic(t *testing.T) {
	var fail int32 = 1
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.LoadInt32(&fail) == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"sidecar compressed"}`))
	}))
	defer srv.Close()
	logs := &runnerLog{}
	cfg := enabledCfg()
	cfg.Endpoint = srv.URL
	text := "The Dragon sleeps in the 2042 cave, and Alice waits!"
	var gotOut string
	var gotErr error
	var providerNameAfter string
	var primaryOut string
	var primaryErr error
	var primaryNameAfter string
	runner := NewRunner(
		func(context.Context) (Config, error) { return cfg, nil },
		func(context.Context) bool { return true },
		func(ctx context.Context, cfg Config, p Provider) error {
			if p.Name() != "llmlingua2" {
				t.Fatalf("provider name = %q", p.Name())
			}
			gotOut, gotErr = p.Compress(ctx, text, cfg.Rate)
			providerNameAfter = p.Name()
			atomic.StoreInt32(&fail, 0)
			primaryOut, primaryErr = p.Compress(ctx, text, cfg.Rate)
			primaryNameAfter = p.Name()
			return nil
		},
		nil,
		logs.logf,
	)
	runner.tick(context.Background())
	if gotErr != nil {
		t.Fatalf("failover should return heuristic result, err=%v", gotErr)
	}
	want, _ := (Heuristic{}).Compress(context.Background(), text, cfg.Rate)
	if gotOut != want {
		t.Fatalf("failover output = %q want %q", gotOut, want)
	}
	if providerNameAfter != "heuristic" {
		t.Fatalf("provider name after fallback = %q, want heuristic", providerNameAfter)
	}
	if primaryErr != nil || primaryOut != "sidecar compressed" {
		t.Fatalf("primary retry = %q, %v", primaryOut, primaryErr)
	}
	if primaryNameAfter != "llmlingua2" {
		t.Fatalf("provider name after primary success = %q, want llmlingua2", primaryNameAfter)
	}
	if !strings.Contains(logs.text(), "llmlingua2 failed") || !strings.Contains(logs.text(), "using heuristic") {
		t.Fatalf("logs = %s", logs.text())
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
		func(context.Context) bool { return false },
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
		nil,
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
		nil,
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
		func(context.Context) bool { return false },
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
		func(context.Context) bool { return false },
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
