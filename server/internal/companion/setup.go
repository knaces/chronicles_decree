package companion

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// EnvCacheDir tells the sidecar where to keep downloaded models.
const EnvCacheDir = "CHRONICLES_COMPANION_CACHE"

// SetupOptions configures the Go-owned companion setup.
type SetupOptions struct {
	// Node is an explicit node executable (app.companion.node).
	Node string
	// DataDir receives the downloaded model.
	DataDir string
	// Port is where a companion that already runs answers (0 = the default).
	Port int
	// Force removes the installed packages first.
	Force bool
	// Check only reports the environment (returns an error when not ready).
	Check bool
}

// SetupEnv carries injectable process/filesystem seams for deterministic tests.
// Zero fields use the real seams.
type SetupEnv struct {
	Probe     NodeProbe
	Run       func(ctx context.Context, out io.Writer, dir string, env []string, name string, args ...string) error
	RemoveAll func(string) error
	// Health asks a companion that may be running already.
	Health func(ctx context.Context, port int) (Health, error)
	// Wait sleeps between two health checks.
	Wait func(ctx context.Context, d time.Duration) error
	// Heartbeat is how often a long step says it is still working.
	Heartbeat time.Duration
}

func (e SetupEnv) withDefaults() SetupEnv {
	e.Probe = e.Probe.withDefaults()
	if e.Run == nil {
		e.Run = func(ctx context.Context, out io.Writer, dir string, env []string, name string, args ...string) error {
			cmd := exec.CommandContext(ctx, name, args...)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), env...)
			cmd.Stdout = out
			cmd.Stderr = out
			return cmd.Run()
		}
	}
	if e.RemoveAll == nil {
		e.RemoveAll = os.RemoveAll
	}
	if e.Health == nil {
		e.Health = func(ctx context.Context, port int) (Health, error) {
			return NewClient(Endpoint("", port), 3*time.Second).Probe(ctx)
		}
	}
	if e.Heartbeat <= 0 {
		e.Heartbeat = 15 * time.Second
	}
	if e.Wait == nil {
		e.Wait = func(ctx context.Context, d time.Duration) error {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(d):
				return nil
			}
		}
	}
	return e
}

// nodeMissingText tells someone who has never used Node.js what to do.
func nodeMissingText(note, goos string) string {
	other := "or install it with your package manager"
	if goos == "windows" {
		other = "or run: winget install OpenJS.NodeJS.LTS"
	}
	return fmt.Sprintf(`The companion runs on Node.js %d or newer. %s.

  1. Download the LTS version from https://nodejs.org/en/download (%s).
  2. Install it with the default options.
  3. Run this again.

The companion is optional: the browser compression engine (Settings > Compression) needs nothing installed.
`, minNodeMajor, note, other)
}

// setupCommand is the command that sets the sidecar up: this server binary, so
// no script has to be allowed to run.
func setupCommand(exe, dataDir, node, goos string) string {
	command := `chronicles-decree -companion-setup`
	switch {
	case exe == "" || strings.Contains(exe, "go-build"):
		// `go run` builds into a go-build folder under the temporary folder.
		command = `go run ./cmd/chronicles -companion-setup`
	case strings.ContainsAny(exe, " ()&"):
		command = `"` + exe + `" -companion-setup`
		if goos == "windows" {
			command = "& " + command // PowerShell needs the call operator.
		}
	default:
		command = exe + " -companion-setup"
	}
	if dir := cacheDir(dataDir); dir != "" {
		command += ` -data "` + filepath.Dir(dir) + `"`
	}
	if node = strings.TrimSpace(node); node != "" {
		command += ` -companion-node "` + node + `"`
	}
	return command
}

func currentSetupCommand(dataDir, node string) string {
	exe, _ := os.Executable()
	return setupCommand(exe, dataDir, node, runtime.GOOS)
}

// RunSetup installs or repairs the companion using real process seams.
func RunSetup(ctx context.Context, script string, opts SetupOptions, out io.Writer) error {
	return RunSetupWith(ctx, script, opts, out, SetupEnv{})
}

