// Companion environment installer: the same setup the PowerShell script does,
// available from the server binary so Windows deployments never need to change
// the PowerShell execution policy (`chronicles-server -companion-setup`).
//
// The logic is intentionally small and explicit: probe interpreters, prefer one
// that can import llmlingua, create an isolated venv (or let uv download a
// managed Python), install requirements, verify the import.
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
)

// SetupOptions configures the companion installer.
type SetupOptions struct {
	// VEnv is the target venv (default: <companion dir>/.venv).
	VEnv string
	// CUDA installs CUDA torch wheels instead of the CPU index.
	CUDA bool
	// UseUV uses uv to download a managed Python even when a system one exists.
	UseUV bool
	// Force recreates an existing venv.
	Force bool
	// Check only reports the environment (returns an error when not ready).
	Check bool
	// SkipVerify skips the final import check.
	SkipVerify bool
}

// SetupAction is what the installer will do.
type SetupAction string

const (
	// SetupNone means the venv already imports llmlingua.
	SetupNone SetupAction = "none"
	// SetupPython creates the venv with a discovered interpreter.
	SetupPython SetupAction = "python"
	// SetupUV creates the venv with uv's managed Python.
	SetupUV SetupAction = "uv"
	// SetupBlocked means no usable interpreter or uv was found.
	SetupBlocked SetupAction = "blocked"
)

// InterpreterStatus is one probed interpreter.
type InterpreterStatus struct {
	Path  string
	Args  []string
	Major int
	Minor int
	Known bool
	Ready bool
}

// setupPlan is the resolved decision before anything is executed.
type setupPlan struct {
	Action     SetupAction
	Base       InterpreterStatus
	UVPath     string
	TorchIndex string
	Reason     string
}

// RunSetup creates or repairs the companion venv. It writes a readable report
// to out and returns an error when the environment is (still) not usable.
func RunSetup(ctx context.Context, script string, opts SetupOptions, out io.Writer) error {
	if strings.TrimSpace(script) == "" {
		return fmt.Errorf("companion/compressor_server.py was not found next to this binary; " +
			"pass the packaged companion folder or run from the package directory")
	}
	dir := filepath.Dir(script)
	if strings.TrimSpace(opts.VEnv) == "" {
		opts.VEnv = filepath.Join(dir, ".venv")
	}
	venvPython := venvPythonPath(opts.VEnv)
	requirements := filepath.Join(dir, "requirements.txt")

	printf(out, "==> companion: %s\n", script)
	printf(out, "==> venv: %s\n", opts.VEnv)
	if filepath.Clean(opts.VEnv) != filepath.Clean(filepath.Join(dir, ".venv")) {
		printf(out, "==> runtime: set app.companion.venv to %q so the server finds this venv\n", opts.VEnv)
	}

	infos := ProbeInterpreters(script, opts.VEnv)
	uvPath := uvPath()
	venvReady := false
	if _, err := os.Stat(venvPython); err == nil {
		venvReady = probeImportable(ctx, venvPython)
		if st := probeStatus(ctx, venvPython, nil); st.Known {
			printf(out, "==> venv python: %s (%d.%d, llmlingua=%v)\n",
				venvPython, st.Major, st.Minor, st.Ready)
		}
	}

	if opts.Check {
		println(out, "")
		println(out, "Interpreter                                    Version   llmlingua  usable")
		println(out, "-----------------------------------------------------------------------")
		for _, info := range infos {
			label := info.Path
			if len(info.Args) > 0 {
				label += " " + strings.Join(info.Args, " ")
			}
			version := "?"
			if info.Known {
				version = fmt.Sprintf("%d.%d", info.Major, info.Minor)
			}
			printf(out, "%-46s %-9s %-10v %v\n", label, version, info.Ready, usable(info))
		}
		if uvPath != "" {
			printf(out, "\nuv available: %s (pass -companion-uv to use it)\n", uvPath)
		} else {
			println(out, "\nuv not installed (optional: winget install --id astral-sh.uv)")
		}
		if !venvReady {
			return fmt.Errorf("companion venv is not ready; run chronicles-server -companion-setup")
		}
		println(out, "\ncompanion environment is ready")
		return nil
	}

	plan := planSetup(infos, uvPath, venvReady, opts)
	switch plan.Action {
	case SetupNone:
		println(out, "venv already imports llmlingua; nothing to do (use -companion-force to recreate).")
		return nil
	case SetupBlocked:
		println(out, plan.Reason)
		return fmt.Errorf("companion setup blocked: no usable Python or uv")
	}

	if venvReady || dirExists(opts.VEnv) {
		printf(out, "==> recreating %s\n", opts.VEnv)
		if err := os.RemoveAll(opts.VEnv); err != nil {
			return fmt.Errorf("remove venv: %w", err)
		}
	}
	if plan.Action == SetupUV {
		printf(out, "==> creating venv with uv (%s)\n", plan.UVPath)
		if err := runStream(ctx, out, plan.UVPath, "venv", "--python", "3.12", opts.VEnv); err != nil {
			return fmt.Errorf("uv venv failed: %w", err)
		}
		printf(out, "==> installing requirements with uv (torch index: %s)\n", plan.TorchIndex)
		if err := runStream(ctx, out, plan.UVPath,
			"pip", "install", "--python", venvPython,
			"--extra-index-url", plan.TorchIndex, "-r", requirements); err != nil {
			return fmt.Errorf("uv pip install failed: %w", err)
		}
	} else {
		base := plan.Base
		label := base.Path
		if len(base.Args) > 0 {
			label += " " + strings.Join(base.Args, " ")
		}
		printf(out, "==> creating venv with %s (%d.%d)\n", label, base.Major, base.Minor)
		args := append([]string{}, base.Args...)
		args = append(args, "-m", "venv", opts.VEnv)
		if err := runStream(ctx, out, base.Path, args...); err != nil {
			return fmt.Errorf("python -m venv failed: %w (install the full Python distribution, not the Store alias)", err)
		}
		if err := runStream(ctx, out, venvPython, "-m", "pip", "install",
			"--disable-pip-version-check", "--upgrade", "pip", "setuptools", "wheel"); err != nil {
			return fmt.Errorf("pip upgrade failed: %w", err)
		}
		printf(out, "==> installing requirements (torch index: %s)\n", plan.TorchIndex)
		if err := runStream(ctx, out, venvPython, "-m", "pip", "install",
			"--disable-pip-version-check", "--extra-index-url", plan.TorchIndex,
			"-r", requirements); err != nil {
			return fmt.Errorf("pip install failed: %w", err)
		}
	}

	if !opts.SkipVerify {
		println(out, "==> verifying imports")
		if err := runStream(ctx, out, venvPython, "-c",
			"import sys, torch, llmlingua; print('python', sys.version.split()[0]); "+
				"print('torch', torch.__version__); print('llmlingua ok')"); err != nil {
			return fmt.Errorf("import check failed: %w (Python 3.10-3.12, 64-bit, is required)", err)
		}
	}

	printf(out, "\nCompanion environment is ready: %s\n", venvPython)
	println(out, "Restart chronicles-server; its log should show the companion answering with ready=yes.")
	return nil
}

