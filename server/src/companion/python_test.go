package companion

import (
	"errors"
	"strings"
	"testing"
)

func TestParsePythonVersion(t *testing.T) {
	t.Parallel()
	cases := []struct {
		out   string
		major int
		minor int
		ok    bool
	}{
		{"3 12\n", 3, 12, true},
		{"3 13\nTraceback (most recent call last):\nImportError: no llmlingua", 3, 13, true},
		// Interpreter output order is not guaranteed.
		{"Traceback (most recent call last):\n  File \"<string>\", line 1\n3 13\n", 3, 13, true},
		{"", 0, 0, false},
		{"noise", 0, 0, false},
	}
	for _, tc := range cases {
		major, minor, ok := parsePythonVersion([]byte(tc.out))
		if ok != tc.ok || major != tc.major || minor != tc.minor {
			t.Errorf("%q => %d.%d ok=%v, want %d.%d ok=%v",
				tc.out, major, minor, ok, tc.major, tc.minor, tc.ok)
		}
	}
}

func TestSupportedPython(t *testing.T) {
	t.Parallel()
	for _, version := range []struct {
		major, minor int
		want         bool
	}{
		{3, 9, false},
		{3, 10, true},
		{3, 12, true},
		{3, 13, false},
		{2, 7, false},
	} {
		if got := supportedPython(version.major, version.minor); got != version.want {
			t.Errorf("%d.%d = %v, want %v", version.major, version.minor, got, version.want)
		}
	}
}

// fakeEnv builds lookup/probe fakes from "path|arg..." -> output maps.
func fakeEnv(t *testing.T, look map[string]string, probe map[string]string) (
	func(string) (string, error),
	func(string, ...string) ([]byte, error),
) {
	t.Helper()
	lookFn := func(name string) (string, error) {
		if path, ok := look[name]; ok {
			return path, nil
		}
		return "", errors.New("not found")
	}
	runFn := func(name string, args ...string) ([]byte, error) {
		key := strings.Join(append([]string{name}, args...), " ")
		out, ok := probe[key]
		if !ok {
			return nil, errors.New("no probe registered for " + key)
		}
		if strings.Contains(out, "ImportError") {
			return []byte(out), errors.New("exit status 1")
		}
		return []byte(out), nil
	}
	return lookFn, runFn
}

// TestResolvePythonPrefersImportable pins that a Python which can import
// llmlingua wins over a newer default, even when a py version flag lies.
func TestResolvePythonPrefersImportable(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t,
		map[string]string{"py": `C:\Windows\py.exe`, "python": `C:\python\python.exe`},
		map[string]string{
			// The 3.12 flag is misregistered and answers with 3.13.
			`C:\Windows\py.exe -3.12 -c ` + pythonProbe: "3 13\nImportError: no llmlingua",
			`C:\Windows\py.exe -3.11 -c ` + pythonProbe: "3 11\n",
			`C:\Windows\py.exe -3.10 -c ` + pythonProbe: "3 10\nImportError: no llmlingua",
			`C:\python\python.exe -c ` + pythonProbe:    "3 13\nImportError: no llmlingua",
		})
	got := resolvePython(`C:\app\companion\compressor_server.py`, "", "", "windows", look, run)
	if got.Path != `C:\Windows\py.exe` || strings.Join(got.Args, " ") != "-3.11" {
		t.Fatalf("interpreter = %+v, want py -3.11", got)
	}
	if got.Note != "" {
		t.Fatalf("note = %q, want empty for a working interpreter", got.Note)
	}
}

// TestResolvePythonFallsBackWithNote pins the actionable note when nothing can
// import llmlingua but a supported Python exists.
func TestResolvePythonFallsBackWithNote(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t,
		map[string]string{"python": `C:\python\python.exe`},
		map[string]string{
			`C:\python\python.exe -c ` + pythonProbe: "3 12\nImportError: no llmlingua",
		})
	got := resolvePython("", "", "", "windows", look, run)
	if got.Path != `C:\python\python.exe` || got.Note == "" {
		t.Fatalf("interpreter = %+v, want the python path with a note", got)
	}
	if !strings.Contains(got.Note, "llmlingua") || !strings.Contains(got.Note, "setup-windows.ps1") {
		t.Fatalf("note = %q, want an install hint", got.Note)
	}
}

// TestResolvePythonRejectsUnsupportedOnly pins that an only-3.13 machine is
// reported as unsupported, not silently chosen as ready.
func TestResolvePythonRejectsUnsupportedOnly(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t,
		map[string]string{"python": `C:\python\python.exe`},
		map[string]string{
			`C:\python\python.exe -c ` + pythonProbe: "3 13\nImportError: no llmlingua",
		})
	got := resolvePython("", "", "", "windows", look, run)
	if !strings.Contains(got.Note, "3.13") || !strings.Contains(got.Note, "unsupported") {
		t.Fatalf("note = %q, want the unsupported-version hint", got.Note)
	}
}

