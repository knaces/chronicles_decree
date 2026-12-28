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

// fakeMachine answers the lookups ResolveNode and setup make.
type fakeMachine struct {
	goos    string
	onPath  map[string]string
	files   map[string]bool
	version string
}

func (f *fakeMachine) probe() NodeProbe {
	return NodeProbe{
		GOOS: f.goos,
		LookPath: func(name string) (string, error) {
			if p, ok := f.onPath[name]; ok {
				return p, nil
			}
			return "", errors.New("not found")
		},
		Run: func(context.Context, string, ...string) ([]byte, error) { return []byte(f.version + "\n"), nil },
		Stat: func(path string) (os.FileInfo, error) {
			if f.files[path] {
				return nil, nil
			}
			return nil, os.ErrNotExist
		},
		Getenv: func(key string) string {
			if key == "ProgramFiles" {
				return "programs"
			}
			return ""
		},
	}
}

func (f *fakeMachine) install(script string) {
	f.files[script] = true
	for _, name := range []string{filepath.Join("@huggingface", "transformers"), "onnxruntime-node", "js-tiktoken"} {
		f.files[filepath.Join(companionDir(script), "node_modules", name, "package.json")] = true
	}
	f.files[filepath.Join(companionDir(script), "node_modules", ".package-lock.json")] = true
}

func TestResolveNode(t *testing.T) {
	script := filepath.Join("app", "companion", "dist", scriptName)
	machine := &fakeMachine{goos: "windows", files: map[string]bool{}, version: "v26.1.0"}
	note := func(configured string) string { return ResolveNodeWith(script, configured, machine.probe()).Note }

	if got := note(""); !strings.Contains(got, "not installed") {
		t.Fatalf("no node note = %q", got)
	}
	installed := filepath.Join("programs", "nodejs", "node.exe")
	machine.files[installed] = true
	if got := ResolveNodeWith(script, "", machine.probe()); got.Path != installed || !strings.Contains(got.Note, "packages") {
		t.Fatalf("default folder = %+v", got)
	}
	machine.install(script)
	if got := note(""); got != "" {
		t.Fatalf("ready note = %q", got)
	}
	delete(machine.files, script)
	if got := note(""); !strings.Contains(got, "built") {
		t.Fatalf("unbuilt note = %q", got)
	}
	machine.version = "v18.20.0"
	if got := note("custom-node"); !strings.Contains(got, "too old") {
		t.Fatalf("old node note = %q", got)
	}
}

func TestSetupCommandNeedsNoScript(t *testing.T) {
	exe := filepath.Join("C:", "apps", "chronicles-decree.exe")
	if got := setupCommand(exe, "", "", "windows"); got != exe+" -companion-setup" {
		t.Fatalf("command = %q", got)
	}
	spaced := filepath.Join("C:", "Program Files", "chronicles-decree.exe")
	if got := setupCommand(spaced, "", "", "windows"); got != `& "`+spaced+`" -companion-setup` {
		t.Fatalf("spaced command = %q", got)
	}
	if got := setupCommand(exe, "", "D:/my node/node.exe", "windows"); got != exe+` -companion-setup -companion-node "D:/my node/node.exe"` {
		t.Fatalf("configured node command = %q", got)
	}
	if got := setupCommand(filepath.Join(os.TempDir(), "go-build1", "chronicles-decree.exe"), "", "", "windows"); !strings.HasPrefix(got, "go run") {
		t.Fatalf("go run command = %q", got)
	}
}

