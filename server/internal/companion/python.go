package companion

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// PythonInterpreter is a resolved interpreter plus its leading arguments (for
// example py -3.12). Note is a one-line explanation for logs/status (empty when
// the chosen interpreter is supported and imports llmlingua).
type PythonInterpreter struct {
	Path string
	Args []string
	Note string
}

// PythonConfig is the optional interpreter override pair. Python wins over VEnv
// when both are set; VEnv wins over the companion's own .venv.
type PythonConfig struct {
	Python string
	VEnv   string
}

// PythonProbe carries injectable lookup/exec seams for deterministic tests.
// Zero fields use the real process seams.
type PythonProbe struct {
	LookPath func(string) (string, error)
	Run      func(context.Context, string, ...string) ([]byte, error)
	GOOS     string
	Timeout  time.Duration
}

// probeTimeout bounds one interpreter probe; importing llmlingua loads torch,
// which can take a few seconds on a cold cache.
const probeTimeout = 20 * time.Second

// pythonProbe prints the version before importing llmlingua so a failed import
// still tells us which Python answered.
const pythonProbe = "import sys;v=sys.version_info;print(v[0],v[1]);import llmlingua"

type pythonCandidate struct {
	Path string
	Args []string
}

type probedPython struct {
	candidate  pythonCandidate
	major      int
	minor      int
	version    bool
	importable bool
	mismatch   bool
	ready      bool
}

// ResolvePython picks the companion interpreter: explicit python, an explicit
// venv, companion/.venv, then platform candidates (py -3.12/-3.11/-3.10,
// python3, python), probing version, launcher consistency, and importability.
func ResolvePython(script string, cfg PythonConfig) PythonInterpreter {
	return ResolvePythonWith(script, cfg, PythonProbe{})
}

// ResolvePythonWith is ResolvePython with injectable lookup/run seams.
func ResolvePythonWith(script string, cfg PythonConfig, probe PythonProbe) PythonInterpreter {
	goos := probe.GOOS
	if goos == "" {
		goos = runtime.GOOS
	}
	look := probe.LookPath
	if look == nil {
		look = exec.LookPath
	}
	run := probe.Run
	if run == nil {
		run = defaultProbeRun(probe.Timeout)
	}
	ctx := context.Background()

	override := strings.TrimSpace(cfg.Python)
	if override != "" {
		return PythonInterpreter{Path: override, Note: describePython(ctx, pythonCandidate{Path: override}, run)}
	}

	candidates := pythonCandidates(script, strings.TrimSpace(cfg.VEnv), goos, look)
	if len(candidates) == 0 {
		return PythonInterpreter{
			Path: fallbackPythonName(goos),
			Note: "no Python found; on Windows run companion\\setup-windows.ps1 (or install Python 3.10-3.12)",
		}
	}
	results := make([]probedPython, 0, len(candidates))
	for _, candidate := range candidates {
		results = append(results, probeCandidate(ctx, run, candidate))
	}
	// 1. Fully usable: supported version, launcher consistent, imports llmlingua.
	for _, result := range results {
		if result.ready {
			return PythonInterpreter{Path: result.candidate.Path, Args: append([]string(nil), result.candidate.Args...)}
		}
	}
	// 2. Supported version that cannot import llmlingua (still runnable, with note).
	for _, result := range results {
		if result.version && !result.mismatch && supportedPython(result.major, result.minor) {
			return PythonInterpreter{
				Path: result.candidate.Path,
				Args: append([]string(nil), result.candidate.Args...),
				Note: fmt.Sprintf(
					"python %d.%d cannot import llmlingua; open Settings -> Compression or run "+
						"companion\\setup-windows.ps1 (Windows) / companion/setup.sh to create the venv",
					result.major, result.minor),
			}
		}
	}
	// 3. Fallback: prefer an interpreter that actually answered with a matching
	// launcher (a py version flag with no matching install prints a banner and
	// exits non-zero).
	fallback := results[0]
	for _, result := range results {
		if result.version && !result.mismatch {
			fallback = result
			break
		}
	}
	note := "no usable Python found"
	switch {
	case fallback.version && !fallback.mismatch:
		note = fmt.Sprintf(
			"python %d.%d is unsupported (use 3.10-3.12) and cannot import llmlingua; "+
				"run companion\\setup-windows.ps1 (Windows) / companion/setup.sh",
			fallback.major, fallback.minor)
	case fallback.mismatch:
		note = fmt.Sprintf(
			"no usable Python found (launcher %q reported python %d.%d); "+
				"run companion\\setup-windows.ps1 (Windows) / companion/setup.sh",
			strings.Join(fallback.candidate.Args, " "), fallback.major, fallback.minor)
	}
	return PythonInterpreter{
		Path: fallback.candidate.Path,
		Args: append([]string(nil), fallback.candidate.Args...),
		Note: note,
	}
}

func defaultProbeRun(timeout time.Duration) func(context.Context, string, ...string) ([]byte, error) {
	if timeout <= 0 {
		timeout = probeTimeout
	}
	return func(ctx context.Context, name string, args ...string) ([]byte, error) {
		if ctx == nil {
			ctx = context.Background()
		}
		pctx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		return runPythonEnv(pctx, name, args...)
	}
}

