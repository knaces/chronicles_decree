// Server-side compressor configuration and provider selection.
package compressor

import (
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"chronicles-decree/server/src/defaults"
)

// DefaultModel is the middle-tier LLMLingua-2 model used by the server
// sidecar when nothing else is chosen. Browser workers use ONNX repos
// (atjsh/llmlingua-2-js-*) instead; the two runtimes are not interchangeable.
const DefaultModel = "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank"

var companionEndpoint atomic.Value

func init() {
	companionEndpoint.Store("http://127.0.0.1:8099/compress")
}

// SetCompanionEndpoint points the default server config at the companion
// host/port from the shipped defaults. Loopback wildcard binds are probed through
// 127.0.0.1.
func SetCompanionEndpoint(host string, port int) {
	host = strings.TrimSpace(host)
	if host == "" || host == "0.0.0.0" || host == "::" || host == "[::]" {
		host = "127.0.0.1"
	}
	if port <= 0 {
		port = 8099
	}
	companionEndpoint.Store("http://" + host + ":" + strconv.Itoa(port) + "/compress")
}

func defaultEndpoint() string {
	if v, ok := companionEndpoint.Load().(string); ok && v != "" {
		return v
	}
	return "http://127.0.0.1:8099/compress"
}

// Model options exposed by the server-side settings UI. Browser workers use
// separate transformers.js ONNX checkpoints (see webui state/compressor.ts).
const (
	ModelMBertBase = DefaultModel
	ModelXLMRLarge = "microsoft/llmlingua-2-xlm-roberta-large-meetingbank"
)

// Compression profile names. The profile is the stored owner; rate is only
// the Custom value. Off is the master disable.
const (
	ProfileOff      = "off"
	ProfileLight    = "light"
	ProfileBalanced = "balanced"
	ProfileStrong   = "strong"
	ProfileCustom   = "custom"
)

// Config is the resolved server-side compression settings. Values come
// from user.config.compressor (top-level profile/rate/keep/min plus the nested
// `server` object), with defaults suitable for new profiles.
type Config struct {
	Enabled    bool
	Profile    string // off | light | balanced | strong | custom
	Provider   string // auto | heuristic | llmlingua2
	Model      string
	Quantize   string // auto | int8 | fp16 (sidecar PyTorch precision)
	Rate       float64
	KeepTurns  int
	MinChars   int
	Endpoint   string
	Timeout    time.Duration
	MaxPerScan int
	// ForceTokens and DropConsecutive ride along with each sidecar request
	// (LLMLingua-2 compress_prompt arguments).
	ForceTokens     []string
	DropConsecutive bool
}

// ConfigFromDefaults maps the shipped defaults/ (defines + configs) compression
// block onto the worker config. Profiles override this base through
// ConfigFromProfile.
func ConfigFromDefaults(d defaults.Compression) Config {
	endpoint := strings.TrimSpace(d.Server.Endpoint)
	if endpoint == "" {
		endpoint = defaultEndpoint()
	}
	cfg := Config{
		Enabled:         d.Server.Enabled,
		Profile:         normalizeProfile(d.Profile),
		Provider:        strings.TrimSpace(d.Server.Provider),
		Model:           strings.TrimSpace(d.Server.Model),
		Quantize:        strings.ToLower(strings.TrimSpace(d.Server.Quantize)),
		Rate:            d.Rate,
		KeepTurns:       d.KeepTurns,
		MinChars:        d.MinChars,
		Endpoint:        endpoint,
		Timeout:         time.Duration(d.Server.TimeoutSecs) * time.Second,
		MaxPerScan:      d.Server.MaxPerScan,
		ForceTokens:     append([]string(nil), d.Server.ForceTokens...),
		DropConsecutive: d.Server.DropConsecutive,
	}
	if cfg.Provider == "" {
		cfg.Provider = "auto"
	}
	if cfg.Model == "" {
		cfg.Model = DefaultModel
	}
	if !validServerQuantize(cfg.Quantize) {
		cfg.Quantize = "auto"
	}
	cfg.Rate = KeepForProfile(cfg.Profile, cfg.Rate)
	if cfg.Profile == ProfileOff {
		cfg.Enabled = false
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 60 * time.Second
	}
	if cfg.MaxPerScan <= 0 {
		cfg.MaxPerScan = 4
	}
	return cfg
}

