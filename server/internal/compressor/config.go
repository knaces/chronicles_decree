package compressor

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/scroll"
)

// EngineConfig is one entry of the profile compression.engines registry:
// priority-ordered engines with per-engine enable switches.
type EngineConfig struct {
	ID      string // server | browser
	Enabled bool
}

// BrowserConfig is the app compression.browser.* policy handed to a ready
// browser engine through the claim route (rate is the fraction of tokens
// kept; model auto means the browser adapter probe).
type BrowserConfig struct {
	Rate            float64
	Quantize        string // auto | int8 | fp16
	Model           string // auto | base | large
	ForceTokens     []string
	DropConsecutive bool
}

// Config is the resolved server-side compression configuration for one profile
// scan. Values come from app compression.server.* policy, the profile
// compression.* opt-in/server-option keys, and the profile scan thresholds
// (keep_turns/min_chars) through ConfigFromEffective. Engines is the ordered
// profile compression.engines registry (index 0 = highest priority) with the
// server entry disabled when a server switch turns it off; Enabled requires at
// least one enabled engine entry (all-off means no compression). Browser holds the app compression.browser.*
// settings served to the browser engine by the claim route.
type Config struct {
	Enabled         bool
	Rate            float64
	KeepTurns       int
	MinChars        int
	MaxPerScan      int
	Provider        string // auto | heuristic | llmlingua2
	Endpoint        string
	Model           string
	Quantize        string
	Timeout         time.Duration
	ForceTokens     []string
	DropConsecutive bool
	Engines         []EngineConfig
	Browser         BrowserConfig
}

// EngineEnabled reports whether engine id is effectively enabled.
func (c Config) EngineEnabled(id string) bool {
	for _, entry := range c.Engines {
		if entry.ID == id && entry.Enabled {
			return true
		}
	}
	return false
}

// Provider is one server-side compression backend.
type Provider interface {
	Name() string
	Compress(ctx context.Context, text string, rate float64) (string, error)
}

// KeepForProfile maps a compression profile to the fraction of tokens kept:
// light 0.8, balanced 0.65, strong 0.5, custom the bounded rate (default 0.65),
// off 0. Unknown/empty profiles resolve to balanced (shared scroll policy).
func KeepForProfile(profile string, rate float64) float64 {
	return scroll.CompressionKeep(profile, rate)
}

// SelectProvider resolves the compression provider: forced heuristic always
// uses the pure-Go provider; auto/llmlingua2 use the sidecar only when it is
// healthy and an endpoint is configured; otherwise the heuristic is used so
// companion absence degrades instead of blocking.
func SelectProvider(cfg Config, companionHealthy bool) Provider {
	switch strings.ToLower(strings.TrimSpace(cfg.Provider)) {
	case "heuristic":
		return Heuristic{}
	case "auto", "llmlingua2", "llmlingua":
		if companionHealthy && strings.TrimSpace(cfg.Endpoint) != "" {
			return NewLLMLingua(cfg.Endpoint, LLMLinguaOptions{
				Model:           cfg.Model,
				Quantize:        cfg.Quantize,
				ForceTokens:     cfg.ForceTokens,
				DropConsecutive: cfg.DropConsecutive,
				Timeout:         cfg.Timeout,
			})
		}
		return Heuristic{}
	default:
		return Heuristic{}
	}
}

// ProviderReady reports whether the compression backend selected for cfg is
// usable: the heuristic fallback is always ready, and a sidecar is selected
// only when healthy. Status uses this with the same selection rules as the
// worker so admin Ready never disagrees with the running provider.
func ProviderReady(cfg Config, companionHealthy bool) bool {
	p := SelectProvider(cfg, companionHealthy)
	if p == nil {
		return false
	}
	if p.Name() == "heuristic" {
		return true
	}
	return companionHealthy
}

