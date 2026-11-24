// Companion interpreter resolution: pick a Python that can actually import
// llmlingua, not just the first one on PATH.
//
// Windows makes this necessary: the `py` launcher can point a version flag at
// an unrelated install, the Store alias answers "python" with a stub, and
// llmlingua/torch wheels lag new Python releases. Choosing by importability
// avoids the common "installed Python 3.13, companion never works" case.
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

// PythonInterpreter is a resolved interpreter plus its leading arguments
// (for example `py -3.12`).
type PythonInterpreter struct {
	Path string
	Args []string
	// Note is a one-line explanation for the server log (empty when the
	// chosen interpreter imports llmlingua).
	Note string
}

// probeTimeout bounds one interpreter probe; importing llmlingua loads torch,
// which can take a few seconds on a cold cache.
const probeTimeout = 20 * time.Second

// pythonProbe reports the version and whether llmlingua imports:
//
//	import sys; v = sys.version_info; print(v[0], v[1]); import llmlingua
//
// The version prints before the import error, so a failed import still tells
// us which Python answered.
const pythonProbe = "import sys;v=sys.version_info;print(v[0],v[1]);import llmlingua"

// Interpreter candidate: a command plus its leading arguments.
type pythonCandidate struct {
	Path string
	Args []string
}

// PythonConfig is the optional interpreter override pair. Python wins over
// VEnv when both are set; VEnv wins over the companion's own .venv.
type PythonConfig struct {
	Python string
	VEnv   string
}

// ResolvePython picks the companion interpreter: explicit python, an explicit
// venv, the companion venv, then a Python that can import llmlingua, then the
// newest supported version (with a note), then a plain fallback.
func ResolvePython(script string, cfg PythonConfig) PythonInterpreter {
	return resolvePython(script, cfg.Python, cfg.VEnv, runtime.GOOS, exec.LookPath, runPython)
}

// resolvePython is ResolvePython with injectable lookup/exec for tests.
func resolvePython(
	script, override, venv, goos string,
	look func(string) (string, error),
	run func(string, ...string) ([]byte, error),
) PythonInterpreter {
	if strings.TrimSpace(override) != "" {
		path := strings.TrimSpace(override)
		return PythonInterpreter{Path: path, Note: describe(path, nil, run)}
	}
	candidates := pythonCandidates(script, venv, goos, look)
	if len(candidates) == 0 {
		return PythonInterpreter{
			Path: fallbackPythonName(goos),
			Note: "no Python found; on Windows run companion\\setup-windows.ps1 (or install Python 3.10-3.12)",
		}
	}

	type probed struct {
		candidate pythonCandidate
		major     int
		minor     int
		version   bool
		ready     bool
	}
	results := make([]probed, 0, len(candidates))
	for _, candidate := range candidates {
		name, args := candidate.probe()
		out, err := run(name, args...)
		major, minor, ok := parsePythonVersion(out)
		results = append(results, probed{
			candidate: candidate, major: major, minor: minor, version: ok, ready: err == nil && ok,
		})
	}
	for _, result := range results {
		if result.ready {
			return PythonInterpreter{Path: result.candidate.Path, Args: result.candidate.Args}
		}
	}
	for _, result := range results {
		if result.version && supportedPython(result.major, result.minor) {
			return PythonInterpreter{
				Path: result.candidate.Path,
				Args: result.candidate.Args,
				Note: fmt.Sprintf(
					"python %d.%d cannot import llmlingua; open Settings -> Compression or run "+
						"companion\\setup-windows.ps1 (Windows) / companion/setup.sh to create the venv",
					result.major, result.minor),
			}
		}
	}
	// Prefer an interpreter that actually answered (a py version flag with no
	// matching install prints a banner and exits non-zero).
	fallback := results[0]
	for _, result := range results {
		if result.version {
			fallback = result
			break
		}
	}
	note := "no usable Python found"
	if fallback.version {
		note = fmt.Sprintf(
			"python %d.%d is unsupported (use 3.10-3.12) and cannot import llmlingua; "+
				"run companion\\setup-windows.ps1 (Windows) / companion/setup.sh",
			fallback.major, fallback.minor)
	}
	return PythonInterpreter{Path: fallback.candidate.Path, Args: fallback.candidate.Args, Note: note}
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

// describe probes an explicit override once, for the log line.
func describe(path string, args []string, run func(string, ...string) ([]byte, error)) string {
	candidate := pythonCandidate{Path: path, Args: args}
	name, probeArgs := candidate.probe()
	out, err := run(name, probeArgs...)
	major, minor, ok := parsePythonVersion(out)
	switch {
	case ok && err != nil:
		return fmt.Sprintf("python %d.%d cannot import llmlingua", major, minor)
	case ok:
		return ""
	default:
		return "configured Python did not report a version"
	}
}

// probe runs the version+import probe for this candidate.
func (c pythonCandidate) probe() (string, []string) {
	args := append([]string{}, c.Args...)
	args = append(args, "-c", pythonProbe)
	return c.Path, args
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

// runPython executes a probe with a bounded timeout and no launcher auto-install.
func runPython(name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout)
	defer cancel()
	return runPythonEnv(ctx, name, args...)
}

// runPythonEnv executes a command with the launcher auto-install variable
// removed (its presence, not its value, enables the Windows Store/winget prompt).
func runPythonEnv(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = envWithout(os.Environ(), "PYLAUNCHER_ALLOW_INSTALL")
	return cmd.CombinedOutput()
}