// printf/println write to the setup report. A closed stdout must not abort the
// venv work, so write errors are deliberately ignored.
func printf(w io.Writer, format string, args ...any) { _, _ = fmt.Fprintf(w, format, args...) }
func println(w io.Writer, args ...any)               { _, _ = fmt.Fprintln(w, args...) }

// planSetup resolves what to do from the probes and the options.
func planSetup(infos []InterpreterStatus, uvPath string, venvReady bool, opts SetupOptions) setupPlan {
	torchIndex := "https://download.pytorch.org/whl/cpu"
	if opts.CUDA {
		torchIndex = "https://download.pytorch.org/whl/cu121"
	}
	plan := setupPlan{TorchIndex: torchIndex, UVPath: uvPath}
	if venvReady && !opts.Force {
		plan.Action = SetupNone
		return plan
	}
	if opts.UseUV {
		if uvPath == "" {
			plan.Action = SetupBlocked
			plan.Reason = "uv was requested but is not installed (winget install --id astral-sh.uv)."
			return plan
		}
		plan.Action = SetupUV
		return plan
	}
	for _, info := range infos {
		if info.Ready {
			plan.Action = SetupPython
			plan.Base = info
			return plan
		}
	}
	for _, info := range infos {
		if usable(info) {
			plan.Action = SetupPython
			plan.Base = info
			return plan
		}
	}
	if uvPath != "" {
		plan.Action = SetupUV
		return plan
	}
	plan.Action = SetupBlocked
	plan.Reason = strings.Join([]string{
		"No compatible Python 3.10-3.12 found, and uv is not installed.",
		"",
		"Pick one:",
		"  1. winget install -e --id Python.Python.3.12",
		"     (also disable the Microsoft Store 'python' alias: Settings -> Apps ->",
		"      Advanced app settings -> App execution aliases)",
		"  2. winget install --id astral-sh.uv",
		"     chronicles-server -companion-setup -companion-uv",
		"  3. Skip the sidecar: the built-in heuristic and the browser worker keep",
		"     working (set app.companion.autolaunch=false to stop launch attempts).",
	}, "\n")
	return plan
}

// ProbeInterpreters lists candidate interpreters with their probe results.
func ProbeInterpreters(script, venv string) []InterpreterStatus {
	candidates := pythonCandidates(script, venv, runtime.GOOS, exec.LookPath)
	out := make([]InterpreterStatus, 0, len(candidates))
	ctx := context.Background()
	for _, candidate := range candidates {
		out = append(out, probeStatus(ctx, candidate.Path, candidate.Args))
	}
	return out
}

// probeStatus runs the version+import probe for one interpreter.
func probeStatus(ctx context.Context, path string, args []string) InterpreterStatus {
	status := InterpreterStatus{Path: path, Args: args}
	name, probeArgs := pythonCandidate{Path: path, Args: args}.probe()
	out, err := runPythonEnv(ctx, name, probeArgs...)
	major, minor, ok := parsePythonVersion(out)
	status.Major, status.Minor, status.Known = major, minor, ok
	status.Ready = ok && err == nil
	return status
}

func probeImportable(ctx context.Context, path string) bool {
	return probeStatus(ctx, path, nil).Ready
}

func usable(info InterpreterStatus) bool {
	return info.Known && supportedPython(info.Major, info.Minor)
}

// venvPythonPath is the interpreter inside a venv for this OS.
func venvPythonPath(venv string) string {
	return venvPython(venv, runtime.GOOS)
}

func uvPath() string {
	path, err := exec.LookPath("uv")
	if err != nil {
		return ""
	}
	return path
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// runStream runs a command with output forwarded to the report writer.
func runStream(ctx context.Context, out io.Writer, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = envWithout(os.Environ(), "PYLAUNCHER_ALLOW_INSTALL")
	cmd.Stdout = out
	cmd.Stderr = out
	return cmd.Run()
}

// envWithout copies an environment minus one key. The Windows py launcher
// treats PYLAUNCHER_ALLOW_INSTALL's *presence* as consent to install, so it must
// be absent, not empty, or probes can open Store/winget.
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
