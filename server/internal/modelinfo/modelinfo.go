// Package modelinfo owns the model metadata catalog caches (LiteLLM, then the
// models.dev fallback), lookup precedence, and the per-API upstream provider catalog cache. Caches
// live under <dataDir>/cache/modelinfo with a 24h TTL; failed refreshes keep
// the prior cache and record Status.Error.
package modelinfo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// LiteLLMSource is the public LiteLLM model catalog snapshot URL.
const LiteLLMSource = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"

// DefaultTTL is the cache freshness window.
const DefaultTTL = 24 * time.Hour

// CacheVersion bumps whenever the persisted Entry shape changes so stale
// caches are dropped instead of decoded with the old shape.
const (
	CacheVersion         = 2
	upstreamCacheVersion = 4
)

// Entry is the normalized subset of one LiteLLM catalog row. Typed cache
// pricing fields are lifted from Raw using the LiteLLM key names; they are
// presence-aware pointers: nil means absent/zero/malformed -> unknown, never
// a fabricated price. Raw always stays intact.
type Entry struct {
	Provider      string   `json:"provider,omitempty"`
	Model         string   `json:"model,omitempty"`
	ContextWindow int64    `json:"context_window,omitempty"`
	MaxOutput     int64    `json:"max_output,omitempty"`
	Capabilities  []string `json:"capabilities,omitempty"`

	InputCostPerToken           *float64       `json:"input_cost_per_token,omitempty"`
	OutputCostPerToken          *float64       `json:"output_cost_per_token,omitempty"`
	CacheReadInputTokenCost     *float64       `json:"cache_read_input_token_cost,omitempty"`
	CacheCreationInputTokenCost *float64       `json:"cache_creation_input_token_cost,omitempty"`
	SupportsPromptCaching       *bool          `json:"supports_prompt_caching,omitempty"`
	Raw                         map[string]any `json:"raw,omitempty"`

	// Source names the catalog(s) that answered a lookup.
	Source string `json:"source,omitempty"`
}

// Status is the UI-facing catalog cache state.
type Status struct {
	FetchedAt  int64  `json:"fetched_at,omitempty"`
	Source     string `json:"source"`
	Error      string `json:"error,omitempty"`
	Refreshing bool   `json:"refreshing"`
	// models.dev fallback cache; zero until a user refreshes it.
	FallbackFetchedAt int64  `json:"fallback_fetched_at,omitempty"`
	FallbackError     string `json:"fallback_error,omitempty"`
}

type cacheFile struct {
	Version   int              `json:"version"`
	Source    string           `json:"source"`
	FetchedAt int64            `json:"fetched_at"`
	Models    map[string]Entry `json:"models"`
}

