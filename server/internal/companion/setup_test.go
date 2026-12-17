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

type fakeFileInfo struct {
	name string
	dir  bool
}

func (f fakeFileInfo) Name() string       { return f.name }
func (f fakeFileInfo) Size() int64        { return 0 }
func (f fakeFileInfo) Mode() os.FileMode  { return 0o644 }
func (f fakeFileInfo) ModTime() time.Time { return time.Time{} }
func (f fakeFileInfo) IsDir() bool        { return f.dir }
func (f fakeFileInfo) Sys() any           { return nil }

type setupFake struct {
	look     map[string]string
	results  map[string]fakeProbeResult
	files    map[string]bool // path -> isDir
	removed  []string
	runs     []string
	probeErr func(key string) error
}

func (f *setupFake) env() SetupEnv {
	return SetupEnv{
		GOOS: "windows",
		LookPath: func(name string) (string, error) {
			if p, ok := f.look[name]; ok {
				return p, nil
			}
			return "", errors.New("not found")
		},
		Probe: func(ctx context.Context, name string, args ...string) ([]byte, error) {
			key := probeKey(name, args)
			if f.probeErr != nil {
				if err := f.probeErr(key); err != nil {
					return nil, err
				}
			}
			r, ok := f.results[key]
			if !ok {
				return nil, errors.New("unexpected probe: " + key)
			}
			return []byte(r.out), r.err
		},
		Run: func(ctx context.Context, out io.Writer, name string, args ...string) error {
			f.runs = append(f.runs, name+" "+strings.Join(args, " "))
			return nil
		},
		Stat: func(path string) (os.FileInfo, error) {
			dir, ok := f.files[path]
			if !ok {
				return nil, os.ErrNotExist
			}
			return fakeFileInfo{name: filepath.Base(path), dir: dir}, nil
		},
		RemoveAll: func(path string) error {
			f.removed = append(f.removed, path)
			return nil
		},
	}
}

func setupPaths(t *testing.T) (script, venv, venvPythonPath, requirements string) {
	t.Helper()
	script = filepath.Join(t.TempDir(), "companion", "compressor_server.py")
	venv = filepath.Join(filepath.Dir(script), ".venv")
	venvPythonPath = venvPython(venv, "windows")
	requirements = filepath.Join(filepath.Dir(script), "requirements.txt")
	return
}

func TestRunSetupCheckNotReadyAndReady(t *testing.T) {
	script, _, venvPythonPath, _ := setupPaths(t)
	base := func() *setupFake {
		return &setupFake{
			look: map[string]string{"py": "C:/py/py.exe"},
			results: map[string]fakeProbeResult{
				"C:/py/py.exe -3.12":          {out: "3 12\n", err: errors.New("No module named llmlingua")},
				"C:/py/py.exe -3.11":          {out: "3 11\n", err: errors.New("No module named llmlingua")},
				"C:/py/py.exe -3.10":          {out: "3 10\n", err: errors.New("No module named llmlingua")},
				probeKey(venvPythonPath, nil): {out: "3 12\n"},
			},
			files: map[string]bool{},
		}
	}

	fake := base()
	var out bytes.Buffer
	err := RunSetupWith(context.Background(), script, SetupOptions{Check: true}, &out, fake.env())
	if err == nil || !strings.Contains(err.Error(), "not ready") {
		t.Fatalf("check not ready err = %v", err)
	}
	report := out.String()
	for _, want := range []string{"Interpreter", "Version", "llmlingua", "usable", "3.12", "uv not installed"} {
		if !strings.Contains(report, want) {
			t.Fatalf("check report missing %q:\n%s", want, report)
		}
	}
	if len(fake.runs) != 0 {
		t.Fatalf("check ran commands: %v", fake.runs)
	}

	fake = base()
	fake.files[venvPythonPath] = false
	out.Reset()
	if err := RunSetupWith(context.Background(), script, SetupOptions{Check: true}, &out, fake.env()); err != nil {
		t.Fatalf("check ready: %v", err)
	}
	if !strings.Contains(out.String(), "companion environment is ready") {
		t.Fatalf("ready report = %s", out.String())
	}
	if len(fake.runs) != 0 {
		t.Fatalf("ready check ran commands: %v", fake.runs)
	}
}