// RunSetupWith is RunSetup with injectable seams for tests.
func RunSetupWith(ctx context.Context, script string, opts SetupOptions, out io.Writer, env SetupEnv) error {
	if out == nil {
		out = io.Discard
	}
	env = env.withDefaults()
	say := func(format string, args ...any) { _, _ = fmt.Fprintf(out, format+"\n", args...) }
	if strings.TrimSpace(script) == "" {
		return fmt.Errorf("the companion folder was not found next to this binary; run from the package or checkout folder")
	}
	dir := companionDir(script)
	node := ResolveNodeWith(script, opts.Node, env.Probe)
	if opts.Check {
		if node.Note != "" {
			return fmt.Errorf("companion is not ready: %s", node.Note)
		}
		say("companion is ready (%s)", node.Path)
		return nil
	}
	if _, note := findNode(ctx, opts.Node, env.Probe); note != "" {
		say("%s", nodeMissingText(note, env.Probe.GOOS))
		return fmt.Errorf("Node.js is needed first")
	}
	npm, err := findNPM(node.Path, env.Probe)
	if err != nil {
		return err
	}
	if opts.Force {
		say("==> removing installed packages")
		if err := env.RemoveAll(filepath.Join(dir, "node_modules")); err != nil {
			return fmt.Errorf("remove packages: %w", err)
		}
	}
	// A checkout has the sources and builds the script; a bundle ships it built.
	_, buildErr := env.Probe.Stat(filepath.Join(dir, "build.mjs"))
	source := buildErr == nil
	// Install scripts are not needed: the native runtimes ship prebuilt.
	// Errors only: npm's deprecation warnings read like a failed install.
	install := []string{"ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"}
	if !source {
		install = append(install, "--omit=dev")
	}
	say("This can take several minutes. Please wait until it says the companion is ready.")
	say("==> installing packages into %s (about 400 MB)", dir)
	// npm's own wrapper starts `node` from PATH; make sure it finds this one.
	pathEnv := []string{"PATH=" + filepath.Dir(node.Path) + string(os.PathListSeparator) + env.Probe.Getenv("PATH")}
	// run is env.Run for a step that can stay silent long enough to look stuck.
	run := func(extra []string, name string, args ...string) error {
		defer heartbeat(env.Heartbeat, say)()
		return env.Run(ctx, out, dir, extra, name, args...)
	}
	if err := run(pathEnv, npm, install...); err != nil {
		return fmt.Errorf("npm ci failed: %w", err)
	}
	if source {
		say("==> building the sidecar")
		if err := run(pathEnv, node.Path, "build.mjs"); err != nil {
			return fmt.Errorf("build failed: %w", err)
		}
	}
	if running, err := runningIsReady(ctx, opts.Port, env, say); err != nil {
		return err
	} else if running {
		say("\nThe companion is ready and already running.")
		return nil
	}
	say("==> downloading and checking the default model (about 180 MB, once)")
	var cache []string
	if models := cacheDir(opts.DataDir); models != "" {
		cache = []string{EnvCacheDir + "=" + models}
	}
	if err := run(cache, node.Path, script, "--prepare"); err != nil {
		return fmt.Errorf("model check failed: %w", err)
	}
	say("\nThe companion is ready. A running server picks it up within a minute.")
	return nil
}

// heartbeat reports the elapsed time until the returned stop is called. Stop
// returns only after the last line is written.
func heartbeat(every time.Duration, say func(string, ...any)) (stop func()) {
	done, stopped := make(chan struct{}), make(chan struct{})
	start := time.Now()
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(every)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				say("    still working, please wait (%s so far)", time.Since(start).Round(time.Second))
			}
		}
	}()
	return func() {
		close(done)
		<-stopped
	}
}

// runningIsReady lets a companion that already runs prove the model, instead of
// loading it a second time beside it. One that is still loading gets time to
// finish; one that reports an error or stays unready leaves the check to setup.
func runningIsReady(ctx context.Context, port int, env SetupEnv, say func(string, ...any)) (bool, error) {
	const pause, tries = 2 * time.Second, 150
	for try := range tries {
		health, err := env.Health(ctx, port)
		if err != nil || health.Error != "" {
			return false, ctx.Err()
		}
		if health.Ready {
			return true, nil
		}
		if try == 0 {
			say("==> a companion is already running; waiting for it to load its model")
		}
		if err := env.Wait(ctx, pause); err != nil {
			return false, err
		}
	}
	return false, nil
}

// findNPM prefers the npm installed beside node. On Windows that is npm.cmd,
// which runs whatever the PowerShell script policy says.
func findNPM(node string, probe NodeProbe) (string, error) {
	name := "npm"
	if probe.GOOS == "windows" {
		name = "npm.cmd"
	}
	beside := filepath.Join(filepath.Dir(node), name)
	if _, err := probe.Stat(beside); err == nil {
		return beside, nil
	}
	if path, err := probe.LookPath(name); err == nil {
		return path, nil
	}
	return "", fmt.Errorf("npm was not found; reinstall Node.js with npm included")
}
