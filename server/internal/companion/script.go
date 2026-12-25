package companion

import (
	"os"
	"path/filepath"
	"strings"
)

// The sidecar is the bundle the companion project builds into its dist folder;
// its packages and lockfile live one level up, in the companion folder.
const scriptName = "compressor_server.mjs"

func companionDir(script string) string {
	return filepath.Dir(filepath.Dir(script))
}

// ResolveScript finds the sidecar script by its companion folder (the one with
// package.json): packaged <exe dir>/companion, then <dataDir>/companion, then a
// source checkout's companion folder. The script itself may not be built yet.
// Returns "" when there is no companion folder.
func ResolveScript(dataDir string) string {
	exePath := ""
	if exe, err := os.Executable(); err == nil {
		exePath = exe
	}
	cwd, _ := os.Getwd()
	return resolveScript(exePath, dataDir, cwd, fileExists)
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// resolveScript is ResolveScript with injectable executable/cwd/existence for
// deterministic tests.
func resolveScript(exePath, dataDir, cwd string, exists func(string) bool) string {
	var candidates []string
	if strings.TrimSpace(exePath) != "" {
		candidates = append(candidates, filepath.Join(filepath.Dir(exePath), "companion"))
	}
	if strings.TrimSpace(dataDir) != "" {
		candidates = append(candidates, filepath.Join(dataDir, "companion"))
	}
	if strings.TrimSpace(cwd) != "" {
		up := []string{cwd}
		for range 5 {
			candidates = append(candidates, filepath.Join(append(up, "companion")...))
			up = append(up, "..")
		}
	}
	for _, dir := range candidates {
		if exists(filepath.Join(dir, "package.json")) {
			return filepath.Join(dir, "dist", scriptName)
		}
	}
	return ""
}

// cacheDir is where the sidecar keeps downloaded models: the data folder, which
// is writable even when the installed bundle is not.
func cacheDir(dataDir string) string {
	if strings.TrimSpace(dataDir) == "" {
		return ""
	}
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		abs = dataDir
	}
	return filepath.Join(abs, "companion-models")
}