func TestRunSetupAlreadyReadyNoop(t *testing.T) {
	script, venv, venvPythonPath, _ := setupPaths(t)
	fake := &setupFake{
		look: map[string]string{"py": "C:/py/py.exe"},
		results: map[string]fakeProbeResult{
			"C:/py/py.exe -3.12":          {out: "3 12\n"},
			"C:/py/py.exe -3.11":          {out: "3 11\n", err: errors.New("import")},
			"C:/py/py.exe -3.10":          {out: "3 10\n", err: errors.New("import")},
			probeKey(venvPythonPath, nil): {out: "3 12\n"},
		},
		files: map[string]bool{venvPythonPath: false, venv: true},
	}
	var out bytes.Buffer
	if err := RunSetupWith(context.Background(), script, SetupOptions{}, &out, fake.env()); err != nil {
		t.Fatalf("already ready: %v", err)
	}
	if !strings.Contains(out.String(), "nothing to do") {
		t.Fatalf("report = %s", out.String())
	}
	if len(fake.runs) != 0 || len(fake.removed) != 0 {
		t.Fatalf("already ready modified env: runs=%v removed=%v", fake.runs, fake.removed)
	}
}

func TestRunSetupForceCudaAndSkipVerify(t *testing.T) {
	script, venv, venvPythonPath, requirements := setupPaths(t)
	build := func() *setupFake {
		return &setupFake{
			look: map[string]string{"py": "C:/py/py.exe"},
			results: map[string]fakeProbeResult{
				"C:/py/py.exe -3.12":          {out: "3 12\n"},
				"C:/py/py.exe -3.11":          {out: "3 11\n", err: errors.New("import")},
				"C:/py/py.exe -3.10":          {out: "3 10\n", err: errors.New("import")},
				probeKey(venvPythonPath, nil): {out: "3 12\n"},
			},
			files: map[string]bool{venvPythonPath: false, venv: true},
		}
	}

	fake := build()
	var out bytes.Buffer
	err := RunSetupWith(context.Background(), script, SetupOptions{Force: true, CUDA: true}, &out, fake.env())
	if err != nil {
		t.Fatalf("force setup: %v", err)
	}
	if len(fake.removed) != 1 || fake.removed[0] != venv {
		t.Fatalf("removed = %v", fake.removed)
	}
	if len(fake.runs) != 4 {
		t.Fatalf("runs = %d: %v", len(fake.runs), fake.runs)
	}
	if !strings.Contains(fake.runs[0], "C:/py/py.exe -3.12 -m venv "+venv) {
		t.Fatalf("venv command = %q", fake.runs[0])
	}
	if !strings.Contains(fake.runs[1], "pip install --disable-pip-version-check --upgrade pip setuptools wheel") {
		t.Fatalf("pip upgrade = %q", fake.runs[1])
	}
	if !strings.Contains(fake.runs[2], "https://download.pytorch.org/whl/cu121") ||
		!strings.Contains(fake.runs[2], "-r "+requirements) {
		t.Fatalf("pip install = %q", fake.runs[2])
	}
	if !strings.Contains(fake.runs[3], "import sys, torch, llmlingua") {
		t.Fatalf("verify = %q", fake.runs[3])
	}
	if !strings.Contains(out.String(), "Companion environment is ready") {
		t.Fatalf("report = %s", out.String())
	}

	fake = build()
	out.Reset()
	if err := RunSetupWith(context.Background(), script, SetupOptions{Force: true, SkipVerify: true}, &out, fake.env()); err != nil {
		t.Fatalf("skip verify setup: %v", err)
	}
	if len(fake.runs) != 3 {
		t.Fatalf("skip verify runs = %d: %v", len(fake.runs), fake.runs)
	}
	if !strings.Contains(fake.runs[2], "download.pytorch.org/whl/cpu") {
		t.Fatalf("cpu index = %q", fake.runs[2])
	}
}

