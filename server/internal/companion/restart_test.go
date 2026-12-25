package companion

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCrashAfterHealthBacksOff(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	ctx := context.Background()
	launchedInHour := 0
	for i := 0; i < 240; i++ { // one hour of 15 s steps
		n := h.launcher.specCount()
		h.mgr.step(ctx)
		if h.launcher.specCount() > n { // new process answers /health, then dies loading the model
			h.probe.set(Health{Ready: true}, nil)
			h.clock.Advance(15 * time.Second)
			h.mgr.step(ctx)
			h.launcher.process(h.launcher.specCount() - 1).exited(errors.New("exit status 3221225477"))
			h.probe.set(Health{}, errors.New("refused"))
			launchedInHour++
		}
		h.clock.Advance(15 * time.Second)
	}
	if launchedInHour > 20 {
		t.Fatalf("%d launches, failures=%d backoff=%s", launchedInHour, h.mgr.failures, h.mgr.backoff)
	}
}

func TestOneMissedProbeKeepsSidecar(t *testing.T) {
	h := newSupervisorHarness(t, true, 20*time.Second)
	ctx := context.Background()
	h.mgr.step(ctx)
	h.probe.set(Health{Ready: true}, nil)
	for i := 0; i < 10; i++ {
		h.clock.Advance(15 * time.Second)
		h.mgr.step(ctx)
	}
	h.probe.set(Health{}, context.DeadlineExceeded)
	h.clock.Advance(15 * time.Second)
	h.mgr.step(ctx)
	if h.launcher.process(0).wasKilled() {
		t.Fatal("healthy sidecar killed after one missed probe")
	}
}

func TestInterruptedInstallIsNotReady(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"@huggingface/transformers", "onnxruntime-node", "js-tiktoken"} {
		p := filepath.Join(dir, "node_modules", n)
		os.MkdirAll(p, 0o755)
		os.WriteFile(filepath.Join(p, "package.json"), []byte("{}"), 0o644)
	}
	os.MkdirAll(filepath.Join(dir, "dist"), 0o755)
	script := filepath.Join(dir, "dist", scriptName)
	os.WriteFile(script, nil, 0o644)
	probe := NodeProbe{LookPath: func(string) (string, error) { return "node", nil }, Run: func(context.Context, string, ...string) ([]byte, error) { return []byte("v22.1.0"), nil }}
	// no node_modules/.package-lock.json (npm writes it last), no other package, no native binary
	if n := ResolveNodeWith(script, "", probe); n.Note == "" {
		t.Fatal("interrupted npm ci is reported as ready")
	}
}