// runPythonEnv executes a command with the launcher auto-install variable
// removed (its presence, not its value, enables the Store/winget prompt).
func runPythonEnv(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = envWithout(os.Environ(), "PYLAUNCHER_ALLOW_INSTALL")
	return cmd.CombinedOutput()
}

// pythonCandidates lists interpreters to probe: configured venv, companion
// venv, Windows launcher versions, then PATH.
func pythonCandidates(script, venv, goos string, look func(string) (string, error)) []pythonCandidate {
	var candidates []pythonCandidate
	seen := map[string]bool{}
	add := func(path string, args ...string) {
		key := path + "\x00" + strings.Join(args, "\x00")
		if path == "" || seen[key] {
			return
		}
		seen[key] = true
		candidates = append(candidates, pythonCandidate{Path: path, Args: args})
	}
	if venv != "" {
		add(venvPython(venv, goos))
	}
	if script != "" {
		add(venvPython(filepath.Join(filepath.Dir(script), ".venv"), goos))
	}
	if goos == "windows" {
		if py, err := look("py"); err == nil {
			for _, version := range []string{"-3.12", "-3.11", "-3.10"} {
				add(py, version)
			}
		}
	}
	for _, name := range []string{"python3", "python"} {
		if path, err := look(name); err == nil {
			add(path)
		}
	}
	return candidates
}

func fallbackPythonName(goos string) string {
	if goos == "windows" {
		return "python"
	}
	return "python3"
}

// venvPython is the interpreter inside a venv for the given platform.
func venvPython(venv, goos string) string {
	if goos == "windows" {
		return filepath.Join(venv, "Scripts", "python.exe")
	}
	return filepath.Join(venv, "bin", "python")
}

func probeCandidate(ctx context.Context, run func(context.Context, string, ...string) ([]byte, error), candidate pythonCandidate) probedPython {
	args := append(append([]string{}, candidate.Args...), "-c", pythonProbe)
	out, err := run(ctx, candidate.Path, args...)
	major, minor, ok := parsePythonVersion(out)
	mismatch := ok && launcherMismatch(candidate.Args, major, minor)
	return probedPython{
		candidate:  candidate,
		major:      major,
		minor:      minor,
		version:    ok,
		importable: err == nil,
		mismatch:   mismatch,
		ready:      ok && err == nil && !mismatch && supportedPython(major, minor),
	}
}

// describePython probes an explicit override once for the status/log note.
func describePython(ctx context.Context, candidate pythonCandidate, run func(context.Context, string, ...string) ([]byte, error)) string {
	args := append(append([]string{}, candidate.Args...), "-c", pythonProbe)
	out, err := run(ctx, candidate.Path, args...)
	major, minor, ok := parsePythonVersion(out)
	if !ok {
		return "configured Python did not report a version"
	}
	supported := supportedPython(major, minor)
	switch {
	case err != nil && !supported:
		return fmt.Sprintf("python %d.%d is unsupported (use 3.10-3.12) and cannot import llmlingua; "+
			"run companion\\setup-windows.ps1 (Windows) / companion/setup.sh", major, minor)
	case err != nil:
		return fmt.Sprintf("python %d.%d cannot import llmlingua; "+
			"run companion\\setup-windows.ps1 (Windows) / companion/setup.sh to create the venv", major, minor)
	case !supported:
		return fmt.Sprintf("python %d.%d is unsupported (use 3.10-3.12); "+
			"run companion\\setup-windows.ps1 (Windows) / companion/setup.sh", major, minor)
	default:
		return ""
	}
}

// launcherMismatch reports whether a version-flag argument (-3.12) disagrees
// with the version that actually answered.
func launcherMismatch(args []string, major, minor int) bool {
	for _, arg := range args {
		arg = strings.TrimSpace(arg)
		if !strings.HasPrefix(arg, "-3.") {
			continue
		}
		n, err := strconv.Atoi(strings.TrimPrefix(arg, "-3."))
		if err != nil {
			continue
		}
		if major != 3 || minor != n {
			return true
		}
	}
	return false
}

// parsePythonVersion finds the "3 12" line in a probe result. Interpreter
// output order is not guaranteed (a traceback can arrive before stdout), so
// every line is considered.
func parsePythonVersion(out []byte) (major, minor int, ok bool) {
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) != 2 {
			continue
		}
		major, err := strconv.Atoi(fields[0])
		if err != nil {
			continue
		}
		minor, err = strconv.Atoi(fields[1])
		if err != nil {
			continue
		}
		return major, minor, true
	}
	return 0, 0, false
}

// supportedPython is the documented range for the companion (3.10-3.12).
func supportedPython(major, minor int) bool {
	return major == 3 && minor >= 10 && minor <= 12
}

// envWithout copies an environment minus one key. The Windows py launcher
// treats PYLAUNCHER_ALLOW_INSTALL's presence as consent to install, so it must
// be absent, not empty.
func envWithout(env []string, key string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env))
	for _, entry := range env {
		if strings.HasPrefix(strings.ToUpper(entry), strings.ToUpper(prefix)) {
			continue
		}
		out = append(out, entry)
	}
	return out
}
