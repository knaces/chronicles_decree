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

// minNodeMajor is the oldest Node.js the sidecar runs on.
const minNodeMajor = 20

// probeTimeout bounds one `node --version` call.
const probeTimeout = 10 * time.Second

// NodeRuntime is the resolved Node.js executable. Note says what is missing; it
// is empty when the sidecar can be launched.
type NodeRuntime struct {
	Path string
	Note string
}

// NodeProbe carries injectable lookup/exec seams for deterministic tests. Zero
// fields use the real process seams.
type NodeProbe struct {
	LookPath func(string) (string, error)
	Run      func(context.Context, string, ...string) ([]byte, error)
	Stat     func(string) (os.FileInfo, error)
	Getenv   func(string) string
	GOOS     string
}

func (p NodeProbe) withDefaults() NodeProbe {
	if p.GOOS == "" {
		p.GOOS = runtime.GOOS
	}
	if p.LookPath == nil {
		p.LookPath = exec.LookPath
	}
	if p.Run == nil {
		p.Run = func(ctx context.Context, name string, args ...string) ([]byte, error) {
			pctx, cancel := context.WithTimeout(ctx, probeTimeout)
			defer cancel()
			return exec.CommandContext(pctx, name, args...).Output()
		}
	}
	if p.Stat == nil {
		p.Stat = os.Stat
	}
	if p.Getenv == nil {
		p.Getenv = os.Getenv
	}
	return p
}

// ResolveNode reports whether the sidecar at script can be launched: Node.js
// (configured, on PATH, or in the Windows default folder) and the packages the
// setup installs next to it.
func ResolveNode(script, configured string) NodeRuntime {
	return ResolveNodeWith(script, configured, NodeProbe{})
}

// ResolveNodeWith is ResolveNode with injectable seams.
func ResolveNodeWith(script, configured string, probe NodeProbe) NodeRuntime {
	probe = probe.withDefaults()
	path, note := findNode(context.Background(), configured, probe)
	if note != "" {
		return NodeRuntime{Path: path, Note: note}
	}
	// onnxruntime-node arrives with transformers; both must be installed.
	modules := filepath.Join(companionDir(script), "node_modules")
	for _, name := range []string{filepath.Join("@huggingface", "transformers"), "onnxruntime-node", "js-tiktoken"} {
		if _, err := probe.Stat(filepath.Join(modules, name, "package.json")); err != nil {
			return NodeRuntime{Path: path, Note: "its packages are not installed"}
		}
	}
	// npm writes this file last, so a stopped or running install lacks it.
	if _, err := probe.Stat(filepath.Join(modules, ".package-lock.json")); err != nil {
		return NodeRuntime{Path: path, Note: "its packages are not completely installed"}
	}
	if _, err := probe.Stat(script); err != nil {
		return NodeRuntime{Path: path, Note: "it has not been built"}
	}
	return NodeRuntime{Path: path}
}

func findNode(ctx context.Context, configured string, probe NodeProbe) (path, note string) {
	path = strings.TrimSpace(configured)
	if path == "" {
		if found, err := probe.LookPath("node"); err == nil {
			path = found
		} else if probe.GOOS == "windows" {
			// A server started before Node was installed has the old PATH.
			candidate := filepath.Join(probe.Getenv("ProgramFiles"), "nodejs", "node.exe")
			if _, err := probe.Stat(candidate); err == nil {
				path = candidate
			}
		}
	}
	if path == "" {
		return "", "Node.js is not installed"
	}
	out, err := probe.Run(ctx, path, "--version")
	if err != nil {
		return path, fmt.Sprintf("%s did not run", path)
	}
	version := strings.TrimSpace(string(out))
	major, _, _ := strings.Cut(strings.TrimPrefix(version, "v"), ".")
	if n, err := strconv.Atoi(major); err != nil || n < minNodeMajor {
		return path, fmt.Sprintf("Node.js %s is too old (%d or newer is needed)", version, minNodeMajor)
	}
	return path, ""
}
