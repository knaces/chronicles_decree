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

// SetupOptions configures the Go-owned companion environment setup.
type SetupOptions struct {
	// Venv is the target venv (default: <companion dir>/.venv).
	Venv string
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
	SetupNone    SetupAction = "none"
	SetupPython  SetupAction = "python"
	SetupUV      SetupAction = "uv"
	SetupBlocked SetupAction = "blocked"
)

// InterpreterStatus is one probed interpreter.
type InterpreterStatus struct {
	Path     string
	Args     []string
	Major    int
	Minor    int
	Known    bool
	Ready    bool
	Mismatch bool
}

// SetupEnv carries injectable process/filesystem seams for deterministic tests.
// Zero fields use the real seams.
type SetupEnv struct {
	GOOS         string
	LookPath     func(string) (string, error)
	Probe        func(ctx context.Context, name string, args ...string) ([]byte, error)
	Run          func(ctx context.Context, out io.Writer, name string, args ...string) error
	Stat         func(string) (os.FileInfo, error)
	RemoveAll    func(string) error
	ProbeTimeout time.Duration
}

func (e SetupEnv) withDefaults() SetupEnv {
	if e.GOOS == "" {
		e.GOOS = runtime.GOOS
	}
	if e.LookPath == nil {
		e.LookPath = exec.LookPath
	}
	if e.Probe == nil {
		e.Probe = defaultProbeRun(e.ProbeTimeout)
	}
	if e.Run == nil {
		e.Run = defaultRunStream
	}
	if e.Stat == nil {
		e.Stat = os.Stat
	}
	if e.RemoveAll == nil {
		e.RemoveAll = os.RemoveAll
	}
	return e
}

func defaultRunStream(ctx context.Context, out io.Writer, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = envWithout(os.Environ(), "PYLAUNCHER_ALLOW_INSTALL")
	cmd.Stdout = out
	cmd.Stderr = out
	return cmd.Run()
}

type setupPlan struct {
	Action     SetupAction
	Base       InterpreterStatus
	UVPath     string
	TorchIndex string
	Reason     string
}

// setupCommand is the shell command that prepares the environment for the
// sidecar at script. The setup scripts ship next to it in every package.
func setupCommand(script, goos string) string {
	dir := filepath.Dir(script)
	if goos == "windows" {
		return `powershell -ExecutionPolicy Bypass -File "` + filepath.Join(dir, "setup-windows.ps1") + `"`
	}
	return `bash "` + filepath.Join(dir, "setup.sh") + `"`
}

// RunSetup creates or repairs the companion venv using real process seams.
func RunSetup(ctx context.Context, script string, opts SetupOptions, out io.Writer) error {
	return RunSetupWith(ctx, script, opts, out, SetupEnv{})
}

