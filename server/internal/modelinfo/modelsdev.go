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
	"time"
)

// ModelsDevSource is the public models.dev catalog URL.
const ModelsDevSource = "https://models.dev/api.json"

// Metadata source labels surfaced to clients.
const (
	SourceLiteLLM   = "litellm"
	SourceModelsDev = "models.dev"
	// SourceDefault marks a model no catalog knows: limits stay unset.
	SourceDefault = "default"
)

// RefreshFallback downloads the models.dev catalog. It runs only on an explicit
// user request; the background loop never calls it. A failure keeps the prior
// cache and records Status.FallbackError.
func (s *Service) RefreshFallback(ctx context.Context) error {
	s.devRefresh.Lock()
	defer s.devRefresh.Unlock()
	err := s.fetchFallback(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.devErr = ""
	if err != nil {
		s.devErr = err.Error()
	}
	return err
}

func (s *Service) fetchFallback(ctx context.Context) error {
	s.mu.RLock()
	source := s.devSource
	s.mu.RUnlock()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "chronicles-decree-model-catalog")
	res, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("modelinfo: models.dev status %d", res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return err
	}
	models, err := parseModelsDev(raw)
	if err != nil {
		return err
	}
	now := s.clock().UTC()
	s.mu.Lock()
	s.devModels, s.devFetchedAt = models, now
	s.mu.Unlock()
	encoded, err := json.Marshal(cacheFile{Version: CacheVersion, Source: source, FetchedAt: now.Unix(), Models: models})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.devPath), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(s.devPath+".tmp", encoded, 0o644); err != nil {
		return err
	}
	return os.Rename(s.devPath+".tmp", s.devPath)
}

func (s *Service) loadFallbackCache() {
	raw, err := os.ReadFile(s.devPath)
	if err != nil {
		return
	}
	var cached cacheFile
	if json.Unmarshal(raw, &cached) != nil || cached.Version != CacheVersion || cached.Models == nil {
		return
	}
	s.devModels = cached.Models
	s.devFetchedAt = time.Unix(cached.FetchedAt, 0).UTC()
}

type devModel struct {
	Reasoning  bool `json:"reasoning"`
	ToolCall   bool `json:"tool_call"`
	Modalities struct {
		Input []string `json:"input"`
	} `json:"modalities"`
	Cost struct {
		Input      float64 `json:"input"`
		Output     float64 `json:"output"`
		CacheRead  float64 `json:"cache_read"`
		CacheWrite float64 `json:"cache_write"`
	} `json:"cost"`
	Limit struct {
		Context int64 `json:"context"`
		Output  int64 `json:"output"`
	} `json:"limit"`
}

// parseModelsDev indexes rows by provider/model, plus the bare model id when
// exactly one provider lists it (resellers differ in limits and price).
func parseModelsDev(raw []byte) (map[string]Entry, error) {
	var catalog map[string]struct {
		Models map[string]json.RawMessage `json:"models"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return nil, fmt.Errorf("modelinfo: decode models.dev catalog: %w", err)
	}
	// models.dev prices are per million tokens; zero or absent stays unknown.
	perToken := func(v float64) *float64 {
		if v <= 0 {
			return nil
		}
		v /= 1e6
		return &v
	}
	out := map[string]Entry{}
	bare := map[string][]Entry{}
	for provider, p := range catalog {
		for id, rawModel := range p.Models {
			var m devModel
			if json.Unmarshal(rawModel, &m) != nil {
				continue
			}
			entry := Entry{
				Provider:                    strings.ToLower(provider),
				Model:                       id,
				ContextWindow:               m.Limit.Context,
				MaxOutput:                   m.Limit.Output,
				InputCostPerToken:           perToken(m.Cost.Input),
				OutputCostPerToken:          perToken(m.Cost.Output),
				CacheReadInputTokenCost:     perToken(m.Cost.CacheRead),
				CacheCreationInputTokenCost: perToken(m.Cost.CacheWrite),
			}
			for _, input := range m.Modalities.Input {
				if input == "image" {
					entry.Capabilities = append(entry.Capabilities, "vision")
				}
			}
			if m.Reasoning {
				entry.Capabilities = append(entry.Capabilities, "reasoning")
			}
			if m.ToolCall {
				entry.Capabilities = append(entry.Capabilities, "tools")
			}
			key := strings.ToLower(id)
			out[entry.Provider+"/"+key] = entry
			bare[key] = append(bare[key], entry)
		}
	}
	for key, entries := range bare {
		if _, taken := out[key]; !taken && len(entries) == 1 {
			out[key] = entries[0]
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("modelinfo: models.dev catalog has no models")
	}
	return out, nil
}
