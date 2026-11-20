package companion

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func status(path string, major, minor int, ready bool) InterpreterStatus {
	return InterpreterStatus{Path: path, Major: major, Minor: minor, Known: true, Ready: ready}
}

// TestPlanSetup pins the decision order: ready venv → ready interpreter →
// supported interpreter → uv → blocked with remediation.
func TestPlanSetup(t *testing.T) {
	t.Parallel()
	opts := SetupOptions{}
	ready := []InterpreterStatus{
		status(`C:\py311\python.exe`, 3, 11, true),
		status(`C:\py313\python.exe`, 3, 13, false),
	}
	unsupported := []InterpreterStatus{status(`C:\py313\python.exe`, 3, 13, false)}
	deadFlag := InterpreterStatus{Path: `C:\Windows\py.exe`, Args: []string{"-3.12"}}

	if p := planSetup(ready, "", true, opts); p.Action != SetupNone {
		t.Fatalf("ready venv = %+v, want none", p)
	}
	if p := planSetup(ready, "", true, SetupOptions{Force: true}); p.Action != SetupPython || p.Base.Major != 3 || p.Base.Minor != 11 {
		t.Fatalf("force = %+v, want recreate via the importable interpreter", p)
	}
	if p := planSetup(unsupported, "", false, opts); p.Action != SetupBlocked || !strings.Contains(p.Reason, "astral-sh.uv") {
		t.Fatalf("unsupported-only = %+v, want blocked with uv guidance", p)
	}
	if p := planSetup(unsupported, `C:\bin\uv.exe`, false, opts); p.Action != SetupUV || p.UVPath != `C:\bin\uv.exe` {
		t.Fatalf("unsupported with uv = %+v, want uv", p)
	}
	if p := planSetup(ready, `C:\bin\uv.exe`, false, SetupOptions{UseUV: true}); p.Action != SetupUV {
		t.Fatalf("-companion-uv = %+v, want uv", p)
	}
	if p := planSetup(ready, "", false, SetupOptions{UseUV: true}); p.Action != SetupBlocked {
		t.Fatalf("-companion-uv without uv = %+v, want blocked", p)
	}
	if p := planSetup(ready, "", false, SetupOptions{CUDA: true}); p.TorchIndex != "https://download.pytorch.org/whl/cu121" {
		t.Fatalf("cuda torch index = %q", p.TorchIndex)
	}

	// A launcher flag that never answered must not be chosen over a real one.
	withDead := append([]InterpreterStatus{deadFlag}, ready...)
	if p := planSetup(withDead, "", false, opts); p.Action != SetupPython || p.Base.Path != `C:\py311\python.exe` {
		t.Fatalf("dead launcher flag = %+v, want the importable interpreter", p)
	}
}

func TestEnvWithout(t *testing.T) {
	t.Parallel()
	env := []string{"PATH=x", "pylauncher_allow_install=1", "HOME=y"}
	got := envWithout(env, "PYLAUNCHER_ALLOW_INSTALL")
	if len(got) != 2 || strings.Contains(strings.Join(got, ","), "pylauncher") {
		t.Fatalf("env = %v", got)
	}
}

func TestVenvPythonPath(t *testing.T) {
	t.Parallel()
	got := venvPythonPath(filepath.Join("x", ".venv"))
	if runtime.GOOS == "windows" {
		if !strings.Contains(got, "Scripts") || !strings.HasSuffix(got, "python.exe") {
			t.Fatalf("windows venv path = %q", got)
		}
		return
	}
	if !strings.HasSuffix(got, filepath.Join("bin", "python")) {
		t.Fatalf("posix venv path = %q", got)
	}
}