// ConfigFromProfile resolves the server config from the profile's
// user.config.compressor object over a base (the shipped defaults).
func ConfigFromProfile(config map[string]any, base Config) Config {
	cfg := base
	if config == nil {
		return cfg
	}
	raw, ok := config["compressor"].(map[string]any)
	if !ok {
		return cfg
	}
	if rate, ok := numberValue(raw["rate"]); ok && rate > 0 && rate <= 1 {
		cfg.Rate = rate
	}
	if keep, ok := intValue(raw["keepTurns"]); ok && keep >= 0 {
		cfg.KeepTurns = keep
	}
	if minChars, ok := intValue(raw["minChars"]); ok && minChars >= 0 {
		cfg.MinChars = minChars
	}
	// The top-level `model` is the browser worker's ONNX checkpoint. The server
	// sidecar is a Python runtime with different valid model ids, so it only
	// reads `server.model` (falling back to DefaultModel).
	// Indexing a nil map is safe: a missing/ill-typed block just keeps the base.
	server, _ := raw["server"].(map[string]any)
	if enabled, ok := boolValue(server["enabled"]); ok {
		cfg.Enabled = enabled
	}
	if provider, ok := stringValue(server["provider"]); ok && provider != "" {
		cfg.Provider = provider
	}
	if endpoint, ok := stringValue(server["endpoint"]); ok {
		cfg.Endpoint = strings.TrimSpace(endpoint)
	}
	if model, ok := stringValue(server["model"]); ok && model != "" {
		cfg.Model = model
	}
	if quantize, ok := stringValue(server["quantize"]); ok && validServerQuantize(quantize) {
		cfg.Quantize = quantize
	}
	if secs, ok := intValue(server["timeoutSecs"]); ok && secs > 0 {
		cfg.Timeout = time.Duration(secs) * time.Second
	}
	if max, ok := intValue(server["maxPerScan"]); ok && max > 0 {
		cfg.MaxPerScan = max
	}
	if tokens, ok := stringListValue(server["forceTokens"]); ok {
		cfg.ForceTokens = tokens
	}
	if drop, ok := boolValue(server["dropConsecutive"]); ok {
		cfg.DropConsecutive = drop
	}
	cfg.Profile = ProfileFromConfig(config)
	cfg.Rate = KeepForProfile(cfg.Profile, cfg.Rate)
	if cfg.Profile == ProfileOff {
		cfg.Enabled = false
	}
	return cfg
}

// ProfileFromConfig resolves the compression profile from the profile's
// user.config.compressor object. Missing profiles use Balanced; a legacy stored
// rate with no profile becomes Custom so an existing rate is not silently
// changed.
func ProfileFromConfig(config map[string]any) string {
	raw, ok := config["compressor"].(map[string]any)
	if !ok {
		return ProfileBalanced
	}
	if profile, ok := stringValue(raw["profile"]); ok && strings.TrimSpace(profile) != "" {
		return normalizeProfile(profile)
	}
	if _, ok := numberValue(raw["rate"]); ok {
		return ProfileCustom
	}
	return ProfileBalanced
}

// KeepForProfile maps a profile to the fraction of tokens kept. Off reports 0;
// Custom uses the stored rate; empty/unknown profiles use Balanced.
func KeepForProfile(profile string, rate float64) float64 {
	switch normalizeProfile(profile) {
	case ProfileOff:
		return 0
	case ProfileLight:
		return 0.8
	case ProfileStrong:
		return 0.5
	case ProfileCustom:
		if rate > 0 && rate <= 1 {
			return rate
		}
		return 0.65
	default:
		return 0.65
	}
}

// ProfileFromLegacyLevel maps the removed scroll.budget.compression values to
// the new profile names. Unknown values report false.
func ProfileFromLegacyLevel(level string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "high":
		return ProfileStrong, true
	case "middle":
		return ProfileBalanced, true
	case "low":
		return ProfileLight, true
	case "off":
		return ProfileOff, true
	default:
		return "", false
	}
}

// normalizeProfile accepts the current names plus the legacy High/Middle/Low
// aliases so an un-migrated value still resolves.
func normalizeProfile(profile string) string {
	switch strings.ToLower(strings.TrimSpace(profile)) {
	case ProfileOff:
		return ProfileOff
	case ProfileLight, "low":
		return ProfileLight
	case ProfileStrong, "high":
		return ProfileStrong
	case ProfileCustom:
		return ProfileCustom
	default:
		return ProfileBalanced
	}
}

// SelectProvider resolves the provider: explicit heuristic, explicit
// LLMLingua (with heuristic fallback when no endpoint is set), or auto
// (LLMLingua when an endpoint is configured).
func SelectProvider(cfg Config) Provider {
	switch strings.ToLower(strings.TrimSpace(cfg.Provider)) {
	case "heuristic":
		return Heuristic{}
	case "llmlingua2", "llmlingua":
		if cfg.Endpoint != "" {
			return NewLLMLingua(cfg.Endpoint, llmOptions(cfg))
		}
		return Heuristic{}
	default:
		if cfg.Endpoint != "" {
			return NewLLMLingua(cfg.Endpoint, llmOptions(cfg))
		}
		return Heuristic{}
	}
}

func llmOptions(cfg Config) LLMLinguaOptions {
	return LLMLinguaOptions{
		Model:           cfg.Model,
		Quantize:        cfg.Quantize,
		ForceTokens:     append([]string(nil), cfg.ForceTokens...),
		DropConsecutive: cfg.DropConsecutive,
		Timeout:         cfg.Timeout,
	}
}

func validServerQuantize(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "auto", "int8", "fp16":
		return true
	default:
		return false
	}
}

func numberValue(raw any) (float64, bool) {
	switch v := raw.(type) {
	case float64:
		return v, true
	case float32:
		return float64(v), true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	default:
		return 0, false
	}
}

func intValue(raw any) (int, bool) {
	v, ok := numberValue(raw)
	if !ok {
		return 0, false
	}
	return int(v), true
}

func boolValue(raw any) (bool, bool) {
	v, ok := raw.(bool)
	return v, ok
}

func stringValue(raw any) (string, bool) {
	v, ok := raw.(string)
	return v, ok
}

func stringListValue(raw any) ([]string, bool) {
	list, ok := raw.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		s, ok := item.(string)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}
