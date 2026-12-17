package companion

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTempFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

type fakeProbeResult struct {
	out string
	err error
}

// probeKey identifies a candidate probe call by command and non-`-c` args.
func probeKey(name string, args []string) string {
	core := args
	if len(core) >= 2 && core[len(core)-2] == "-c" && core[len(core)-1] == pythonProbe {
		core = core[:len(core)-2]
	}
	key := name
	if len(core) > 0 {
		key += " " + strings.Join(core, " ")
	}
	return key
}

func fakePythonProbe(look map[string]string, results map[string]fakeProbeResult) PythonProbe {
	return PythonProbe{
		GOOS: "windows",
		LookPath: func(name string) (string, error) {
			if p, ok := look[name]; ok {
				return p, nil
			}
			return "", errors.New("not found")
		},
		Run: func(ctx context.Context, name string, args ...string) ([]byte, error) {
			key := probeKey(name, args)
			r, ok := results[key]
			if !ok {
				return nil, errors.New("unexpected probe: " + key)
			}
			return []byte(r.out), r.err
		},
	}
}

func TestResolvePythonExplicit(t *testing.T) {
	cfg := PythonConfig{Python: "C:/custom/python.exe"}
	probe := fakePythonProbe(nil, map[string]fakeProbeResult{
		"C:/custom/python.exe": {out: "3 12\n"},
	})
	got := ResolvePythonWith("", cfg, probe)
	if got.Path != "C:/custom/python.exe" || len(got.Args) != 0 || got.Note != "" {
		t.Fatalf("explicit ready = %+v", got)
	}

	probe = fakePythonProbe(nil, map[string]fakeProbeResult{
		"C:/custom/python.exe": {out: "3 11\n", err: errors.New("No module named llmlingua")},
	})
	got = ResolvePythonWith("", cfg, probe)
	if got.Path != "C:/custom/python.exe" || !strings.Contains(got.Note, "cannot import llmlingua") {
		t.Fatalf("explicit no import = %+v", got)
	}

	probe = fakePythonProbe(nil, map[string]fakeProbeResult{
		"C:/custom/python.exe": {out: "Python was not found; run without arguments to install from the Microsoft Store", err: errors.New("exit status 9009")},
	})
	got = ResolvePythonWith("", cfg, probe)
	if got.Note != "configured Python did not report a version" {
		t.Fatalf("store alias note = %q", got.Note)
	}

	probe = fakePythonProbe(nil, map[string]fakeProbeResult{
		"C:/custom/python.exe": {out: "3 13\n"},
	})
	got = ResolvePythonWith("", cfg, probe)
	if !strings.Contains(got.Note, "unsupported (use 3.10-3.12)") {
		t.Fatalf("explicit unsupported note = %q", got.Note)
	}
}

func TestResolvePythonPrecedence(t *testing.T) {
	script := filepath.Join("C:", "app", "companion", "compressor_server.py")
	scriptVenvPython := venvPython(filepath.Join(filepath.Dir(script), ".venv"), "windows")
	configuredVenvPython := venvPython("C:/configured-venv", "windows")

	// Configured venv beats companion .venv and PATH.
	results := map[string]fakeProbeResult{
		probeKey(configuredVenvPython, nil): {out: "3 12\n"},
		probeKey(scriptVenvPython, nil):     {out: "3 12\n"},
		probeKey("C:/path/python.exe", nil): {out: "3 12\n"},
	}
	look := map[string]string{"python": "C:/path/python.exe"}
	got := ResolvePythonWith(script, PythonConfig{VEnv: "C:/configured-venv"}, fakePythonProbe(look, results))
	if got.Path != configuredVenvPython {
		t.Fatalf("configured venv precedence = %+v (want %s)", got, configuredVenvPython)
	}

	// Companion .venv wins over PATH when no configured venv.
	got = ResolvePythonWith(script, PythonConfig{}, fakePythonProbe(look, results))
	if got.Path != scriptVenvPython {
		t.Fatalf("companion venv precedence = %+v (want %s)", got, scriptVenvPython)
	}

	// Windows launcher versions come before python3/python PATH.
	look = map[string]string{
		"py":      "C:/py/py.exe",
		"python3": "C:/path/python3.exe",
		"python":  "C:/path/python.exe",
	}
	results = map[string]fakeProbeResult{
		"C:/py/py.exe -3.12":  {out: "3 11\n"},                         // misregistered, rejected
		"C:/py/py.exe -3.11":  {out: "3 11\n"},                         // ready
		"C:/py/py.exe -3.10":  {out: "3 10\n", err: errors.New("imp")}, // not needed
		"C:/path/python3.exe": {out: "3 12\n"},
		"C:/path/python.exe":  {out: "3 12\n"},
	}
	got = ResolvePythonWith("", PythonConfig{}, fakePythonProbe(look, results))
	if got.Path != "C:/py/py.exe" || len(got.Args) != 1 || got.Args[0] != "-3.11" {
		t.Fatalf("launcher precedence = %+v", got)
	}

	// Misregistered py -3.12 is rejected even if it answers a supported version.
	results = map[string]fakeProbeResult{
		"C:/py/py.exe -3.12":  {out: "3 11\n"},
		"C:/py/py.exe -3.11":  {out: "no python 3.11 installed", err: errors.New("exit 1")},
		"C:/py/py.exe -3.10":  {out: "no python 3.10 installed", err: errors.New("exit 1")},
		"C:/path/python3.exe": {out: "no python3", err: errors.New("exit 1")},
		"C:/path/python.exe":  {out: "no python", err: errors.New("exit 1")},
	}
	got = ResolvePythonWith("", PythonConfig{}, fakePythonProbe(look, results))
	if got.Path != "C:/py/py.exe" || len(got.Args) != 1 || got.Args[0] != "-3.12" {
		t.Fatalf("misregistered fallback = %+v", got)
	}
	if !strings.Contains(got.Note, "no usable Python found") || !strings.Contains(got.Note, "reported python 3.11") {
		t.Fatalf("misregistered note = %q", got.Note)
	}

	// A ready PATH interpreter is chosen over a misregistered launcher.
	results["C:/path/python.exe"] = fakeProbeResult{out: "3 12\n"}
	got = ResolvePythonWith("", PythonConfig{}, fakePythonProbe(look, results))
	if got.Path != "C:/path/python.exe" {
		t.Fatalf("ready path fallback = %+v", got)
	}
}

