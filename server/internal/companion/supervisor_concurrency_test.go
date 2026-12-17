package companion

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCompanionLaunchEnvCarriesShutdownToken(t *testing.T) {
	env := companionLaunchEnv(launchSpec{ShutdownToken: "secret-token"}, []string{"BASE=1"})
	found := false
	for _, entry := range env {
		if entry == EnvShutdownToken+"=secret-token" {
			found = true
		}
	}
	if !found {
		t.Fatalf("launch env missing shutdown token: %v", env)
	}
	if env[0] != "BASE=1" {
		t.Fatalf("base env dropped: %v", env)
	}
	noToken := companionLaunchEnv(launchSpec{}, nil)
	for _, entry := range noToken {
		if entry == EnvShutdownToken+"=" {
			t.Fatalf("empty token should not be exported: %v", noToken)
		}
	}
}

func TestManagerSerializesControlStepAndProbes(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	var calls atomic.Int64
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	h.mgr.probe = func(context.Context) (Health, error) {
		calls.Add(1)
		once.Do(func() { close(entered) })
		<-release
		return Health{}, errors.New("down")
	}
	stepDone := make(chan struct{})
	go func() {
		h.step()
		close(stepDone)
	}()
	<-entered

	healthyDone := make(chan bool, 1)
	go func() { healthyDone <- h.mgr.Healthy(context.Background()) }()
	startDone := make(chan error, 1)
	go func() {
		_, err := h.mgr.StartManaged(context.Background())
		startDone <- err
	}()
	select {
	case <-healthyDone:
		t.Fatal("Healthy completed while step held the operation lock")
	case <-startDone:
		t.Fatal("StartManaged completed while step held the operation lock")
	case <-time.After(50 * time.Millisecond):
	}

	close(release)
	<-stepDone
	select {
	case <-healthyDone:
	case <-time.After(2 * time.Second):
		t.Fatal("Healthy did not complete after step")
	}
	if err := <-startDone; err != nil {
		t.Fatalf("StartManaged after step: %v", err)
	}
	if h.launcher.specCount() != 1 {
		t.Fatalf("concurrent step/control launched %d children, want 1", h.launcher.specCount())
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("probe calls = %d, want 1", got)
	}
	if err := h.mgr.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
}

func TestManagerSingleFlightHealthyProbes(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	var calls atomic.Int64
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	h.mgr.probe = func(context.Context) (Health, error) {
		calls.Add(1)
		once.Do(func() { close(entered) })
		<-release
		return readyHealth(), nil
	}
	results := make(chan bool, 2)
	go func() { results <- h.mgr.Healthy(context.Background()) }()
	<-entered
	go func() { results <- h.mgr.Healthy(context.Background()) }()
	time.Sleep(30 * time.Millisecond)
	if got := calls.Load(); got != 1 {
		t.Fatalf("concurrent Healthy probes = %d, want 1 in flight", got)
	}
	close(release)
	for i := 0; i < 2; i++ {
		select {
		case ok := <-results:
			if !ok {
				t.Fatal("Healthy returned false")
			}
		case <-time.After(2 * time.Second):
			t.Fatal("Healthy did not return")
		}
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("total probe calls = %d, want 1 (cached after first)", got)
	}
}

func TestManagerConcurrentControlsLaunchOnce(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	h.probe.set(Health{}, errors.New("down"))
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = h.mgr.StartManaged(context.Background())
		}()
	}
	wg.Wait()
	if h.launcher.specCount() != 1 {
		t.Fatalf("concurrent StartManaged launched %d children, want 1", h.launcher.specCount())
	}
	if err := h.mgr.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
}

func TestManagerCloseBlocksProbeAndPreventsPostCloseStatusWrites(t *testing.T) {
	h := newSupervisorHarness(t, true, 120*time.Second)
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	var calls atomic.Int64
	h.mgr.probe = func(context.Context) (Health, error) {
		calls.Add(1)
		once.Do(func() { close(entered) })
		<-release
		return Health{}, errors.New("down")
	}
	stepDone := make(chan struct{})
	go func() {
		h.step()
		close(stepDone)
	}()
	<-entered
	closeDone := make(chan error, 1)
	go func() { closeDone <- h.mgr.Close(context.Background()) }()
	select {
	case <-closeDone:
		t.Fatal("Close completed while step held the operation lock")
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	<-stepDone
	if err := <-closeDone; err != nil {
		t.Fatalf("Close: %v", err)
	}
	before := calls.Load()
	stopped := h.mgr.Status()
	if stopped.State != StateStopped || stopped.Running || stopped.Managed {
		t.Fatalf("status after close = %+v", stopped)
	}
	if h.mgr.Healthy(context.Background()) {
		t.Fatal("Healthy true after Close")
	}
	if _, err := h.mgr.StartManaged(context.Background()); err == nil {
		t.Fatal("StartManaged succeeded after Close")
	}
	if _, err := h.mgr.StopManaged(context.Background()); err == nil {
		t.Fatal("StopManaged succeeded after Close")
	}
	if calls.Load() != before {
		t.Fatalf("probe ran after Close: %d -> %d", before, calls.Load())
	}
	if after := h.mgr.Status(); after.State != StateStopped || after.Running || after.Managed {
		t.Fatalf("status overwritten after close = %+v", after)
	}
}