// CompanionEndpointFromApp derives the supervised companion sidecar endpoint
// from the effective application config companion.listen/port values.
func CompanionEndpointFromApp(appValues map[string]any) (string, error) {
	section, err := nestedSection(appValues, "companion")
	if err != nil {
		return "", err
	}
	listen, err := reqString(section, "companion", "listen")
	if err != nil {
		return "", err
	}
	port, err := reqInt(section, "companion", "port")
	if err != nil {
		return "", err
	}
	if port < 1 || port > 65535 {
		return "", validationErr("companion.port", "must be between 1 and 65535")
	}
	return companion.Endpoint(listen, port), nil
}

// ConfigFromEffective resolves the worker Config from effective application
// values (compression.server.* and compression.browser.*) and profile values
// (compression.*). All keys are required with strict types (no fallback
// copies of shipped defaults).
// Policy rules: server.enabled, profile use_server:false and server_profile
// off each disable only the server engine, so arbitration falls to the browser
// entry; profile use_server:false is
// allowed only when scope.allow_opt_out is true (else validation error);
// server_profile must be in scope.allowed_profiles unless opting out; custom
// rate must be within scope.custom_rate_min..custom_rate_max; profile
// keep_turns/min_chars scan thresholds are capped by the server limits.
func ConfigFromEffective(appValues, profileValues map[string]any) (Config, error) {
	server, err := nestedSection(appValues, "compression", "server")
	if err != nil {
		return Config{}, err
	}
	const sp = "compression.server"
	enabled, err := reqBool(server, sp, "enabled")
	if err != nil {
		return Config{}, err
	}
	return configFromServerAndProfile(server, profileValues, appValues, enabled, sp)
}

