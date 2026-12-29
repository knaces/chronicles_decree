// Package companion supervises the optional Node.js LLMLingua-2 sidecar over
// loopback HTTP, exposes the single health/status model, and provides the HTTP
// client and environment setup helper.
//
// The server boots even when the companion is absent: runtime resolution
// and process launch happen asynchronously, liveness and readiness are distinct,
// and external sidecars are never launched, killed, or shut down.
package companion

import "time"

// Health is one sidecar /health payload. Liveness is carried by the success of
// the probe (a 2xx answer); Ready is the sidecar's own readiness answer.
type Health struct {
	Status  string   `json:"status"`
	Ready   bool     `json:"ready"`
	Models  []string `json:"models"`
	Default string   `json:"default"`
	Error   string   `json:"error,omitempty"`
	// Embed says this build of the sidecar can also embed text.
	Embed bool `json:"embed,omitempty"`
}

// Status states reported by Manager.Status.
const (
	// StateOff: the administrator does not use the companion. It is neither
	// started nor looked for.
	StateOff      = "off"
	StateDisabled = "disabled"
	StateNotSetUp = "not_set_up"
	StateExternal = "external"
	StateStarting = "starting"
	StateRunning  = "running"
	StateLoading  = "loading"
	StateUnready  = "unready"
	StateBackoff  = "backoff"
	StateStopped  = "stopped"
	StateError    = "error"
)

// Status is the single cached companion status model. All consumers (admin
// routes, compressor worker, degraded banner) read this instead of keeping
// their own health caches.
type Status struct {
	Enabled      bool     `json:"enabled"`
	Managed      bool     `json:"managed"`
	Running      bool     `json:"running"`
	State        string   `json:"state"`
	Liveness     bool     `json:"liveness"`
	Ready        bool     `json:"ready"`
	Endpoint     string   `json:"endpoint"`
	Script       string   `json:"script"`
	Runtime      string   `json:"runtime"`
	RuntimeNote  string   `json:"runtime_note,omitempty"`
	Model        string   `json:"model,omitempty"`
	Models       []string `json:"models,omitempty"`
	DefaultModel string   `json:"default_model,omitempty"`
	Error        string   `json:"error,omitempty"`
	LastProbeAt  int64    `json:"last_probe_at,omitempty"`
	Restarts     int      `json:"restarts"`
	BackoffUntil int64    `json:"backoff_until,omitempty"`
	// SetupCommand installs the sidecar; set while it cannot be launched.
	SetupCommand string `json:"setup_command,omitempty"`
	// Where a launched sidecar is installed, and what removes it. Shared means
	// the user's folder, which every copy of the app uses.
	Shared        bool   `json:"shared"`
	PackagesDir   string `json:"packages_dir,omitempty"`
	ModelsDir     string `json:"models_dir,omitempty"`
	RemoveCommand string `json:"remove_command,omitempty"`
}

// Config is the companion supervision configuration (from app.companion.*).
type Config struct {
	// Off means the administrator does not use the companion at all.
	Off bool
	// Enabled lets the server start it; else it only connects to a running one.
	Enabled bool
	Host    string
	Port    int
	Script  string
	Node    string
	// Model residency, passed to a launched sidecar as flags.
	AllowedModels []string
	Preload       []string
	MaxResident   int
	Interval      time.Duration
	HealthTimeout time.Duration
	StartupGrace  time.Duration
	DataDir       string
}