// TestResolvePythonSkipsDeadLauncherFlags pins that a py version flag without a
// matching install (no version output) is never chosen over a real interpreter.
func TestResolvePythonSkipsDeadLauncherFlags(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t,
		map[string]string{"py": `C:\Windows\py.exe`, "python": `C:\python\python.exe`},
		map[string]string{
			`C:\Windows\py.exe -3.12 -c ` + pythonProbe: "No suitable Python runtime found",
			`C:\Windows\py.exe -3.11 -c ` + pythonProbe: "No suitable Python runtime found",
			`C:\Windows\py.exe -3.10 -c ` + pythonProbe: "3 13\nImportError: no llmlingua",
			`C:\python\python.exe -c ` + pythonProbe:    "3 13\nImportError: no llmlingua",
		})
	got := resolvePython("", "", "", "windows", look, run)
	if got.Path != `C:\Windows\py.exe` || strings.Join(got.Args, " ") != "-3.10" {
		t.Fatalf("interpreter = %+v, want the first interpreter that answered (py -3.10)", got)
	}
	if !strings.Contains(got.Note, "unsupported") {
		t.Fatalf("note = %q", got.Note)
	}
}

// TestResolvePythonVenvFirst pins that a companion venv is preferred.
func TestResolvePythonVenvFirst(t *testing.T) {
	t.Parallel()
	venv := `C:\app\companion\.venv\Scripts\python.exe`
	look, run := fakeEnv(t,
		map[string]string{"python": `C:\python\python.exe`},
		map[string]string{
			venv + ` -c ` + pythonProbe:              "3 12\n",
			`C:\python\python.exe -c ` + pythonProbe: "3 13\nImportError: no llmlingua",
		})
	got := resolvePython(`C:\app\companion\compressor_server.py`, "", "", "windows", look, run)
	if got.Path != venv {
		t.Fatalf("interpreter = %+v, want the venv python", got)
	}
}

// TestResolvePythonExplicitOverride pins that configured interpreters are used
// as-is (with a diagnostic note when they cannot import).
func TestResolvePythonExplicitOverride(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t, nil, map[string]string{
		`C:\custom\python.exe -c ` + pythonProbe: "3 12\nImportError: no llmlingua",
	})
	got := resolvePython("", `C:\custom\python.exe`, "", "windows", look, run)
	if got.Path != `C:\custom\python.exe` || len(got.Args) != 0 {
		t.Fatalf("interpreter = %+v", got)
	}
	if !strings.Contains(got.Note, "cannot import llmlingua") {
		t.Fatalf("note = %q", got.Note)
	}
}

// TestResolvePythonMissing pins the no-Python message.
func TestResolvePythonMissing(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t, nil, nil)
	got := resolvePython("", "", "", "windows", look, run)
	if got.Path != "python" || !strings.Contains(got.Note, "setup-windows.ps1") {
		t.Fatalf("interpreter = %+v", got)
	}
}

// TestResolvePythonConfiguredVenvWins pins the override order: an explicit
// app.companion.venv is probed before the companion .venv and PATH.
func TestResolvePythonConfiguredVenvWins(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t,
		map[string]string{"python": `C:\python\python.exe`},
		map[string]string{
			`D:\venvs\llm\Scripts\python.exe -c ` + pythonProbe:           "3 12\n",
			`C:\app\companion\.venv\Scripts\python.exe -c ` + pythonProbe: "3 12\nImportError: no llmlingua",
			`C:\python\python.exe -c ` + pythonProbe:                      "3 11\nImportError: no llmlingua",
		})
	got := resolvePython(`C:\app\companion\compressor_server.py`, "", `D:\venvs\llm`, "windows", look, run)
	if got.Path != `D:\venvs\llm\Scripts\python.exe` || len(got.Args) != 0 {
		t.Fatalf("interpreter = %+v, want the configured venv", got)
	}
}

// TestResolvePythonMissingVenvFallsThrough pins that an unusable configured
// venv falls back to the companion venv instead of blocking discovery.
func TestResolvePythonMissingVenvFallsThrough(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t,
		map[string]string{"python": `C:\python\python.exe`},
		map[string]string{
			`C:\app\companion\.venv\Scripts\python.exe -c ` + pythonProbe: "3 12\n",
			`C:\python\python.exe -c ` + pythonProbe:                      "3 11\nImportError: no llmlingua",
		})
	got := resolvePython(`C:\app\companion\compressor_server.py`, "", `D:\missing`, "windows", look, run)
	if got.Path != `C:\app\companion\.venv\Scripts\python.exe` {
		t.Fatalf("interpreter = %+v, want the companion venv", got)
	}
}

// TestResolvePythonExplicitPythonBeatsVenv pins that a configured interpreter
// stays authoritative over a configured venv.
func TestResolvePythonExplicitPythonBeatsVenv(t *testing.T) {
	t.Parallel()
	look, run := fakeEnv(t, nil, map[string]string{
		`C:\custom\python.exe -c ` + pythonProbe: "3 12\n",
	})
	got := resolvePython("", `C:\custom\python.exe`, `D:\venvs\llm`, "windows", look, run)
	if got.Path != `C:\custom\python.exe` || got.Note != "" {
		t.Fatalf("interpreter = %+v, want the explicit python", got)
	}
}
