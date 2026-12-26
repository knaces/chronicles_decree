package homeaccess

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// States of the Tailscale button.
const (
	TailscaleMissing  = "missing"  // not installed
	TailscaleStopped  = "stopped"  // installed, not connected
	TailscaleOff      = "off"      // ready to turn on
	TailscaleApproval = "approval" // waiting for the user on ApproveURL
	TailscaleOn       = "on"
)

// TailscaleStatus is what the Tailscale button shows.
type TailscaleStatus struct {
	State      string `json:"state"`
	URL        string `json:"url"`
	ApproveURL string `json:"approve_url"`
	Error      string `json:"error"`
}

const (
	tailscaleCallTimeout = 8 * time.Second
	// approvalTimeout is how long the command waits for the user to allow
	// HTTPS on Tailscale's page.
	approvalTimeout = 10 * time.Minute
)

// commandRunner runs the tailscale command. onOutput gets everything printed
// so far, while the command still runs. errNoTailscale means not installed.
type commandRunner func(ctx context.Context, onOutput func(string), args ...string) (string, error)

var errNoTailscale = errors.New("tailscale is not installed")

var approvePattern = regexp.MustCompile(`https://login\.tailscale\.com/\S+`)

type tailscale struct {
	run       commandRunner
	localPort func() int
	logger    *slog.Logger

	mu         sync.Mutex
	on         bool
	approveURL string
	err        string
	cancel     context.CancelFunc
	wait       sync.WaitGroup
}

func newTailscale(run commandRunner, localPort func() int, logger *slog.Logger) *tailscale {
	if run == nil {
		run = runTailscale
	}
	return &tailscale{run: run, localPort: localPort, logger: logger}
}

func (t *tailscale) isOn() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.on
}

func (t *tailscale) setOn(on bool) {
	t.mu.Lock()
	t.on = on
	if !on {
		t.approveURL = ""
	}
	t.mu.Unlock()
}

func (t *tailscale) setError(text string) {
	t.mu.Lock()
	t.err = text
	t.mu.Unlock()
}

// machineName returns this machine's Tailscale name, empty when not connected.
func (t *tailscale) machineName(ctx context.Context) (string, error) {
	out, err := t.run(ctx, nil, "status", "--json")
	if errors.Is(err, errNoTailscale) {
		return "", err
	}
	var st struct {
		BackendState string
		Self         struct{ DNSName string }
	}
	if json.Unmarshal([]byte(out), &st) != nil || st.BackendState != "Running" {
		return "", nil
	}
	return strings.TrimSuffix(st.Self.DNSName, "."), nil
}

func (t *tailscale) status(ctx context.Context) TailscaleStatus {
	ctx, cancel := context.WithTimeout(ctx, tailscaleCallTimeout)
	defer cancel()
	name, err := t.machineName(ctx)
	t.mu.Lock()
	defer t.mu.Unlock()
	st := TailscaleStatus{Error: t.err}
	switch {
	case err != nil:
		st.State = TailscaleMissing
	case name == "":
		st.State = TailscaleStopped
	case t.approveURL != "":
		st.State, st.ApproveURL = TailscaleApproval, t.approveURL
	case t.on:
		st.State, st.URL = TailscaleOn, "https://"+name
	default:
		st.State = TailscaleOff
	}
	return st
}

func (t *tailscale) target() (string, error) {
	port := t.localPort()
	if port == 0 {
		return "", apperr.Conflict("Tailscale can only pass visitors to 127.0.0.1; set the app's address to 127.0.0.1 or 0.0.0.0 first", nil)
	}
	return "http://127.0.0.1:" + strconv.Itoa(port), nil
}

// inUse reports what Serve already shows on the HTTPS port, unless it is ours.
func (t *tailscale) inUse(ctx context.Context, name string) bool {
	out, err := t.run(ctx, nil, "serve", "status", "--json")
	if err != nil {
		return false
	}
	var cfg struct {
		TCP map[string]json.RawMessage
		Web map[string]struct {
			Handlers map[string]struct{ Proxy string }
		}
	}
	if json.Unmarshal([]byte(out), &cfg) != nil {
		return false
	}
	if _, used := cfg.TCP["443"]; !used {
		return false
	}
	handlers := cfg.Web[name+":443"].Handlers
	target, _ := t.target()
	return len(handlers) != 1 || handlers["/"].Proxy != target
}