func configFromServerAndProfile(server, profileValues, appValues map[string]any, enabled bool, sp string) (Config, error) {
	scope, err := reqObject(server, sp, "scope")
	if err != nil {
		return Config{}, err
	}
	scopePath := sp + ".scope"
	allowOptOut, err := reqBool(scope, scopePath, "allow_opt_out")
	if err != nil {
		return Config{}, err
	}
	allowedProfiles, err := reqStringList(scope, scopePath, "allowed_profiles")
	if err != nil {
		return Config{}, err
	}
	for i, name := range allowedProfiles {
		if !validProfileName(name) {
			return Config{}, validationErr(fmt.Sprintf("%s.allowed_profiles[%d]", scopePath, i), "must be off|light|balanced|strong|custom")
		}
	}
	customMin, err := reqFloat(scope, scopePath, "custom_rate_min")
	if err != nil {
		return Config{}, err
	}
	customMax, err := reqFloat(scope, scopePath, "custom_rate_max")
	if err != nil {
		return Config{}, err
	}
	if customMin < 0 || customMin > 1 || math.IsNaN(customMin) {
		return Config{}, validationErr(scopePath+".custom_rate_min", "must be between 0 and 1")
	}
	if customMax < 0 || customMax > 1 || math.IsNaN(customMax) {
		return Config{}, validationErr(scopePath+".custom_rate_max", "must be between 0 and 1")
	}
	if customMin > customMax {
		return Config{}, validationErr(scopePath+".custom_rate_min", "must be <= custom_rate_max")
	}

	limits, err := reqObject(server, sp, "limits")
	if err != nil {
		return Config{}, err
	}
	limitsPath := sp + ".limits"
	maxKeepTurns, err := reqInt(limits, limitsPath, "max_keep_turns")
	if err != nil {
		return Config{}, err
	}
	if maxKeepTurns < 0 {
		return Config{}, validationErr(limitsPath+".max_keep_turns", "must be >= 0")
	}
	maxMinChars, err := reqInt(limits, limitsPath, "max_min_chars")
	if err != nil {
		return Config{}, err
	}
	if maxMinChars < 0 {
		return Config{}, validationErr(limitsPath+".max_min_chars", "must be >= 0")
	}

	provider, err := reqString(server, sp, "provider")
	if err != nil {
		return Config{}, err
	}
	provider = strings.TrimSpace(provider)
	if provider != "auto" && provider != "heuristic" && provider != "llmlingua2" {
		return Config{}, validationErr(sp+".provider", "must be auto|heuristic|llmlingua2")
	}
	endpoint, err := reqString(server, sp, "endpoint")
	if err != nil {
		return Config{}, err
	}
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		// Empty endpoint means the supervised companion sidecar address
		// (companion.listen/port), so default auto provider selection can use
		// the autolaunched companion.
		endpoint, err = CompanionEndpointFromApp(appValues)
		if err != nil {
			return Config{}, err
		}
	}
	model, err := reqString(server, sp, "model")
	if err != nil {
		return Config{}, err
	}
	model = strings.TrimSpace(model)
	quantize, err := reqString(server, sp, "quantize")
	if err != nil {
		return Config{}, err
	}
	quantize = strings.TrimSpace(quantize)
	if quantize != "auto" && quantize != "int8" && quantize != "fp16" {
		return Config{}, validationErr(sp+".quantize", "must be auto|int8|fp16")
	}
	timeoutSecs, err := reqInt(server, sp, "timeout_secs")
	if err != nil {
		return Config{}, err
	}
	if timeoutSecs < 1 {
		return Config{}, validationErr(sp+".timeout_secs", "must be >= 1")
	}
	maxPerScan, err := reqInt(server, sp, "max_per_scan")
	if err != nil {
		return Config{}, err
	}
	if maxPerScan < 1 {
		return Config{}, validationErr(sp+".max_per_scan", "must be >= 1")
	}
	forceTokens, err := reqStringList(server, sp, "force_tokens")
	if err != nil {
		return Config{}, err
	}
	dropConsecutive, err := reqBool(server, sp, "drop_consecutive")
	if err != nil {
		return Config{}, err
	}
	browser, err := reqBrowser(appValues)
	if err != nil {
		return Config{}, err
	}

	profile, err := nestedSection(profileValues, "compression")
	if err != nil {
		return Config{}, err
	}
	const pp = "compression"
	useServer, err := reqBool(profile, pp, "use_server")
	if err != nil {
		return Config{}, err
	}
	serverProfileRaw, err := reqString(profile, pp, "server_profile")
	if err != nil {
		return Config{}, err
	}
	serverProfile := strings.ToLower(strings.TrimSpace(serverProfileRaw))
	if !validProfileName(serverProfile) {
		return Config{}, validationErr(pp+".server_profile", "must be off|light|balanced|strong|custom")
	}
	serverRate, err := reqFloat(profile, pp, "server_rate")
	if err != nil {
		return Config{}, err
	}
	if serverRate < 0 || serverRate > 1 || math.IsNaN(serverRate) {
		return Config{}, validationErr(pp+".server_rate", "must be between 0 and 1")
	}
	keepTurns, err := reqInt(profile, pp, "keep_turns")
	if err != nil {
		return Config{}, err
	}
	if keepTurns < 0 {
		return Config{}, validationErr(pp+".keep_turns", "must be >= 0")
	}
	minChars, err := reqInt(profile, pp, "min_chars")
	if err != nil {
		return Config{}, err
	}
	if minChars < 0 {
		return Config{}, validationErr(pp+".min_chars", "must be >= 0")
	}
	engines, err := reqEngines(profile, pp, "engines")
	if err != nil {
		return Config{}, err
	}

	cfg := Config{
		Provider:        provider,
		Endpoint:        endpoint,
		Model:           model,
		Quantize:        quantize,
		Timeout:         time.Duration(timeoutSecs) * time.Second,
		MaxPerScan:      maxPerScan,
		ForceTokens:     append([]string(nil), forceTokens...),
		DropConsecutive: dropConsecutive,
		KeepTurns:       clampCap(keepTurns, maxKeepTurns),
		MinChars:        clampCap(minChars, maxMinChars),
		Engines:         engines,
		Browser:         browser,
	}

	if !useServer {
		if !allowOptOut {
			return Config{}, validationErr(pp+".use_server", "profile cannot opt out of server compression; opt-out is not allowed by server scope")
		}
		cfg.disableServerEngine()
		cfg.Rate = KeepForProfile(serverProfile, serverRate)
		return cfg, nil
	}

	if serverProfile == "off" {
		if !allowOptOut && !containsString(allowedProfiles, "off") {
			return Config{}, validationErr(pp+".server_profile", "profile cannot opt out of server compression; opt-out is not allowed by server scope")
		}
		cfg.disableServerEngine()
		cfg.Rate = 0
		return cfg, nil
	}

	if !containsString(allowedProfiles, serverProfile) {
		return Config{}, validationErr(pp+".server_profile", fmt.Sprintf("profile %q is not allowed by server scope", serverProfile))
	}
	if serverProfile == "custom" {
		if serverRate < customMin || serverRate > customMax {
			return Config{}, validationErr(pp+".server_rate", fmt.Sprintf("must be between %g and %g", customMin, customMax))
		}
	}
	cfg.Rate = KeepForProfile(serverProfile, serverRate)
	if !enabled {
		cfg.disableServerEngine()
		return cfg, nil
	}
	// Any-engine gate: a browser-only registry compresses through the claim
	// route.
	cfg.Enabled = anyEngineEnabled(cfg.Engines)
	return cfg, nil
}

