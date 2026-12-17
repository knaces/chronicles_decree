package companion

import (
	"os"
	"path/filepath"
	"strings"
)

const scriptName = "compressor_server.py"

// ResolveScript finds compressor_server.py: packaged <exe dir>/companion,
// then <dataDir>/companion, then a source checkout's companion folder next to
// the server directory. Returns "" when none exists.
func ResolveScript(dataDir string) string {
	exePath := ""
	if exe, err := os.Executable(); err == nil {
		exePath = exe
	}
	cwd, _ := os.Getwd()
	return resolveScript(exePath, dataDir, cwd, scriptFileExists)
}

func scriptFileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// resolveScript is ResolveScript with injectable executable/cwd/existence for
// deterministic tests.
func resolveScript(exePath, dataDir, cwd string, exists func(string) bool) string {
	var candidates []string
	if strings.TrimSpace(exePath) != "" {
		candidates = append(candidates, filepath.Join(filepath.Dir(exePath), "companion", scriptName))
	}
	if strings.TrimSpace(dataDir) != "" {
		candidates = append(candidates, filepath.Join(dataDir, "companion", scriptName))
	}
	if strings.TrimSpace(cwd) != "" {
		for _, rel := range []string{
			"companion",
			filepath.Join("..", "companion"),
			filepath.Join("..", "..", "companion"),
			filepath.Join("..", "..", "..", "companion"),
			filepath.Join("..", "..", "..", "..", "companion"),
		} {
			candidates = append(candidates, filepath.Join(cwd, rel, scriptName))
		}
	}
	for _, candidate := range candidates {
		if exists(candidate) {
			return candidate
		}
	}
	return ""
}
