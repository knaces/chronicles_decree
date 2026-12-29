package companion

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestSwitchedOffNeitherStartsNorLooks(t *testing.T) {
	ctx := context.Background()
	h := newSupervisorHarness(t, true, 0)
	h.probe.set(Health{}, errors.New("connection refused"))
	h.step()
	if h.launcher.specCount() != 1 {
		t.Fatalf("launches = %d", h.launcher.specCount())
	}
	if err := h.mgr.SetUsed(ctx, false); err != nil {
		t.Fatal(err)
	}
	if len(h.shutdown.snapshot()) != 1 {
		t.Fatal("the running sidecar was not ended")
	}
	probed := false
	h.mgr.probe = func(context.Context) (Health, error) {
		probed = true
		return readyHealth(), nil
	}
	h.step()
	if h.mgr.Healthy(ctx) || probed || h.launcher.specCount() != 1 {
		t.Fatalf("switched off: probed %v, launches %d", probed, h.launcher.specCount())
	}
	if st := h.mgr.Status(); st.State != StateOff || st.Running {
		t.Fatalf("status = %+v", st)
	}
	if ok, reason := h.mgr.Available(ctx, h.mgr.endpoint); ok || !strings.Contains(reason, "switched off") {
		t.Fatalf("available = %v, %q", ok, reason)
	}
	if _, err := h.mgr.Embedder("").Embed(ctx, []string{"a"}, false); !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), "switched off") {
		t.Fatalf("embed err = %v", err)
	}
	if _, err := h.mgr.StartManaged(ctx); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("start err = %v", err)
	}
	if err := h.mgr.SetUsed(ctx, true); err != nil {
		t.Fatal(err)
	}
	if st := h.mgr.Status(); st.State != StateExternal {
		t.Fatalf("status after switching on = %+v", st)
	}
	_ = h.mgr.Close(ctx)
}

func TestOffFromTheConfigStaysQuiet(t *testing.T) {
	logs := &logCapture{}
	m := New(Config{Off: true, Enabled: true, Host: "192.168.1.50", Port: 9000}, nil, logs.logf)
	m.probe = func(context.Context) (Health, error) {
		t.Error("looked for a sidecar")
		return Health{}, nil
	}
	m.step(context.Background())
	if st := m.Status(); st.State != StateOff || len(logs.lines) != 0 {
		t.Fatalf("status = %+v, log %v", st, logs.lines)
	}
}
