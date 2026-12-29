package companion

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func validCompanionValues() map[string]any {
	return map[string]any{
		"companion": map[string]any{
			"enabled":                true,
			"autolaunch":             true,
			"listen":                 "0.0.0.0",
			"port":                   float64(8099),
			"node":                   "",
			"allowed_models":         []any{},
			"preload":                []any{},
			"max_resident":           float64(0),
			"interval_seconds":       float64(15),
			"health_timeout_seconds": float64(5),
			"startup_grace_seconds":  float64(120),
		},
	}
}

func TestLaunchArgsCarryResidency(t *testing.T) {
	values := validCompanionValues()
	section := values["companion"].(map[string]any)
	section["allowed_models"] = []any{"base"}
	section["preload"] = []any{"base"}
	section["max_resident"] = float64(1)
	cfg, err := ConfigFromValues(values, "")
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(launchArgs("s.mjs", cfg), " ")
	want := "s.mjs --host 127.0.0.1 --port 8099 --allow base --preload base --max-resident 1"
	if got != want {
		t.Fatalf("args = %q, want %q", got, want)
	}
}

func TestEndpointNormalization(t *testing.T) {
	cases := []struct {
		host string
		port int
		want string
	}{
		{"", 0, "http://127.0.0.1:8099"},
		{"0.0.0.0", 8099, "http://127.0.0.1:8099"},
		{"::", 8099, "http://127.0.0.1:8099"},
		{"[::]", 8099, "http://127.0.0.1:8099"},
		{"127.0.0.1", 9000, "http://127.0.0.1:9000"},
		{"localhost", 1234, "http://localhost:1234"},
		{"192.168.1.5", 8081, "http://192.168.1.5:8081"},
		{"::1", 8099, "http://[::1]:8099"},
	}
	for _, tc := range cases {
		if got := Endpoint(tc.host, tc.port); got != tc.want {
			t.Fatalf("Endpoint(%q, %d) = %q, want %q", tc.host, tc.port, got, tc.want)
		}
	}
	cfg := NewConfig("0.0.0.0", 0)
	if cfg.Host != "127.0.0.1" || cfg.Port != 8099 {
		t.Fatalf("NewConfig = %+v", cfg)
	}
	cfg = NewConfig("192.168.1.5", 9001)
	if cfg.Host != "192.168.1.5" || cfg.Port != 9001 {
		t.Fatalf("NewConfig non-loopback = %+v", cfg)
	}
	if got := cfg.HealthURL(); got != "http://192.168.1.5:9001/health" {
		t.Fatalf("HealthURL = %q", got)
	}
	if got := cfg.CompressURL(); got != "http://192.168.1.5:9001/compress" {
		t.Fatalf("CompressURL = %q", got)
	}
	if isLoopbackHost("127.0.0.1") != true || isLoopbackHost("localhost") != true || isLoopbackHost("::1") != true {
		t.Fatal("loopback hosts not detected")
	}
	if isLoopbackHost("192.168.1.5") {
		t.Fatal("non-loopback host detected as loopback")
	}
}

func TestConfigFromValuesValid(t *testing.T) {
	dataDir := t.TempDir()
	script := filepath.Join(dataDir, "companion", "dist", "compressor_server.mjs")
	writeTempFile(t, filepath.Join(dataDir, "companion", "package.json"), "{}")
	cfg, err := ConfigFromValues(validCompanionValues(), dataDir)
	if err != nil {
		t.Fatalf("ConfigFromValues: %v", err)
	}
	if !cfg.Enabled || cfg.Host != "127.0.0.1" || cfg.Port != 8099 ||
		cfg.Node != "" ||
		cfg.Interval != 15*time.Second || cfg.HealthTimeout != 5*time.Second ||
		cfg.StartupGrace != 120*time.Second || cfg.DataDir != dataDir ||
		cfg.Script != script {
		t.Fatalf("config = %+v", cfg)
	}

	values := validCompanionValues()
	section := values["companion"].(map[string]any)
	section["autolaunch"] = false
	section["listen"] = "192.168.1.20"
	section["port"] = 9000
	section["node"] = "C:/node.exe"
	section["interval_seconds"] = 7
	section["health_timeout_seconds"] = 3
	section["startup_grace_seconds"] = 0
	cfg, err = ConfigFromValues(values, "")
	if err != nil {
		t.Fatalf("ConfigFromValues custom: %v", err)
	}
	if cfg.Enabled || cfg.Host != "192.168.1.20" || cfg.Port != 9000 ||
		cfg.Node != "C:/node.exe" ||
		cfg.Interval != 7*time.Second || cfg.HealthTimeout != 3*time.Second ||
		cfg.StartupGrace != 0 {
		t.Fatalf("custom config = %+v", cfg)
	}
}

