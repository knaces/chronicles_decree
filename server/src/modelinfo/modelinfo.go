// Package modelinfo caches LiteLLM's model price/context catalog and
// enriches provider model lists. The cache is an offline fallback; a
// background refresh keeps it current without blocking startup.
package modelinfo

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultURL is the public LiteLLM catalog.
	DefaultURL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
	// cacheVersion guards the normalized cache shape.
	cacheVersion = 1
	// DefaultTTL is deliberately long: a stale catalog only loses extra
	// model details, while the provider's own /models list still works.
	DefaultTTL = 24 * time.Hour
)

// Entry is the normalized subset of one LiteLLM catalog row.
type Entry struct {
	ContextWindow      int     `json:"context_window,omitempty"`
	MaxOutputTokens    int     `json:"max_output_tokens,omitempty"`
	InputCostPerToken  float64 `json:"input_cost_per_token,omitempty"`
	OutputCostPerToken float64 `json:"output_cost_per_token,omitempty"`
	Mode               string  `json:"mode,omitempty"`
	SupportsVision     bool    `json:"supports_vision,omitempty"`
	SupportsReasoning  bool    `json:"supports_reasoning,omitempty"`
}

// Status is the UI-facing cache state.
type Status struct {
	Source     string `json:"source"`
	FetchedAt  int64  `json:"fetched_at,omitempty"`
	Models     int    `json:"models"`
	Refreshing bool   `json:"refreshing"`
	Error      string `json:"error,omitempty"`
}

type cacheFile struct {
	Version   int              `json:"version"`
	Source    string           `json:"source"`
	FetchedAt int64            `json:"fetched_at"`
	Models    map[string]Entry `json:"models"`
}

type rawEntry struct {
	Provider           string    `json:"litellm_provider"`
	Mode               string    `json:"mode"`
	MaxInputTokens     flexInt   `json:"max_input_tokens"`
	MaxOutputTokens    flexInt   `json:"max_output_tokens"`
	InputCostPerToken  flexFloat `json:"input_cost_per_token"`
	OutputCostPerToken flexFloat `json:"output_cost_per_token"`
	SupportsVision     bool      `json:"supports_vision"`
	SupportsReasoning  bool      `json:"supports_reasoning"`
}

// flexInt accepts a JSON number or string and ignores non-numeric values.
type flexInt int

func (v *flexInt) UnmarshalJSON(raw []byte) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var n int
	if err := json.Unmarshal(raw, &n); err == nil {
		*v = flexInt(n)
	}
	return nil
}

type flexFloat float64

func (v *flexFloat) UnmarshalJSON(raw []byte) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var n float64
	if err := json.Unmarshal(raw, &n); err == nil {
		*v = flexFloat(n)
	}
	return nil
}

// Service owns the catalog cache.
type Service struct {
	dataDir           string
	url               string
	ttl               time.Duration
	cachePath         string
	providerCachePath string
	client            *http.Client

	mu         sync.RWMutex
	models     map[string]Entry
	providers  map[string]providerCacheEntry
	fetchedAt  time.Time
	refreshing bool
	lastErr    string

	cancel context.CancelFunc
	done   chan struct{}
}

// New loads the on-disk cache and prepares a service. It never blocks on
// the network.
func New(dataDir string) *Service {
	svc := &Service{
		dataDir:           dataDir,
		url:               DefaultURL,
		ttl:               DefaultTTL,
		cachePath:         filepath.Join(dataDir, "cache", "litellm-models.json"),
		providerCachePath: filepath.Join(dataDir, "cache", "upstream-providers.json"),
		client:            &http.Client{Timeout: 30 * time.Second},
		models:            map[string]Entry{},
		providers:         map[string]providerCacheEntry{},
	}
	svc.loadCache()
	svc.loadProviderCache()
	return svc
}

// Start launches the periodic refresh loop. Calling it more than once is a
// no-op.
func (s *Service) Start() {
	s.mu.Lock()
	if s.cancel != nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.done = make(chan struct{})
	stale := s.fetchedAt.IsZero() || time.Since(s.fetchedAt) > s.ttl
	s.mu.Unlock()

	go func() {
		defer close(s.done)
		if stale {
			_ = s.Refresh(ctx)
		}
		ticker := time.NewTicker(s.ttl)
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

// Close stops the refresh loop.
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

// Refresh downloads and replaces the cache. Errors keep the old cache.
func (s *Service) Refresh(ctx context.Context) error {
	s.mu.Lock()
	if s.refreshing {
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

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.url, nil)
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
		err := fmt.Errorf("model catalog: status %d", res.StatusCode)
		s.setError(err)
		return err
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		s.setError(err)
		return err
	}
	var catalog map[string]rawEntry
	if err := json.Unmarshal(raw, &catalog); err != nil {
		s.setError(err)
		return err
	}
	normalized := make(map[string]Entry, len(catalog))
	for key, row := range catalog {
		entry := Entry{
			ContextWindow:      int(row.MaxInputTokens),
			MaxOutputTokens:    int(row.MaxOutputTokens),
			InputCostPerToken:  float64(row.InputCostPerToken),
			OutputCostPerToken: float64(row.OutputCostPerToken),
			Mode:               strings.TrimSpace(row.Mode),
			SupportsVision:     row.SupportsVision,
			SupportsReasoning:  row.SupportsReasoning,
		}
		if entry.ContextWindow == 0 && entry.MaxOutputTokens == 0 &&
			entry.InputCostPerToken == 0 && entry.OutputCostPerToken == 0 &&
			entry.Mode == "" {
			continue
		}
		normalized[strings.ToLower(strings.TrimSpace(key))] = entry
	}
	now := time.Now().UTC()
	s.mu.Lock()
	s.models = normalized
	s.fetchedAt = now
	s.lastErr = ""
	s.mu.Unlock()
	if err := s.writeCache(normalized, now); err != nil {
		s.setError(err)
	}
	return nil
}

// Lookup returns metadata for one provider/model pair. OpenRouter-style
// catalogs use provider-prefixed keys (openrouter/openai/gpt-4o).
func (s *Service) Lookup(provider, model string) (Entry, bool) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	model = strings.ToLower(strings.TrimSpace(model))
	if model == "" {
		return Entry{}, false
	}
	s.mu.RLock()
	models := s.models
	s.mu.RUnlock()
	keys := make([]string, 0, 4)
	if provider != "" {
		keys = append(keys, provider+"/"+model)
	}
	keys = append(keys, model)
	if cut := strings.IndexByte(model, ':'); cut > 0 {
		keys = append(keys, model[:cut])
		if provider != "" {
			keys = append(keys, provider+"/"+model[:cut])
		}
	}
	for _, key := range keys {
		if entry, ok := models[key]; ok {
			return entry, true
		}
	}
	return Entry{}, false
}

// Status reports cache state.
func (s *Service) Status() Status {
	s.mu.RLock()
	defer s.mu.RUnlock()
	status := Status{
		Source: s.url, Models: len(s.models), Refreshing: s.refreshing,
		Error: s.lastErr,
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

func (s *Service) writeCache(models map[string]Entry, fetchedAt time.Time) error {
	if err := os.MkdirAll(filepath.Dir(s.cachePath), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cacheFile{
		Version: cacheVersion, Source: s.url,
		FetchedAt: fetchedAt.Unix(), Models: models,
	}, "", " ")
	if err != nil {
		return err
	}
	tmp := s.cachePath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.cachePath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
