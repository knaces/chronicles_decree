package companion

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func validCompanionValues() map[string]any {
	return map[string]any{
		"companion": map[string]any{
			"autolaunch":             true,
			"listen":                 "0.0.0.0",
			"port":                   float64(8099),
			"python":                 "",
			"venv":                   "",
			"interval_seconds":       float64(15),
			"health_timeout_seconds": float64(5),
			"startup_grace_seconds":  float64(120),
		},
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
	script := filepath.Join(dataDir, "companion", "compressor_server.py")
	writeTempFile(t, script, "# fake")
	cfg, err := ConfigFromValues(validCompanionValues(), dataDir)
	if err != nil {
		t.Fatalf("ConfigFromValues: %v", err)
	}
	if !cfg.Enabled || cfg.Host != "127.0.0.1" || cfg.Port != 8099 ||
		cfg.Python != "" || cfg.VEnv != "" ||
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
	section["python"] = "py"
	section["venv"] = "C:/venv"
	section["interval_seconds"] = 7
	section["health_timeout_seconds"] = 3
	section["startup_grace_seconds"] = 0
	cfg, err = ConfigFromValues(values, "")
	if err != nil {
		t.Fatalf("ConfigFromValues custom: %v", err)
	}
	if cfg.Enabled || cfg.Host != "192.168.1.20" || cfg.Port != 9000 ||
		cfg.Python != "py" || cfg.VEnv != "C:/venv" ||
		cfg.Interval != 7*time.Second || cfg.HealthTimeout != 3*time.Second ||
		cfg.StartupGrace != 0 {
		t.Fatalf("custom config = %+v", cfg)
	}
}

func TestConfigFromValuesStrict(t *testing.T) {
	keys := []string{
		"autolaunch", "listen", "port", "python", "venv",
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
		{"python int", "python", 3},
		{"venv bool", "venv", true},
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
	exe := filepath.Join("C:", "app", "chronicles-server.exe")
	dataDir := filepath.Join("C:", "data")
	cwd := filepath.Join("C:", "repo", "server")
	exeCandidate := filepath.Join(filepath.Dir(exe), "companion", scriptName)
	dataCandidate := filepath.Join(dataDir, "companion", scriptName)
	checkoutCandidate := filepath.Join(cwd, "..", "companion", scriptName)

	only := func(paths ...string) func(string) bool {
		set := map[string]bool{}
		for _, p := range paths {
			set[filepath.Clean(p)] = true
		}
		return func(p string) bool { return set[filepath.Clean(p)] }
	}
	if got := resolveScript(exe, dataDir, cwd, only(exeCandidate, dataCandidate, checkoutCandidate)); got != exeCandidate {
		t.Fatalf("exe precedence = %q", got)
	}
	if got := resolveScript(exe, dataDir, cwd, only(dataCandidate, checkoutCandidate)); got != dataCandidate {
		t.Fatalf("dataDir precedence = %q", got)
	}
	if got := resolveScript(exe, dataDir, cwd, only(checkoutCandidate)); got != checkoutCandidate {
		t.Fatalf("checkout fallback = %q", got)
	}
	if got := resolveScript(exe, dataDir, cwd, only()); got != "" {
		t.Fatalf("missing script = %q", got)
	}
}