// UpstreamProvider is one cached upstream routing catalog entry. Metadata
// fields from the provider catalog (display name, description, availability)
// are preserved alongside the id; 0 means the provider did not tell.
type UpstreamProvider struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	Available   *bool  `json:"available,omitempty"`

	ContextWindow        int64   `json:"context_window,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	// PromptCache tells whether this provider keeps prompts; nil = not told.
	PromptCache               *bool   `json:"prompt_cache,omitempty"`
	CachedInputCostPerMillion float64 `json:"cached_input_cost_per_million,omitempty"`
}

type upstreamEntry struct {
	FetchedAt int64              `json:"fetched_at"`
	Providers []UpstreamProvider `json:"providers"`
}

type upstreamCacheFile struct {
	Version int                      `json:"version"`
	Entries map[string]upstreamEntry `json:"entries"`
}

type upstreamCall struct {
	done      chan struct{}
	providers []UpstreamProvider
	err       error
}

// Service owns the model catalog cache and upstream provider catalog cache.
type Service struct {
	dataDir      string
	source       string
	ttl          time.Duration
	cachePath    string
	upstreamPath string
	client       *http.Client
	clock        func() time.Time

	mu            sync.RWMutex
	models        map[string]Entry
	devSource     string
	devPath       string
	devModels     map[string]Entry
	devFetchedAt  time.Time
	devErr        string
	devRefresh    sync.Mutex
	fetchedAt     time.Time
	refreshing    bool
	lastErr       string
	upstream      map[string]upstreamEntry
	upstreamCalls map[string]*upstreamCall
	upstreamWrite sync.Mutex

	listedMu sync.Mutex
	listed   map[string]listedAPI
	// listedAsked is when a list was last asked again for a price.
	listedAsked map[string]time.Time

	cancel context.CancelFunc
	done   chan struct{}
}

// New loads on-disk caches and prepares the service without touching the
// network.
func New(dataDir string, client *http.Client, clock func() time.Time) *Service {
	if clock == nil {
		clock = time.Now
	}
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	dir := filepath.Join(dataDir, "cache", "modelinfo")
	svc := &Service{
		dataDir:       dataDir,
		source:        LiteLLMSource,
		ttl:           DefaultTTL,
		cachePath:     filepath.Join(dir, "litellm.json"),
		upstreamPath:  filepath.Join(dir, "upstream.json"),
		client:        client,
		clock:         clock,
		models:        map[string]Entry{},
		upstream:      map[string]upstreamEntry{},
		upstreamCalls: map[string]*upstreamCall{},
		devSource:     ModelsDevSource,
		devPath:       filepath.Join(dir, "modelsdev.json"),
		devModels:     map[string]Entry{},
	}
	svc.loadCache()
	svc.loadFallbackCache()
	svc.loadUpstreamCache()
	return svc
}

// Start launches the background refresh loop. It never blocks; calling it more
// than once is a no-op.
func (s *Service) Start() {
	s.mu.Lock()
	if s.cancel != nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.done = make(chan struct{})
	stale := s.staleLocked(s.clock())
	interval := s.ttl
	if interval <= 0 {
		interval = DefaultTTL
	}
	s.mu.Unlock()

	go func() {
		defer close(s.done)
		if stale {
			_ = s.Refresh(ctx)
		}
		// Refresh itself waits for the TTL; looking more often keeps a tick just
		// before its end, or a failed download, from costing a whole interval.
		ticker := time.NewTicker(min(interval, time.Hour))
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = s.Refresh(ctx)
			}
		}
	}()
}

// Close stops the background refresh loop.
func (s *Service) Close() {
	s.mu.Lock()
	cancel := s.cancel
	done := s.done
	s.cancel = nil
	s.done = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if done != nil {
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}
}

func (s *Service) staleLocked(now time.Time) bool {
	if s.fetchedAt.IsZero() {
		return true
	}
	if s.ttl <= 0 {
		return true
	}
	return now.Sub(s.fetchedAt) >= s.ttl
}

// Refresh downloads and replaces the catalog when the 24h TTL has elapsed.
// Failures keep the prior cache and record Status.Error; success writes the
// cache atomically.
func (s *Service) Refresh(ctx context.Context) error {
	s.mu.Lock()
	if s.refreshing {
		s.mu.Unlock()
		return nil
	}
	if !s.staleLocked(s.clock()) {
		s.mu.Unlock()
		return nil
	}
	s.refreshing = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.refreshing = false
		s.mu.Unlock()
	}()

	s.mu.RLock()
	source := s.source
	s.mu.RUnlock()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		s.setError(err)
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "chronicles-decree-model-catalog")
	res, err := s.client.Do(req)
	if err != nil {
		s.setError(err)
		return err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		err := fmt.Errorf("modelinfo: model catalog source status %d", res.StatusCode)
		s.setError(err)
		return err
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		s.setError(err)
		return err
	}
	normalized, err := parseCatalog(raw)
	if err != nil {
		s.setError(err)
		return err
	}
	now := s.clock().UTC()
	s.mu.Lock()
	s.models = normalized
	s.fetchedAt = now
	s.lastErr = ""
	s.mu.Unlock()
	if err := s.writeCache(normalized, source, now); err != nil {
		s.setError(err)
		return err
	}
	return nil
}

func parseCatalog(raw []byte) (map[string]Entry, error) {
	var catalog map[string]json.RawMessage
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return nil, fmt.Errorf("modelinfo: decode catalog: %w", err)
	}
	normalized := make(map[string]Entry, len(catalog))
	for key, rawRow := range catalog {
		var row map[string]any
		if err := json.Unmarshal(rawRow, &row); err != nil {
			continue
		}
		provider := strings.ToLower(stringField(row, "litellm_provider"))
		modelKey := strings.TrimSpace(key)
		model := modelKey
		if provider != "" && strings.HasPrefix(strings.ToLower(modelKey), provider+"/") {
			model = modelKey[len(provider)+1:]
		}
		mode := strings.ToLower(strings.TrimSpace(stringField(row, "mode")))
		vision := boolField(row, "supports_vision")
		reasoning := boolField(row, "supports_reasoning")
		tools := boolField(row, "supports_function_calling")
		ctxWindow := int64Field(row, "max_input_tokens")
		maxOut := int64Field(row, "max_output_tokens")
		costIn := floatField(row, "input_cost_per_token")
		costOut := floatField(row, "output_cost_per_token")
		capabilities := make([]string, 0, 4)
		if mode != "" {
			capabilities = append(capabilities, mode)
		}
		if vision {
			capabilities = append(capabilities, "vision")
		}
		if reasoning {
			capabilities = append(capabilities, "reasoning")
		}
		if tools {
			capabilities = append(capabilities, "tools")
		}
		if ctxWindow == 0 && maxOut == 0 && costIn == 0 && costOut == 0 && len(capabilities) == 0 {
			continue
		}
		entry := Entry{
			Provider:      provider,
			Model:         model,
			ContextWindow: ctxWindow,
			MaxOutput:     maxOut,
			Capabilities:  capabilities,
			Raw:           row,
		}
		derivePricing(&entry)
		normalized[strings.ToLower(modelKey)] = entry
	}
	return normalized, nil
}

// derivePricing fills the typed cache pricing fields from the raw LiteLLM
// row. String-encoded numbers are tolerated; absent/zero/malformed values
// stay unknown (nil). Raw itself is never modified.
func derivePricing(entry *Entry) {
	if entry == nil || entry.Raw == nil {
		return
	}
	row := entry.Raw
	entry.InputCostPerToken = positiveFloatPtr(row, "input_cost_per_token")
	entry.OutputCostPerToken = positiveFloatPtr(row, "output_cost_per_token")
	entry.CacheReadInputTokenCost = positiveFloatPtr(row, "cache_read_input_token_cost")
	entry.CacheCreationInputTokenCost = positiveFloatPtr(row, "cache_creation_input_token_cost")
	entry.SupportsPromptCaching = boolPtrField(row, "supports_prompt_caching")
}

// priceTierSuffix ends the catalog keys that hold the prices of a call whose
// prompt is longer than N thousand tokens.
var priceTierSuffix = regexp.MustCompile(`^input_cost_per_token(_above_(\d+)k_tokens)$`)

// Cost prices one call in USD, or reports false when the catalog has no price.
// in counts the whole prompt, cache reads and writes included; longTTL says the
// cache was written for an hour.
func (e Entry) Cost(in, out, read, write int, longTTL bool) (float64, bool) {
	if e.InputCostPerToken == nil || e.OutputCostPerToken == nil {
		return 0, false
	}
	tier, above := "", 0
	for key := range e.Raw {
		if m := priceTierSuffix.FindStringSubmatch(key); m != nil {
			if limit, err := strconv.Atoi(m[2]); err == nil && limit > above && in > limit*1000 {
				tier, above = m[1], limit
			}
		}
	}
	price := func(key string, base *float64, fallback float64) float64 {
		if tier != "" {
			if p := positiveFloatPtr(e.Raw, key+tier); p != nil {
				return *p
			}
		}
		if base != nil {
			return *base
		}
		return fallback
	}
	input := price("input_cost_per_token", e.InputCostPerToken, 0)
	writePrice := price("cache_creation_input_token_cost", e.CacheCreationInputTokenCost, input)
	if longTTL {
		const key = "cache_creation_input_token_cost_above_1hr"
		writePrice = price(key, positiveFloatPtr(e.Raw, key), writePrice)
	}
	return float64(max(0, in-read-write))*input +
		float64(read)*price("cache_read_input_token_cost", e.CacheReadInputTokenCost, input) +
		float64(write)*writePrice +
		float64(out)*price("output_cost_per_token", e.OutputCostPerToken, 0), true
}

// SpeechCost prices one speech call by characters or, where the model is billed
// that way, by its input tokens and the seconds of sound it made.
func (e Entry) SpeechCost(chars, tokens int, seconds float64) (float64, bool) {
	if p := positiveFloatPtr(e.Raw, "input_cost_per_character"); p != nil {
		return float64(chars) * *p, true
	}
	perSecond := positiveFloatPtr(e.Raw, "output_cost_per_second")
	if perSecond == nil || seconds <= 0 {
		return 0, false
	}
	cost := seconds * *perSecond
	if e.InputCostPerToken != nil {
		cost += float64(tokens) * *e.InputCostPerToken
	}
	return cost, true
}

// ImageCost prices one image call by the tokens the provider reported (0 = none)
// when the model has a price for picture tokens, else by the picture.
func (e Entry) ImageCost(images, in, out, read int) (float64, bool) {
	if p := positiveFloatPtr(e.Raw, "output_cost_per_image_token"); p != nil && out > 0 && e.InputCostPerToken != nil {
		e.OutputCostPerToken = p
		return e.Cost(in, out, read, 0, false)
	}
	for _, key := range []string{"output_cost_per_image", "input_cost_per_image"} {
		if p := positiveFloatPtr(e.Raw, key); p != nil {
			return float64(images) * *p, true
		}
	}
	if out > 0 {
		return e.Cost(in, out, read, 0, false)
	}
	return 0, false
}

// positiveFloatPtr returns the parsed value only when it is present and
// strictly positive; absent, zero, and malformed values are unknown.
func positiveFloatPtr(row map[string]any, key string) *float64 {
	if _, ok := row[key]; !ok || row[key] == nil {
		return nil
	}
	f := floatField(row, key)
	if f <= 0 {
		return nil
	}
	return &f
}

// boolPtrField returns the parsed bool only when the key holds a JSON bool;
// absent or non-bool values are unknown.
func boolPtrField(row map[string]any, key string) *bool {
	value, ok := row[key]
	if !ok || value == nil {
		return nil
	}
	if b, ok := value.(bool); ok {
		return &b
	}
	return nil
}

func stringField(row map[string]any, key string) string {
	value, ok := row[key]
	if !ok || value == nil {
		return ""
	}
	if s, ok := value.(string); ok {
		return s
	}
	return ""
}

func boolField(row map[string]any, key string) bool {
	value, ok := row[key]
	if !ok || value == nil {
		return false
	}
	if b, ok := value.(bool); ok {
		return b
	}
	return false
}

func floatField(row map[string]any, key string) float64 {
	value, ok := row[key]
	if !ok || value == nil {
		return 0
	}
	switch n := value.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	case string:
		var f float64
		if _, err := fmt.Sscan(strings.TrimSpace(n), &f); err == nil {
			return f
		}
	}
	return 0
}

func int64Field(row map[string]any, key string) int64 {
	value, ok := row[key]
	if !ok || value == nil {
		return 0
	}
	switch n := value.(type) {
	case float64:
		return int64(n)
	case int:
		return int64(n)
	case int64:
		return n
	case json.Number:
		if i, err := n.Int64(); err == nil {
			return i
		}
	case string:
		var i int64
		if _, err := fmt.Sscan(strings.TrimSpace(n), &i); err == nil {
			return i
		}
	}
	return 0
}

// Lookup returns metadata for one provider/model pair. Precedence: exact
// provider/model key, exact model key, then base model (suffix stripped)
// before prefixed variants.
func (s *Service) Lookup(provider, model string) (Entry, bool) {
	return s.lookupByCandidates(lookupCandidates(provider, model))
}

// LookupHint resolves one model using a caller-supplied provider hint slug
// (for example a reference profile's catalog_providers entry) in place of the
// connection protocol, so provider-namespaced catalog rows match when the
// protocol is generic. Candidate precedence mirrors Lookup: hint/model, model,
// base model, hint/base.
func (s *Service) LookupHint(hint, model string) (Entry, bool) {
	return s.lookupByCandidates(lookupCandidates(hint, model))
}

// lookupCandidates builds the ordered lookup keys for one provider slug and
// model (exact provider/model, model, base before suffix, provider/base).
func lookupCandidates(provider, model string) []string {
	provider = strings.ToLower(strings.TrimSpace(provider))
	model = strings.ToLower(strings.TrimSpace(model))
	if model == "" {
		return nil
	}
	candidates := make([]string, 0, 4)
	if provider != "" {
		candidates = append(candidates, provider+"/"+model)
	}
	candidates = append(candidates, model)
	base := model
	if cut := strings.IndexByte(base, ':'); cut > 0 {
		base = base[:cut]
	}
	if base != model {
		candidates = append(candidates, base)
		if provider != "" {
			candidates = append(candidates, provider+"/"+base)
		}
	}
	return candidates
}

// lookupByCandidates walks the fallback chain: the LiteLLM catalog first, then
// models.dev, which also fills limits LiteLLM leaves unknown. No match in
// either means "unknown"; numbers are never invented.
func (s *Service) lookupByCandidates(candidates []string) (Entry, bool) {
	s.mu.RLock()
	models, dev := s.models, s.devModels
	s.mu.RUnlock()
	entry, ok := matchCandidates(models, candidates)
	fallback, devOK := matchCandidates(dev, candidates)
	switch {
	case ok:
		entry.Source = SourceLiteLLM
		filled := false
		if devOK && entry.ContextWindow <= 0 && fallback.ContextWindow > 0 {
			entry.ContextWindow, filled = fallback.ContextWindow, true
		}
		if devOK && entry.MaxOutput <= 0 && fallback.MaxOutput > 0 {
			entry.MaxOutput, filled = fallback.MaxOutput, true
		}
		if filled {
			entry.Source += "+" + SourceModelsDev
		}
		return entry, true
	case devOK:
		fallback.Source = SourceModelsDev
		return fallback, true
	}
	return Entry{}, false
}

func matchCandidates(models map[string]Entry, candidates []string) (Entry, bool) {
	for _, key := range candidates {
		if entry, ok := models[key]; ok {
			return entry, true
		}
	}
	return Entry{}, false
}

// Status reports the catalog cache state.
func (s *Service) Status() Status {
	s.mu.RLock()
	defer s.mu.RUnlock()
	status := Status{
		Source:     s.source,
		Error:      s.lastErr,
		Refreshing: s.refreshing,
	}
	if !s.fetchedAt.IsZero() {
		status.FetchedAt = s.fetchedAt.Unix()
	}
	status.FallbackError = s.devErr
	if !s.devFetchedAt.IsZero() {
		status.FallbackFetchedAt = s.devFetchedAt.Unix()
	}
	return status
}

func (s *Service) setError(err error) {
	if err == nil {
		return
	}
	s.mu.Lock()
	s.lastErr = err.Error()
	s.mu.Unlock()
}

func (s *Service) loadCache() {
	raw, err := os.ReadFile(s.cachePath)
	if err != nil {
		return
	}
	var cached cacheFile
	if err := json.Unmarshal(raw, &cached); err != nil || cached.Version != CacheVersion {
		return
	}
	models := cached.Models
	if models == nil {
		models = map[string]Entry{}
	}
	// Derive typed pricing from the stored raw rows on load so cache files
	// written before/without typed fields still carry them.
	for key, entry := range models {
		if entry.Raw != nil {
			derivePricing(&entry)
			models[key] = entry
		}
	}
	s.models = models
	if cached.FetchedAt > 0 {
		s.fetchedAt = time.Unix(cached.FetchedAt, 0).UTC()
	}
}

func (s *Service) writeCache(models map[string]Entry, source string, fetchedAt time.Time) error {
	if err := os.MkdirAll(filepath.Dir(s.cachePath), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cacheFile{
		Version:   CacheVersion,
		Source:    source,
		FetchedAt: fetchedAt.Unix(),
		Models:    models,
	}, "", " ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(s.cachePath+".tmp", raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(s.cachePath+".tmp", s.cachePath); err != nil {
		_ = os.Remove(s.cachePath + ".tmp")
		return err
	}
	return nil
}

// UpstreamCatalog returns the cached upstream provider catalog for one cache
// key (derived by the caller from API identity: id, protocol, base/fixed
// endpoint, secret account, and model), refreshing synchronously on
// miss/stale. Concurrent misses for the same key share one fetch (single
// flight); a failed fetch keeps the prior cached list and returns the fetch
// error.
func (s *Service) UpstreamCatalog(ctx context.Context, key string, fetch func(ctx context.Context) ([]UpstreamProvider, error)) ([]UpstreamProvider, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, errors.New("modelinfo: upstream catalog key is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.RLock()
	cached, ok := s.upstream[key]
	ttl := s.ttl
	now := s.clock()
	fresh := ok && cached.FetchedAt > 0 && ttl > 0 && now.Sub(time.Unix(cached.FetchedAt, 0)) < ttl
	prior := cloneUpstreamProviders(cached.Providers)
	call := s.upstreamCalls[key]
	s.mu.RUnlock()
	if fresh {
		return prior, nil
	}
	if call != nil {
		select {
		case <-call.done:
			if call.err != nil {
				return prior, call.err
			}
			return cloneUpstreamProviders(call.providers), nil
		case <-ctx.Done():
			return prior, ctx.Err()
		}
	}
	if fetch == nil {
		if ok {
			return prior, nil
		}
		return []UpstreamProvider{}, errors.New("modelinfo: upstream fetcher is required")
	}
	call = &upstreamCall{done: make(chan struct{})}
	s.mu.Lock()
	// Re-check under the write lock so only one fetch runs per key.
	if current, exists := s.upstreamCalls[key]; exists {
		call = current
		s.mu.Unlock()
		select {
		case <-call.done:
			if call.err != nil {
				return prior, call.err
			}
			return cloneUpstreamProviders(call.providers), nil
		case <-ctx.Done():
			return prior, ctx.Err()
		}
	}
	if s.upstreamCalls == nil {
		s.upstreamCalls = map[string]*upstreamCall{}
	}
	s.upstreamCalls[key] = call
	s.mu.Unlock()

	providers, err := fetch(ctx)
	if err == nil {
		providers = normalizeUpstreamProviders(providers)
		fetchedAt := s.clock().UTC().Unix()
		s.mu.Lock()
		if s.upstream == nil {
			s.upstream = map[string]upstreamEntry{}
		}
		s.upstream[key] = upstreamEntry{FetchedAt: fetchedAt, Providers: providers}
		s.mu.Unlock()
		if writeErr := s.writeUpstreamCache(); writeErr != nil {
			s.setError(writeErr)
		}
	}
	s.mu.Lock()
	call.providers = cloneUpstreamProviders(providers)
	call.err = err
	delete(s.upstreamCalls, key)
	close(call.done)
	s.mu.Unlock()
	if err != nil {
		return prior, err
	}
	return cloneUpstreamProviders(providers), nil
}

func cloneUpstreamProviders(in []UpstreamProvider) []UpstreamProvider {
	if in == nil {
		return []UpstreamProvider{}
	}
	out := make([]UpstreamProvider, len(in))
	copy(out, in)
	for i := range out {
		if out[i].Available != nil {
			v := *out[i].Available
			out[i].Available = &v
		}
	}
	return out
}

func normalizeUpstreamProviders(in []UpstreamProvider) []UpstreamProvider {
	out := make([]UpstreamProvider, 0, len(in))
	index := make(map[string]int, len(in))
	for _, raw := range in {
		id := strings.TrimSpace(raw.ID)
		if id == "" {
			continue
		}
		entry := UpstreamProvider{
			ID:          id,
			Name:        strings.TrimSpace(raw.Name),
			Description: strings.TrimSpace(raw.Description),

			ContextWindow:        raw.ContextWindow,
			InputCostPerMillion:  raw.InputCostPerMillion,
			OutputCostPerMillion: raw.OutputCostPerMillion,
		}
		if raw.Available != nil {
			v := *raw.Available
			entry.Available = &v
		}
		key := strings.ToLower(id)
		if pos, exists := index[key]; exists {
			if out[pos].Name == "" && entry.Name != "" {
				out[pos].Name = entry.Name
			}
			if out[pos].Description == "" && entry.Description != "" {
				out[pos].Description = entry.Description
			}
			if out[pos].Available == nil && entry.Available != nil {
				out[pos].Available = entry.Available
			}
			continue
		}
		index[key] = len(out)
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].ID) < strings.ToLower(out[j].ID) })
	return out
}

func (s *Service) loadUpstreamCache() {
	raw, err := os.ReadFile(s.upstreamPath)
	if err != nil {
		return
	}
	var cached upstreamCacheFile
	if err := json.Unmarshal(raw, &cached); err != nil || cached.Version != upstreamCacheVersion {
		return
	}
	if cached.Entries != nil {
		s.upstream = cached.Entries
	}
}

func (s *Service) writeUpstreamCache() error {
	s.upstreamWrite.Lock()
	defer s.upstreamWrite.Unlock()
	s.mu.RLock()
	entries := make(map[string]upstreamEntry, len(s.upstream))
	for key, entry := range s.upstream {
		entries[key] = upstreamEntry{
			FetchedAt: entry.FetchedAt,
			Providers: cloneUpstreamProviders(entry.Providers),
		}
	}
	s.mu.RUnlock()
	raw, err := json.MarshalIndent(upstreamCacheFile{
		Version: upstreamCacheVersion,
		Entries: entries,
	}, "", " ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.upstreamPath), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(s.upstreamPath+".tmp", raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(s.upstreamPath+".tmp", s.upstreamPath); err != nil {
		_ = os.Remove(s.upstreamPath + ".tmp")
		return err
	}
	return nil
}