func TestRunSetup(t *testing.T) {
	dir := filepath.Join("app", "companion")
	script := filepath.Join(dir, "dist", scriptName)
	data := t.TempDir()
	node := filepath.Join("programs", "nodejs", "node.exe")
	npm := filepath.Join("programs", "nodejs", "npm.cmd")

	for _, checkout := range []bool{false, true} {
		machine := &fakeMachine{goos: "windows", files: map[string]bool{npm: true}, onPath: map[string]string{"node": node}, version: "v24.0.0"}
		if checkout {
			machine.files[filepath.Join(dir, "build.mjs")] = true
		}
		var runs []string
		var lastEnv []string
		env := SetupEnv{
			Probe: machine.probe(),
			Run: func(_ context.Context, _ io.Writer, in string, extra []string, name string, args ...string) error {
				if in != dir {
					t.Fatalf("ran in %q", in)
				}
				lastEnv = extra
				runs = append(runs, name+" "+strings.Join(args, " "))
				return nil
			},
			Health: func(context.Context, int) (Health, error) { return Health{}, ErrUnavailable },
		}
		var out bytes.Buffer
		if err := RunSetupWith(context.Background(), script, SetupOptions{DataDir: data}, &out, env); err != nil {
			t.Fatalf("setup: %v", err)
		}
		want := []string{npm + " ci --ignore-scripts --no-audit --no-fund --loglevel=error --omit=dev", node + " " + script + " --prepare"}
		if checkout {
			want = []string{npm + " ci --ignore-scripts --no-audit --no-fund --loglevel=error", node + " build.mjs", want[1]}
		}
		if strings.Join(runs, "\n") != strings.Join(want, "\n") {
			t.Fatalf("checkout=%v runs:\n%s", checkout, strings.Join(runs, "\n"))
		}
		if len(lastEnv) != 1 || lastEnv[0] != EnvCacheDir+"="+filepath.Join(data, "companion-models") {
			t.Fatalf("model env = %v", lastEnv)
		}
	}
}

// A companion that already runs proves the model; setup starts no second one
// unless the running one has a problem.
func TestRunSetupUsesARunningCompanion(t *testing.T) {
	npm := filepath.Join("programs", "nodejs", "npm.cmd")
	node := filepath.Join("programs", "nodejs", "node.exe")
	for _, tc := range []struct {
		name     string
		answers  []Health
		prepares bool
	}{
		{"loads, then ready", []Health{{}, {}, {Ready: true}}, false},
		{"broken", []Health{{Error: "model file is damaged"}}, true},
		{"never ready", []Health{{}}, true},
	} {
		machine := &fakeMachine{goos: "windows", files: map[string]bool{npm: true}, onPath: map[string]string{"node": node}, version: "v24.0.0"}
		asked, prepared := 0, false
		err := RunSetupWith(context.Background(), filepath.Join("app", "companion", "dist", scriptName), SetupOptions{Port: 9001}, io.Discard, SetupEnv{
			Probe: machine.probe(),
			Run: func(_ context.Context, _ io.Writer, _ string, _ []string, _ string, args ...string) error {
				prepared = prepared || args[len(args)-1] == "--prepare"
				return nil
			},
			Health: func(_ context.Context, port int) (Health, error) {
				if port != 9001 {
					t.Fatalf("asked port %d", port)
				}
				health := tc.answers[min(asked, len(tc.answers)-1)]
				asked++
				return health, nil
			},
			Wait: func(context.Context, time.Duration) error { return nil },
		})
		if err != nil || prepared != tc.prepares {
			t.Errorf("%s: prepared %v err %v, want prepared %v", tc.name, prepared, err, tc.prepares)
		}
	}
}

func TestRunSetupWithoutNodeSaysHowToGetIt(t *testing.T) {
	machine := &fakeMachine{goos: "windows", files: map[string]bool{}}
	var out bytes.Buffer
	err := RunSetupWith(context.Background(), filepath.Join("c", "dist", scriptName), SetupOptions{}, &out,
		SetupEnv{Probe: machine.probe()})
	if err == nil || !strings.Contains(out.String(), "winget install OpenJS.NodeJS.LTS") {
		t.Fatalf("err = %v, out = %q", err, out.String())
	}
}

func TestHeartbeatReportsUntilStopped(t *testing.T) {
	said := make(chan string, 1)
	stop := heartbeat(time.Millisecond, func(format string, _ ...any) {
		select {
		case said <- format:
		default:
		}
	})
	defer stop()
	select {
	case line := <-said:
		if !strings.Contains(line, "still working") {
			t.Fatalf("heartbeat said %q", line)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no heartbeat")
	}
}
