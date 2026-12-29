package companion

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// userMachine is a Windows machine with real folders: a user folder and node.
type userMachine struct {
	t     *testing.T
	local string
	node  string
	runs  []string
	fail  error
}

func newUserMachine(t *testing.T) *userMachine {
	m := &userMachine{t: t, local: t.TempDir(), node: filepath.Join(t.TempDir(), "node.exe")}
	write(t, filepath.Join(filepath.Dir(m.node), "npm.cmd"), "")
	return m
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

// app unpacks a copy of the app and returns its companion script.
func (m *userMachine) app(script, lock string) string {
	dir := filepath.Join(m.t.TempDir(), "companion")
	write(m.t, filepath.Join(dir, "package.json"), "{}")
	write(m.t, filepath.Join(dir, "package-lock.json"), lock)
	write(m.t, filepath.Join(dir, "dist", scriptName), script)
	return filepath.Join(dir, "dist", scriptName)
}

func (m *userMachine) probe() NodeProbe {
	return NodeProbe{
		GOOS:     "windows",
		LookPath: func(string) (string, error) { return m.node, nil },
		Run:      func(context.Context, string, ...string) ([]byte, error) { return []byte("v24.0.0"), nil },
		Getenv: func(key string) string {
			if key == "LOCALAPPDATA" {
				return m.local
			}
			return ""
		},
	}.withDefaults()
}

func (m *userMachine) setup(script string, opts SetupOptions) (string, error) {
	m.runs = nil
	var out bytes.Buffer
	err := RunSetupWith(context.Background(), script, opts, &out, SetupEnv{
		Probe: m.probe(),
		Run: func(_ context.Context, _ io.Writer, dir string, env []string, _ string, args ...string) error {
			m.runs = append(m.runs, args[0])
			if args[0] != "ci" {
				m.runs = append(m.runs, env...)
				return nil
			}
			if m.fail != nil {
				return m.fail
			}
			for _, name := range []string{"@huggingface/transformers/package.json", "onnxruntime-node/package.json", "js-tiktoken/package.json", ".package-lock.json"} {
				write(m.t, filepath.Join(dir, "node_modules", filepath.FromSlash(name)), "{}")
			}
			return nil
		},
		Health: func(context.Context, int) (Health, error) { return Health{}, ErrUnavailable },
		Wait:   func(context.Context, time.Duration) error { return nil },
	})
	return out.String(), err
}

func (m *userMachine) locate(script string) place {
	m.t.Helper()
	at, err := locate(script, "data", m.probe())
	if err != nil {
		m.t.Fatal(err)
	}
	return at
}

func TestOneInstallServesEveryAppFolder(t *testing.T) {
	m := newUserMachine(t)
	first := m.app("one", "lock 1\r\n")
	if at := m.locate(first); at.Shared || at.Script != first {
		t.Fatalf("before setup = %+v", at)
	}
	if out, err := m.setup(first, SetupOptions{DataDir: "data"}); err != nil || !strings.Contains(out, "needs no setup") {
		t.Fatalf("setup: %v\n%s", err, out)
	}
	root := filepath.Join(m.local, "chronicles-decree", "companion")
	if got := m.runs[len(m.runs)-1]; got != EnvCacheDir+"="+filepath.Join(root, "models") {
		t.Fatalf("models = %q", got)
	}
	if _, err := os.Stat(filepath.Join(companionDir(first), "node_modules")); err == nil {
		t.Fatal("packages were installed in the app folder too")
	}

	// A new folder with a changed script but the same packages works at once.
	second := m.app("two", "lock 1\n")
	a, b := m.locate(first), m.locate(second)
	if !b.Shared || b.dir() != a.dir() || b.Script == a.Script {
		t.Fatalf("first %+v, second %+v", a, b)
	}
	if note := ResolveNodeWith(b.Script, "", m.probe()).Note; note != "" {
		t.Fatalf("second folder note = %q", note)
	}
	if code, _ := os.ReadFile(b.Script); string(code) != "two" {
		t.Fatalf("shared script = %q", code)
	}
	if _, err := m.setup(second, SetupOptions{}); err != nil || m.runs[0] == "ci" {
		t.Fatalf("second setup installed again: %v %v", err, m.runs)
	}

	// Other packages install beside the first, which keeps working.
	third := m.app("three", "lock 2")
	if at := m.locate(third); at.Shared {
		t.Fatalf("other packages were taken: %+v", at)
	}
	if _, err := m.setup(third, SetupOptions{}); err != nil {
		t.Fatal(err)
	}
	if at := m.locate(third); !at.Shared || at.dir() == a.dir() || !m.locate(first).Shared {
		t.Fatalf("third = %+v", at)
	}
}

func TestStoppedSetupLeavesNothingInstalled(t *testing.T) {
	m := newUserMachine(t)
	script := m.app("one", "lock")
	m.fail = errors.New("stopped")
	if _, err := m.setup(script, SetupOptions{}); err == nil {
		t.Fatal("setup did not fail")
	}
	if at := m.locate(script); at.Shared {
		t.Fatalf("located %+v", at)
	}
	m.fail = nil
	if _, err := m.setup(script, SetupOptions{Force: true}); err != nil || !m.locate(script).Shared {
		t.Fatalf("setup again: %v", err)
	}
}

func TestInstallInTheAppFolder(t *testing.T) {
	m := newUserMachine(t)
	script := m.app("one", "lock")
	if _, err := m.setup(script, SetupOptions{InApp: true, DataDir: "data"}); err != nil {
		t.Fatal(err)
	}
	if at := m.locate(script); at.Shared || at.Script != script || at.Models != cacheDir("data") {
		t.Fatalf("located %+v", at)
	}
	if entries, _ := os.ReadDir(m.local); len(entries) != 0 {
		t.Fatal("the user folder was written")
	}
	// It stays there when setup runs again without the flag.
	if _, err := m.setup(script, SetupOptions{}); err != nil || m.locate(script).Shared {
		t.Fatalf("repair moved the install: %v", err)
	}
}

func TestRemoveAndSweep(t *testing.T) {
	m := newUserMachine(t)
	old, now := m.app("one", "lock 1"), m.app("two", "lock 2")
	for _, script := range []string{old, now} {
		if _, err := m.setup(script, SetupOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	root := filepath.Join(m.local, "chronicles-decree", "companion")
	oldDir, dir := m.locate(old).dir(), m.locate(now).dir()
	sweepShared(root, dir, time.Now().Add(packagesUnused-time.Hour))
	if !m.locate(old).Shared {
		t.Fatal("packages in use were swept")
	}
	sweepShared(root, dir, time.Now().Add(packagesUnused+time.Hour))
	if _, err := os.Stat(oldDir); err == nil || !m.locate(now).Shared {
		t.Fatal("sweep kept the unused packages or removed the current ones")
	}

	data := t.TempDir()
	write(t, filepath.Join(data, "companion-models", "m"), "")
	write(t, filepath.Join(data, "App_Core.db"), "")
	var out bytes.Buffer
	if err := runRemove(now, data, &out, m.probe()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(root); err == nil || m.locate(now).Shared {
		t.Fatalf("still installed: %s", out.String())
	}
	if left, _ := os.ReadDir(data); len(left) != 1 || left[0].Name() != "App_Core.db" {
		t.Fatalf("data folder = %v", left)
	}
	out.Reset()
	if err := runRemove(now, data, &out, m.probe()); err != nil || !strings.Contains(out.String(), "nothing to remove") {
		t.Fatalf("second remove: %v %q", err, out.String())
	}
}