func TestResolvePythonVersionAndImportMatrix(t *testing.T) {
	script := filepath.Join("C:", "app", "companion", "compressor_server.py")
	venvPythonPath := venvPython(filepath.Join(filepath.Dir(script), ".venv"), "windows")
	look := map[string]string{"python": "C:/python.exe"}

	// Supported but cannot import -> chosen with remediation note.
	results := map[string]fakeProbeResult{
		probeKey(venvPythonPath, nil): {out: "3 13\n", err: errors.New("import")},
		"C:/python.exe":               {out: "3 11\n", err: errors.New("No module named llmlingua")},
	}
	got := ResolvePythonWith(script, PythonConfig{}, fakePythonProbe(look, results))
	if got.Path != "C:/python.exe" || !strings.Contains(got.Note, "python 3.11 cannot import llmlingua") {
		t.Fatalf("cannot import selection = %+v", got)
	}

	// Unsupported version only -> fallback with unsupported note.
	results = map[string]fakeProbeResult{
		probeKey(venvPythonPath, nil): {out: "no", err: errors.New("not found")},
		"C:/python.exe":               {out: "3 13\n"},
	}
	got = ResolvePythonWith(script, PythonConfig{}, fakePythonProbe(look, results))
	if !strings.Contains(got.Note, "python 3.13 is unsupported (use 3.10-3.12)") {
		t.Fatalf("unsupported selection = %+v", got)
	}

	// Store alias / no reported version only -> no usable Python note.
	results = map[string]fakeProbeResult{
		"C:/python.exe": {out: "Python was not found", err: errors.New("exit 9009")},
	}
	got = ResolvePythonWith("", PythonConfig{}, fakePythonProbe(look, results))
	if got.Path != "C:/python.exe" || got.Note != "no usable Python found" {
		t.Fatalf("store alias selection = %+v", got)
	}

	// No candidates at all -> fallback name + remediation note.
	got = ResolvePythonWith("", PythonConfig{}, fakePythonProbe(nil, nil))
	if got.Path != "python" || !strings.Contains(got.Note, "no Python found") {
		t.Fatalf("no python = %+v", got)
	}
}

func TestParsePythonVersionAndSupport(t *testing.T) {
	if major, minor, ok := parsePythonVersion([]byte("Traceback...\n3 12\n")); !ok || major != 3 || minor != 12 {
		t.Fatalf("parse = %d.%d %v", major, minor, ok)
	}
	if _, _, ok := parsePythonVersion([]byte("no version here")); ok {
		t.Fatal("unexpected version parse")
	}
	for _, tc := range []struct {
		major, minor int
		want         bool
	}{{3, 10, true}, {3, 11, true}, {3, 12, true}, {3, 9, false}, {3, 13, false}, {2, 12, false}} {
		if got := supportedPython(tc.major, tc.minor); got != tc.want {
			t.Fatalf("supportedPython(%d,%d) = %v", tc.major, tc.minor, got)
		}
	}
	if !launcherMismatch([]string{"-3.12"}, 3, 11) || launcherMismatch([]string{"-3.12"}, 3, 12) || launcherMismatch(nil, 3, 11) {
		t.Fatal("launcherMismatch drifted")
	}
	if got := fallbackPythonName("windows"); got != "python" {
		t.Fatalf("fallback windows = %q", got)
	}
	if got := fallbackPythonName("linux"); got != "python3" {
		t.Fatalf("fallback linux = %q", got)
	}
	if got := venvPython("/v", "windows"); got != filepath.Join("/v", "Scripts", "python.exe") {
		t.Fatalf("venv windows = %q", got)
	}
	if got := venvPython("/v", "linux"); got != filepath.Join("/v", "bin", "python") {
		t.Fatalf("venv linux = %q", got)
	}
}
