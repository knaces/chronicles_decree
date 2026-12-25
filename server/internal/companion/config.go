package companion

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// DefaultPort is the loopback compression sidecar port.
const DefaultPort = 8099

// NewConfig builds a companion Config with loopback normalization and the
// default port. Wildcard/empty listen addresses become 127.0.0.1; an explicit
// non-loopback host is preserved (the manager logs a warning).
func NewConfig(host string, port int) Config {
	if port <= 0 {
		port = DefaultPort
	}
	return Config{Host: normalizeHost(host), Port: port}
}

// normalizeHost trims a listen host and maps empty/wildcard binds to loopback.
func normalizeHost(host string) string {
	h := strings.TrimSpace(host)
	if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") {
		h = strings.TrimSuffix(strings.TrimPrefix(h, "["), "]")
	}
	switch h {
	case "", "0.0.0.0", "::", "*":
		return "127.0.0.1"
	default:
		return h
	}
}

// IsLoopbackHost reports whether a normalized listen host is loopback.
func isLoopbackHost(host string) bool {
	h := normalizeHost(host)
	if strings.EqualFold(h, "localhost") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return ip.IsLoopback()
	}
	return false
}

// Endpoint returns the loopback HTTP base URL for host/port.
func Endpoint(host string, port int) string {
	h := normalizeHost(host)
	if port <= 0 {
		port = DefaultPort
	}
	return "http://" + net.JoinHostPort(h, strconv.Itoa(port))
}

// EndpointURL returns the sidecar base URL.
func (c Config) EndpointURL() string { return Endpoint(c.Host, c.Port) }

// HealthURL returns the sidecar /health URL.
func (c Config) HealthURL() string { return Endpoint(c.Host, c.Port) + "/health" }

// CompressURL returns the sidecar /compress URL.
func (c Config) CompressURL() string { return Endpoint(c.Host, c.Port) + "/compress" }

// ConfigFromValues reads the effective app config companion.* keys strictly.
// Every key must be present with the right type and within bounds; there are no
// fallback copies of shipped defaults here.
func ConfigFromValues(values map[string]any, dataDir string) (Config, error) {
	root, ok := values["companion"]
	if !ok {
		return Config{}, fieldErr("companion", "missing")
	}
	section, ok := root.(map[string]any)
	if !ok {
		return Config{}, fieldErr("companion", "must be an object")
	}
	enabled, err := readBool(section, "companion", "autolaunch")
	if err != nil {
		return Config{}, err
	}
	listen, err := readString(section, "companion", "listen")
	if err != nil {
		return Config{}, err
	}
	port, err := readInt(section, "companion", "port")
	if err != nil {
		return Config{}, err
	}
	if port < 1 || port > 65535 {
		return Config{}, fieldErr("companion.port", "must be between 1 and 65535")
	}
	node, err := readString(section, "companion", "node")
	if err != nil {
		return Config{}, err
	}
	allowed, err := readModels(section, "allowed_models")
	if err != nil {
		return Config{}, err
	}
	preload, err := readModels(section, "preload")
	if err != nil {
		return Config{}, err
	}
	maxResident, err := readInt(section, "companion", "max_resident")
	if err != nil {
		return Config{}, err
	}
	if maxResident < 0 {
		return Config{}, fieldErr("companion.max_resident", "must be >= 0")
	}
	interval, err := readInt(section, "companion", "interval_seconds")
	if err != nil {
		return Config{}, err
	}
	if interval < 1 {
		return Config{}, fieldErr("companion.interval_seconds", "must be >= 1")
	}
	healthTimeout, err := readInt(section, "companion", "health_timeout_seconds")
	if err != nil {
		return Config{}, err
	}
	if healthTimeout < 1 {
		return Config{}, fieldErr("companion.health_timeout_seconds", "must be >= 1")
	}
	startupGrace, err := readInt(section, "companion", "startup_grace_seconds")
	if err != nil {
		return Config{}, err
	}
	if startupGrace < 0 {
		return Config{}, fieldErr("companion.startup_grace_seconds", "must be >= 0")
	}
	return Config{
		Enabled:       enabled,
		Host:          normalizeHost(listen),
		Port:          port,
		Script:        ResolveScript(dataDir),
		Node:          node,
		AllowedModels: allowed,
		Preload:       preload,
		MaxResident:   maxResident,
		Interval:      time.Duration(interval) * time.Second,
		HealthTimeout: time.Duration(healthTimeout) * time.Second,
		StartupGrace:  time.Duration(startupGrace) * time.Second,
		DataDir:       dataDir,
	}, nil
}

// readModels reads a list of the model tiers the sidecar ships.
func readModels(section map[string]any, key string) ([]string, error) {
	list, err := readStringList(section, "companion", key)
	if err != nil {
		return nil, err
	}
	for _, name := range list {
		if name != "base" && name != "large" {
			return nil, fieldErr("companion."+key, `entries must be "base" or "large"`)
		}
	}
	return list, nil
}

func fieldErr(path, detail string) error {
	return apperr.Validation("invalid companion config: "+path+": "+detail, detail)
}

func readBool(section map[string]any, prefix, key string) (bool, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return false, fieldErr(path, "missing")
	}
	b, ok := v.(bool)
	if !ok {
		return false, fieldErr(path, "must be a boolean")
	}
	return b, nil
}

func readString(section map[string]any, prefix, key string) (string, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return "", fieldErr(path, "missing")
	}
	s, ok := v.(string)
	if !ok {
		return "", fieldErr(path, "must be a string")
	}
	return s, nil
}

func readInt(section map[string]any, prefix, key string) (int, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return 0, fieldErr(path, "missing")
	}
	n, ok := toInt(v)
	if !ok {
		return 0, fieldErr(path, "must be an integer")
	}
	return n, nil
}

func toInt(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int32:
		return int(n), true
	case int64:
		return int(n), true
	case float32:
		f := float64(n)
		if math.IsNaN(f) || math.IsInf(f, 0) || math.Trunc(f) != f {
			return 0, false
		}
		return int(f), true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
			return 0, false
		}
		return int(n), true
	case json.Number:
		i, err := n.Int64()
		if err != nil {
			return 0, false
		}
		return int(i), true
	default:
		return 0, false
	}
}

func toFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case int:
		return float64(n), true
	case int32:
		return float64(n), true
	case int64:
		return float64(n), true
	case float32:
		return float64(n), true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return 0, false
		}
		return n, true
	case json.Number:
		f, err := n.Float64()
		if err != nil {
			return 0, false
		}
		return f, true
	default:
		return 0, false
	}
}

func readFloat(section map[string]any, prefix, key string) (float64, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return 0, fieldErr(path, "missing")
	}
	f, ok := toFloat(v)
	if !ok {
		return 0, fieldErr(path, "must be a number")
	}
	return f, nil
}

func readStringList(section map[string]any, prefix, key string) ([]string, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return nil, fieldErr(path, "missing")
	}
	switch list := v.(type) {
	case []string:
		return append([]string(nil), list...), nil
	case []any:
		out := make([]string, 0, len(list))
		for i, item := range list {
			s, ok := item.(string)
			if !ok {
				return nil, fieldErr(fmt.Sprintf("%s[%d]", path, i), "must be a string")
			}
			out = append(out, s)
		}
		return out, nil
	default:
		return nil, fieldErr(path, "must be an array of strings")
	}
}