// disableServerEngine turns the server registry entry off, leaving the other
// engines and their order as configured.
func (c *Config) disableServerEngine() {
	for i := range c.Engines {
		if c.Engines[i].ID == "server" {
			c.Engines[i].Enabled = false
		}
	}
	c.Enabled = anyEngineEnabled(c.Engines)
}

func anyEngineEnabled(engines []EngineConfig) bool {
	for _, engine := range engines {
		if engine.Enabled {
			return true
		}
	}
	return false
}

// reqBrowser parses the strict app compression.browser section. Unknown keys
// fail loud here; the shipped schema (additionalProperties:false) rejects
// them at storage resolution as well.
func reqBrowser(appValues map[string]any) (BrowserConfig, error) {
	section, err := nestedSection(appValues, "compression", "browser")
	if err != nil {
		return BrowserConfig{}, err
	}
	const bp = "compression.browser"
	for key := range section {
		switch key {
		case "rate", "quantize", "model", "force_tokens", "drop_consecutive":
		default:
			return BrowserConfig{}, validationErr(bp+"."+key, "unknown key")
		}
	}
	rate, err := reqFloat(section, bp, "rate")
	if err != nil {
		return BrowserConfig{}, err
	}
	if rate < 0.1 || rate > 0.95 || math.IsNaN(rate) {
		return BrowserConfig{}, validationErr(bp+".rate", "must be between 0.1 and 0.95")
	}
	quantize, err := reqString(section, bp, "quantize")
	if err != nil {
		return BrowserConfig{}, err
	}
	quantize = strings.TrimSpace(quantize)
	if quantize != "auto" && quantize != "int8" && quantize != "fp16" {
		return BrowserConfig{}, validationErr(bp+".quantize", "must be auto|int8|fp16")
	}
	model, err := reqString(section, bp, "model")
	if err != nil {
		return BrowserConfig{}, err
	}
	model = strings.TrimSpace(model)
	if model != "auto" && model != "base" && model != "large" {
		return BrowserConfig{}, validationErr(bp+".model", "must be auto|base|large")
	}
	forceTokens, err := reqStringList(section, bp, "force_tokens")
	if err != nil {
		return BrowserConfig{}, err
	}
	dropConsecutive, err := reqBool(section, bp, "drop_consecutive")
	if err != nil {
		return BrowserConfig{}, err
	}
	return BrowserConfig{
		Rate:            rate,
		Quantize:        quantize,
		Model:           model,
		ForceTokens:     append([]string(nil), forceTokens...),
		DropConsecutive: dropConsecutive,
	}, nil
}