// RunSetupWith is RunSetup with injectable seams for tests.
func RunSetupWith(ctx context.Context, script string, opts SetupOptions, out io.Writer, env SetupEnv) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if out == nil {
		out = io.Discard
	}
	env = env.withDefaults()
	if strings.TrimSpace(script) == "" {
		return fmt.Errorf("companion/compressor_server.py was not found next to this binary; " +
			"pass the packaged companion folder or run from the package directory")
	}
	dir := filepath.Dir(script)
	opts.Venv = strings.TrimSpace(opts.Venv)
	if opts.Venv == "" {
		opts.Venv = filepath.Join(dir, ".venv")
	}
	venvPythonPath := venvPython(opts.Venv, env.GOOS)
	requirements := filepath.Join(dir, "requirements.txt")

	printf(out, "==> companion: %s\n", script)
	printf(out, "==> venv: %s\n", opts.Venv)
	if filepath.Clean(opts.Venv) != filepath.Clean(filepath.Join(dir, ".venv")) {
		printf(out, "==> runtime: set app.companion.venv to %q so the server finds this venv\n", opts.Venv)
	}

	infos := probeInterpreters(ctx, script, opts.Venv, env)
	uvPath := lookupUV(env)
	venvReady := false
	if _, err := env.Stat(venvPythonPath); err == nil {
		st := probeStatus(ctx, env, venvPythonPath, nil)
		venvReady = st.Ready
		if st.Known {
			printf(out, "==> venv python: %s (%d.%d, llmlingua=%v)\n",
				venvPythonPath, st.Major, st.Minor, st.Ready)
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

	baseInfos := make([]InterpreterStatus, 0, len(infos))
	for _, info := range infos {
		// Never pick the target venv's own interpreter as the base for
		// recreating that venv: it is removed before the base runs.
		if filepath.Clean(info.Path) == filepath.Clean(venvPythonPath) {
			continue
		}
		baseInfos = append(baseInfos, info)
	}
	plan := planSetup(baseInfos, uvPath, venvReady, opts)
	switch plan.Action {
	case SetupNone:
		println(out, "venv already imports llmlingua; nothing to do (use -companion-force to recreate).")
		return nil
	case SetupBlocked:
		println(out, plan.Reason)
		return fmt.Errorf("companion setup blocked: no usable Python or uv")
	}

	if venvReady || dirExists(env, opts.Venv) {
		printf(out, "==> recreating %s\n", opts.Venv)
		if err := env.RemoveAll(opts.Venv); err != nil {
			return fmt.Errorf("remove venv: %w", err)
		}
	}
	if plan.Action == SetupUV {
		printf(out, "==> creating venv with uv (%s)\n", plan.UVPath)
		if err := env.Run(ctx, out, plan.UVPath, "venv", "--python", "3.12", opts.Venv); err != nil {
			return fmt.Errorf("uv venv failed: %w", err)
		}
		printf(out, "==> installing requirements with uv (torch index: %s)\n", plan.TorchIndex)
		if err := env.Run(ctx, out, plan.UVPath,
			"pip", "install", "--python", venvPythonPath,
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
		args = append(args, "-m", "venv", opts.Venv)
		if err := env.Run(ctx, out, base.Path, args...); err != nil {
			return fmt.Errorf("python -m venv failed: %w (install the full Python distribution, not the Store alias)", err)
		}
		if err := env.Run(ctx, out, venvPythonPath, "-m", "pip", "install",
			"--disable-pip-version-check", "--upgrade", "pip", "setuptools", "wheel"); err != nil {
			return fmt.Errorf("pip upgrade failed: %w", err)
		}
		printf(out, "==> installing requirements (torch index: %s)\n", plan.TorchIndex)
		if err := env.Run(ctx, out, venvPythonPath, "-m", "pip", "install",
			"--disable-pip-version-check", "--extra-index-url", plan.TorchIndex,
			"-r", requirements); err != nil {
			return fmt.Errorf("pip install failed: %w", err)
		}
	}

	if !opts.SkipVerify {
		println(out, "==> verifying imports")
		if err := env.Run(ctx, out, venvPythonPath, "-c",
			"import sys, torch, llmlingua; print('python', sys.version.split()[0]); "+
				"print('torch', torch.__version__); print('llmlingua ok')"); err != nil {
			return fmt.Errorf("import check failed: %w (Python 3.10-3.12, 64-bit, is required)", err)
		}
	}

	printf(out, "\nCompanion environment is ready: %s\n", venvPythonPath)
	println(out, "Restart chronicles-server; its log should show the companion answering with ready=yes.")
	return nil
}

func printf(w io.Writer, format string, args ...any) { _, _ = fmt.Fprintf(w, format, args...) }
func println(w io.Writer, args ...any)               { _, _ = fmt.Fprintln(w, args...) }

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
		"  3. Skip the sidecar: chats work without it, older turns just stay uncompressed",
		"     (set app.companion.autolaunch=false to stop launch attempts).",
	}, "\n")
	return plan
}

// ProbeInterpreters lists candidate interpreters with their probe results.
func ProbeInterpreters(script, venv string) []InterpreterStatus {
	return probeInterpreters(context.Background(), script, venv, SetupEnv{}.withDefaults())
}

func probeInterpreters(ctx context.Context, script, venv string, env SetupEnv) []InterpreterStatus {
	candidates := pythonCandidates(script, venv, env.GOOS, env.LookPath)
	out := make([]InterpreterStatus, 0, len(candidates))
	for _, candidate := range candidates {
		out = append(out, probeStatus(ctx, env, candidate.Path, candidate.Args))
	}
	return out
}

func probeStatus(ctx context.Context, env SetupEnv, path string, args []string) InterpreterStatus {
	status := InterpreterStatus{Path: path, Args: append([]string(nil), args...)}
	timeout := env.ProbeTimeout
	if timeout <= 0 {
		timeout = probeTimeout
	}
	pctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	probeArgs := append(append([]string{}, args...), "-c", pythonProbe)
	out, err := env.Probe(pctx, path, probeArgs...)
	major, minor, ok := parsePythonVersion(out)
	mismatch := ok && launcherMismatch(args, major, minor)
	status.Major, status.Minor, status.Known = major, minor, ok
	status.Mismatch = mismatch
	status.Ready = ok && err == nil && !mismatch && supportedPython(major, minor)
	return status
}

func usable(info InterpreterStatus) bool {
	return info.Known && !info.Mismatch && supportedPython(info.Major, info.Minor)
}

func lookupUV(env SetupEnv) string {
	path, err := env.LookPath("uv")
	if err != nil {
		return ""
	}
	return path
}

func dirExists(env SetupEnv, path string) bool {
	info, err := env.Stat(path)
	return err == nil && info.IsDir()
}