func TestRunSetupUVAndBlocked(t *testing.T) {
	script, venv, venvPythonPath, requirements := setupPaths(t)

	// uv requested but missing.
	fake := &setupFake{look: map[string]string{}, results: map[string]fakeProbeResult{}, files: map[string]bool{}}
	var out bytes.Buffer
	err := RunSetupWith(context.Background(), script, SetupOptions{UseUV: true}, &out, fake.env())
	if err == nil || !strings.Contains(err.Error(), "blocked") {
		t.Fatalf("uv missing err = %v", err)
	}
	if !strings.Contains(out.String(), "uv was requested but is not installed") {
		t.Fatalf("uv missing report = %s", out.String())
	}

	// uv available.
	fake = &setupFake{
		look:    map[string]string{"uv": "C:/bin/uv.exe"},
		results: map[string]fakeProbeResult{},
		files:   map[string]bool{},
	}
	out.Reset()
	if err := RunSetupWith(context.Background(), script, SetupOptions{UseUV: true}, &out, fake.env()); err != nil {
		t.Fatalf("uv setup: %v", err)
	}
	if len(fake.runs) != 3 {
		t.Fatalf("uv runs = %d: %v", len(fake.runs), fake.runs)
	}
	if fake.runs[0] != "C:/bin/uv.exe venv --python 3.12 "+venv {
		t.Fatalf("uv venv run = %q", fake.runs[0])
	}
	wantInstall := "C:/bin/uv.exe pip install --python " + venvPythonPath +
		" --extra-index-url https://download.pytorch.org/whl/cpu -r " + requirements
	if fake.runs[1] != wantInstall {
		t.Fatalf("uv pip run = %q want %q", fake.runs[1], wantInstall)
	}
	if !strings.Contains(fake.runs[2], "import sys, torch, llmlingua") {
		t.Fatalf("uv verify run = %q", fake.runs[2])
	}

	// Blocked: no python, no uv -> remediation.
	fake = &setupFake{look: map[string]string{}, results: map[string]fakeProbeResult{}, files: map[string]bool{}}
	out.Reset()
	err = RunSetupWith(context.Background(), script, SetupOptions{}, &out, fake.env())
	if err == nil || !strings.Contains(err.Error(), "setup blocked") {
		t.Fatalf("blocked err = %v", err)
	}
	for _, want := range []string{"No compatible Python 3.10-3.12 found", "App execution aliases", "autolaunch=false"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("blocked report missing %q:\n%s", want, out.String())
		}
	}
	if len(fake.runs) != 0 {
		t.Fatalf("blocked ran commands: %v", fake.runs)
	}

	// No usable interpreter but uv installed -> uv plan.
	fake = &setupFake{
		look: map[string]string{"py": "C:/py/py.exe", "uv": "C:/bin/uv.exe"},
		results: map[string]fakeProbeResult{
			"C:/py/py.exe -3.12": {out: "Python was not found", err: errors.New("exit 9009")},
			"C:/py/py.exe -3.11": {out: "not installed", err: errors.New("exit 1")},
			"C:/py/py.exe -3.10": {out: "not installed", err: errors.New("exit 1")},
		},
		files: map[string]bool{},
	}
	out.Reset()
	if err := RunSetupWith(context.Background(), script, SetupOptions{}, &out, fake.env()); err != nil {
		t.Fatalf("fallback uv: %v", err)
	}
	if len(fake.runs) != 3 || !strings.HasPrefix(fake.runs[0], "C:/bin/uv.exe venv ") {
		t.Fatalf("fallback uv runs = %v", fake.runs)
	}
}

func TestRunSetupRejectsMisregisteredLauncher(t *testing.T) {
	script, _, _, _ := setupPaths(t)
	fake := &setupFake{
		look: map[string]string{"py": "C:/py/py.exe"},
		results: map[string]fakeProbeResult{
			"C:/py/py.exe -3.12": {out: "3 11\n"}, // misregistered launcher
			"C:/py/py.exe -3.11": {out: "not installed", err: errors.New("exit 1")},
			"C:/py/py.exe -3.10": {out: "not installed", err: errors.New("exit 1")},
		},
		files: map[string]bool{},
	}
	var out bytes.Buffer
	err := RunSetupWith(context.Background(), script, SetupOptions{}, &out, fake.env())
	if err == nil || !strings.Contains(err.Error(), "blocked") {
		t.Fatalf("misregistered launcher err = %v", err)
	}
	if len(fake.runs) != 0 {
		t.Fatalf("misregistered launcher ran commands: %v", fake.runs)
	}
}

func TestRunSetupCustomVenvHintAndEmptyScript(t *testing.T) {
	script, _, _, _ := setupPaths(t)
	custom := filepath.Join(t.TempDir(), "custom-venv")
	fake := &setupFake{
		look:     map[string]string{"py": "C:/py/py.exe"},
		results:  map[string]fakeProbeResult{},
		files:    map[string]bool{},
		probeErr: func(key string) error { return errors.New("no result") },
	}
	var out bytes.Buffer
	_ = RunSetupWith(context.Background(), script, SetupOptions{Venv: custom, Check: true}, &out, fake.env())
	if !strings.Contains(out.String(), "set app.companion.venv to") {
		t.Fatalf("custom venv hint missing:\n%s", out.String())
	}
	if err := RunSetupWith(context.Background(), "", SetupOptions{}, &out, fake.env()); err == nil ||
		!strings.Contains(err.Error(), "was not found") {
		t.Fatalf("empty script err = %v", err)
	}
}