func reqEngines(section map[string]any, prefix, key string) ([]EngineConfig, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return nil, validationErr(path, "missing")
	}
	var list []any
	switch raw := v.(type) {
	case []any:
		list = raw
	case []map[string]any:
		list = make([]any, 0, len(raw))
		for _, item := range raw {
			list = append(list, item)
		}
	default:
		return nil, validationErr(path, "must be an array of objects")
	}
	out := make([]EngineConfig, 0, len(list))
	seen := make(map[string]bool, len(list))
	for i, item := range list {
		itemPath := fmt.Sprintf("%s[%d]", path, i)
		obj, ok := item.(map[string]any)
		if !ok {
			return nil, validationErr(itemPath, "must be an object")
		}
		for k := range obj {
			if k != "id" && k != "enabled" {
				return nil, validationErr(itemPath+"."+k, "unknown key")
			}
		}
		id, err := reqString(obj, itemPath, "id")
		if err != nil {
			return nil, err
		}
		id = strings.TrimSpace(id)
		if id != "server" && id != "browser" {
			return nil, validationErr(itemPath+".id", "must be server|browser")
		}
		if seen[id] {
			return nil, validationErr(itemPath+".id", "duplicate engine id")
		}
		seen[id] = true
		enabled, err := reqBool(obj, itemPath, "enabled")
		if err != nil {
			return nil, err
		}
		out = append(out, EngineConfig{ID: id, Enabled: enabled})
	}
	return out, nil
}

func clampCap(value, max int) int {
	if max >= 0 && value > max {
		return max
	}
	return value
}

func containsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func validProfileName(profile string) bool {
	return scroll.IsCompressionProfile(profile)
}

func validationErr(path, detail string) error {
	return apperr.Validation("invalid compression config: "+path+": "+detail, detail)
}

func nestedSection(root map[string]any, keys ...string) (map[string]any, error) {
	if root == nil {
		return nil, validationErr(strings.Join(keys, "."), "missing")
	}
	cur := root
	for i, key := range keys {
		path := strings.Join(keys[:i+1], ".")
		v, ok := cur[key]
		if !ok {
			return nil, validationErr(path, "missing")
		}
		next, ok := v.(map[string]any)
		if !ok {
			return nil, validationErr(path, "must be an object")
		}
		cur = next
	}
	return cur, nil
}

func reqObject(section map[string]any, prefix, key string) (map[string]any, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return nil, validationErr(path, "missing")
	}
	obj, ok := v.(map[string]any)
	if !ok {
		return nil, validationErr(path, "must be an object")
	}
	return obj, nil
}

func reqBool(section map[string]any, prefix, key string) (bool, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return false, validationErr(path, "missing")
	}
	b, ok := v.(bool)
	if !ok {
		return false, validationErr(path, "must be a boolean")
	}
	return b, nil
}

func reqString(section map[string]any, prefix, key string) (string, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return "", validationErr(path, "missing")
	}
	s, ok := v.(string)
	if !ok {
		return "", validationErr(path, "must be a string")
	}
	return s, nil
}

func reqInt(section map[string]any, prefix, key string) (int, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return 0, validationErr(path, "missing")
	}
	n, ok := toIntValue(v)
	if !ok {
		return 0, validationErr(path, "must be an integer")
	}
	return n, nil
}

func reqFloat(section map[string]any, prefix, key string) (float64, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return 0, validationErr(path, "missing")
	}
	f, ok := toFloatValue(v)
	if !ok {
		return 0, validationErr(path, "must be a number")
	}
	return f, nil
}

func reqStringList(section map[string]any, prefix, key string) ([]string, error) {
	path := prefix + "." + key
	v, ok := section[key]
	if !ok {
		return nil, validationErr(path, "missing")
	}
	switch list := v.(type) {
	case []string:
		return append([]string(nil), list...), nil
	case []any:
		out := make([]string, 0, len(list))
		for i, item := range list {
			s, ok := item.(string)
			if !ok {
				return nil, validationErr(fmt.Sprintf("%s[%d]", path, i), "must be a string")
			}
			out = append(out, s)
		}
		return out, nil
	default:
		return nil, validationErr(path, "must be an array of strings")
	}
}

func toIntValue(v any) (int, bool) {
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

func toFloatValue(v any) (float64, bool) {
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