// turnOn starts Serve. When Tailscale first wants the user's consent the
// command keeps waiting in the background; gaveUp runs if it then fails.
func (t *tailscale) turnOn(ctx context.Context, gaveUp func()) error {
	target, err := t.target()
	if err != nil {
		return err
	}
	callCtx, cancelCall := context.WithTimeout(ctx, tailscaleCallTimeout)
	defer cancelCall()
	name, err := t.machineName(callCtx)
	if err != nil {
		return apperr.NotConfigured("Tailscale is not installed on this computer")
	}
	if name == "" {
		return apperr.NotConfigured("Tailscale is not connected; open it and sign in")
	}
	if t.inUse(callCtx, name) {
		return apperr.Conflict("Tailscale already shows another program on this computer's HTTPS address; turn that off first (tailscale serve status lists it)", nil)
	}
	t.close()
	runCtx, cancel := context.WithTimeout(context.Background(), approvalTimeout)
	t.mu.Lock()
	t.cancel, t.err, t.approveURL = cancel, "", ""
	t.mu.Unlock()

	asked := make(chan struct{})
	finished := make(chan error, 1)
	var once sync.Once
	t.wait.Add(1)
	go func() {
		defer t.wait.Done()
		defer cancel()
		out, err := t.run(runCtx, func(out string) {
			if link := approvePattern.FindString(out); link != "" {
				once.Do(func() {
					t.mu.Lock()
					t.approveURL = link
					t.mu.Unlock()
					close(asked)
				})
			}
		}, "serve", "--bg", "--https=443", target)
		if err != nil {
			err = serveError(out, err)
		}
		t.mu.Lock()
		waiting := t.approveURL != ""
		t.approveURL = ""
		t.mu.Unlock()
		if err != nil && waiting && !errors.Is(runCtx.Err(), context.Canceled) {
			t.setError(err.Error())
			gaveUp()
		}
		finished <- err
	}()
	select {
	case err := <-finished:
		return err
	case <-asked:
		return nil
	case <-time.After(30 * time.Second):
		cancel()
		return apperr.Busy("Tailscale did not answer; try again")
	case <-ctx.Done():
		cancel()
		return ctx.Err()
	}
}

func (t *tailscale) turnOff(ctx context.Context) error {
	t.close()
	t.setError("")
	ctx, cancel := context.WithTimeout(ctx, tailscaleCallTimeout)
	defer cancel()
	name, err := t.machineName(ctx)
	if err != nil || name == "" || t.inUse(ctx, name) {
		return nil // nothing of ours is being shown
	}
	out, err := t.run(ctx, nil, "serve", "--https=443", "off")
	if err != nil && !strings.Contains(out, "does not exist") {
		return serveError(out, err)
	}
	return nil
}

// resume points Serve at this run's port, which may differ from the last one.
func (t *tailscale) resume(ctx context.Context) {
	if !t.isOn() {
		return
	}
	if err := t.turnOn(ctx, func() {}); err != nil && ctx.Err() == nil {
		t.setError(err.Error())
		t.logger.Warn("tailscale serve", "error", err.Error())
	}
}

// close ends a command that is still waiting for consent.
func (t *tailscale) close() {
	t.mu.Lock()
	cancel := t.cancel
	t.cancel = nil
	t.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	t.wait.Wait()
}

func serveError(out string, err error) error {
	text := strings.TrimSpace(out)
	if text == "" {
		text = err.Error()
	}
	if runtime.GOOS == "linux" && strings.Contains(strings.ToLower(text), "access denied") {
		text += " (run once: sudo tailscale set --operator=$USER)"
	}
	return apperr.NotConfigured("Tailscale: " + text)
}

func runTailscale(ctx context.Context, onOutput func(string), args ...string) (string, error) {
	path, err := findTailscale()
	if err != nil {
		return "", err
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.WaitDelay = 2 * time.Second
	if onOutput == nil {
		out, err := cmd.Output()
		return string(out), err
	}
	w := &watchedOutput{notify: onOutput}
	cmd.Stdout, cmd.Stderr = w, w
	err = cmd.Run()
	return w.buf.String(), err
}

// watchedOutput is used for both streams, which os/exec then writes from one
// goroutine.
type watchedOutput struct {
	buf    bytes.Buffer
	notify func(string)
}

func (w *watchedOutput) Write(p []byte) (int, error) {
	n, err := w.buf.Write(p)
	w.notify(w.buf.String())
	return n, err
}

func findTailscale() (string, error) {
	if path, err := exec.LookPath("tailscale"); err == nil {
		return path, nil
	}
	for _, path := range []string{
		`C:\Program Files\Tailscale\tailscale.exe`,
		"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
	} {
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path, nil
		}
	}
	return "", errNoTailscale
}
