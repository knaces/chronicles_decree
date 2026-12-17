// Package modelinfo owns the model metadata catalog cache (LiteLLM snapshot),
// lookup precedence, and the per-API upstream provider catalog cache. Caches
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
	"sort"
	"strings"
	"sync"
	"time"
)

// LiteLLMSource is the public LiteLLM model catalog snapshot URL.
const LiteLLMSource = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"

// DefaultTTL is the cache freshness window.
const DefaultTTL = 24 * time.Hour

const (
	cacheVersion         = 1
	upstreamCacheVersion = 1
)

// Entry is the normalized subset of one LiteLLM catalog row.
type Entry struct {
	Provider      string         `json:"provider,omitempty"`
	Model         string         `json:"model,omitempty"`
	ContextWindow int64          `json:"context_window,omitempty"`
	MaxOutput     int64          `json:"max_output,omitempty"`
	Capabilities  []string       `json:"capabilities,omitempty"`
	Raw           map[string]any `json:"raw,omitempty"`
}

// Status is the UI-facing catalog cache state.
type Status struct {
	FetchedAt  int64  `json:"fetched_at,omitempty"`
	Source     string `json:"source"`
	Error      string `json:"error,omitempty"`
	Refreshing bool   `json:"refreshing"`
}

type cacheFile struct {
	Version   int              `json:"version"`
	Source    string           `json:"source"`
	FetchedAt int64            `json:"fetched_at"`
	Models    map[string]Entry `json:"models"`
}

type upstreamEntry struct {
	FetchedAt int64    `json:"fetched_at"`
	IDs       []string `json:"ids"`
}

type upstreamCacheFile struct {
	Version int                      `json:"version"`
	Entries map[string]upstreamEntry `json:"entries"`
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

	mu         sync.RWMutex
	models     map[string]Entry
	fetchedAt  time.Time
	refreshing bool
	lastErr    string
	upstream   map[string]upstreamEntry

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
		dataDir:      dataDir,
		source:       LiteLLMSource,
		ttl:          DefaultTTL,
		cachePath:    filepath.Join(dir, "litellm.json"),
		upstreamPath: filepath.Join(dir, "upstream.json"),
		client:       client,
		clock:        clock,
		models:       map[string]Entry{},
		upstream:     map[string]upstreamEntry{},
	}
	svc.loadCache()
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
		ticker := time.NewTicker(interval)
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
		normalized[strings.ToLower(modelKey)] = Entry{
			Provider:      provider,
			Model:         model,
			ContextWindow: ctxWindow,
			MaxOutput:     maxOut,
			Capabilities:  capabilities,
			Raw:           row,
		}
	}
	return normalized, nil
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
	provider = strings.ToLower(strings.TrimSpace(provider))
	model = strings.ToLower(strings.TrimSpace(model))
	if model == "" {
		return Entry{}, false
	}
	s.mu.RLock()
	models := s.models
	s.mu.RUnlock()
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
	seen := make(map[string]bool, len(candidates))
	for _, key := range candidates {
		if seen[key] {
			continue
		}
		seen[key] = true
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
	if err := json.Unmarshal(raw, &cached); err != nil || cached.Version != cacheVersion {
		return
	}
	models := cached.Models
	if models == nil {
		models = map[string]Entry{}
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
		Version:   cacheVersion,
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

// UpstreamCatalog returns the cached upstream provider ids for one API,
// refreshing synchronously on miss/stale. A failed fetch keeps the prior
// cached list (possibly empty) and returns the fetch error.
func (s *Service) UpstreamCatalog(ctx context.Context, apiID string, fetch func(ctx context.Context) ([]string, error)) ([]string, error) {
	apiID = strings.TrimSpace(apiID)
	if apiID == "" {
		return nil, errors.New("modelinfo: api id is required")
	}
	s.mu.RLock()
	cached, ok := s.upstream[apiID]
	ttl := s.ttl
	now := s.clock()
	fresh := ok && cached.FetchedAt > 0 && ttl > 0 && now.Sub(time.Unix(cached.FetchedAt, 0)) < ttl
	prior := append([]string(nil), cached.IDs...)
	s.mu.RUnlock()
	if fresh {
		if prior == nil {
			prior = []string{}
		}
		return prior, nil
	}
	if fetch == nil {
		if ok {
			return prior, nil
		}
		return []string{}, errors.New("modelinfo: upstream fetcher is required")
	}
	ids, err := fetch(ctx)
	if err != nil {
		if prior == nil {
			prior = []string{}
		}
		return prior, err
	}
	ids = normalizeIDs(ids)
	if ids == nil {
		ids = []string{}
	}
	fetchedAt := s.clock().UTC().Unix()
	s.mu.Lock()
	if s.upstream == nil {
		s.upstream = map[string]upstreamEntry{}
	}
	s.upstream[apiID] = upstreamEntry{FetchedAt: fetchedAt, IDs: ids}
	s.mu.Unlock()
	if writeErr := s.writeUpstreamCache(); writeErr != nil {
		s.setError(writeErr)
	}
	return append([]string(nil), ids...), nil
}

func normalizeIDs(in []string) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		key := strings.ToLower(id)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i]) < strings.ToLower(out[j]) })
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
	s.mu.RLock()
	entries := make(map[string]upstreamEntry, len(s.upstream))
	for key, entry := range s.upstream {
		entries[key] = entry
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