func TestConfigFromValuesStrict(t *testing.T) {
	keys := []string{
		"enabled", "autolaunch", "listen", "port", "node",
		"interval_seconds", "health_timeout_seconds", "startup_grace_seconds",
	}
	for _, key := range keys {
		values := validCompanionValues()
		delete(values["companion"].(map[string]any), key)
		_, err := ConfigFromValues(values, "")
		if err == nil {
			t.Fatalf("missing %s: expected error", key)
		}
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("missing %s: not validation: %v", key, err)
		}
		if !strings.Contains(err.Error(), "companion."+key) {
			t.Fatalf("missing %s: error did not name key: %v", key, err)
		}
	}

	if _, err := ConfigFromValues(map[string]any{}, ""); err == nil || !strings.Contains(err.Error(), "companion") {
		t.Fatalf("missing section error = %v", err)
	}
	if _, err := ConfigFromValues(map[string]any{"companion": "nope"}, ""); err == nil {
		t.Fatal("non-object section should fail")
	}

	bad := []struct {
		name  string
		key   string
		value any
	}{
		{"autolaunch string", "autolaunch", "yes"},
		{"listen int", "listen", 1},
		{"port string", "port", "8099"},
		{"port fractional", "port", 8099.5},
		{"port zero", "port", 0},
		{"port high", "port", 70000},
		{"node int", "node", 3},
		{"allowed unknown", "allowed_models", []any{"gpt2"}},
		{"preload string", "preload", "base"},
		{"resident negative", "max_resident", -1},
		{"interval zero", "interval_seconds", 0},
		{"interval float", "interval_seconds", 1.5},
		{"health zero", "health_timeout_seconds", 0},
		{"grace negative", "startup_grace_seconds", -1},
	}
	for _, tc := range bad {
		values := validCompanionValues()
		values["companion"].(map[string]any)[tc.key] = tc.value
		_, err := ConfigFromValues(values, "")
		if err == nil {
			t.Fatalf("%s: expected error", tc.name)
		}
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: not validation: %v", tc.name, err)
		}
		if !strings.Contains(err.Error(), "companion."+tc.key) {
			t.Fatalf("%s: error did not name key: %v", tc.name, err)
		}
	}
}

func TestResolveScriptSeam(t *testing.T) {
	exe := filepath.Join("C:", "app", "chronicles-decree.exe")
	dataDir := filepath.Join("C:", "data")
	cwd := filepath.Join("C:", "repo", "server")
	exeCandidate := filepath.Join(filepath.Dir(exe), "companion", "package.json")
	dataCandidate := filepath.Join(dataDir, "companion", "package.json")
	checkoutCandidate := filepath.Join(cwd, "..", "companion", "package.json")
	script := func(manifest string) string {
		return filepath.Join(filepath.Dir(manifest), "dist", scriptName)
	}

	only := func(paths ...string) func(string) bool {
		set := map[string]bool{}
		for _, p := range paths {
			set[filepath.Clean(p)] = true
		}
		return func(p string) bool { return set[filepath.Clean(p)] }
	}
	if got := resolveScript(exe, dataDir, cwd, only(exeCandidate, dataCandidate, checkoutCandidate)); got != script(exeCandidate) {
		t.Fatalf("exe precedence = %q", got)
	}
	if got := resolveScript(exe, dataDir, cwd, only(dataCandidate, checkoutCandidate)); got != script(dataCandidate) {
		t.Fatalf("dataDir precedence = %q", got)
	}
	if got := resolveScript(exe, dataDir, cwd, only(checkoutCandidate)); got != script(checkoutCandidate) {
		t.Fatalf("checkout fallback = %q", got)
	}
	if got := resolveScript(exe, dataDir, cwd, only()); got != "" {
		t.Fatalf("missing script = %q", got)
	}
}

func writeTempFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}
