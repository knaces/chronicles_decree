package modelinfo

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// providerCacheVersion guards the normalized upstream-provider cache shape.
const providerCacheVersion = 1

// Provider is one upstream provider an aggregate router can route to.
type Provider struct {
	ID        string `json:"id"`
	Name      string `json:"name,omitempty"`
	Available *bool  `json:"available,omitempty"`
}

// ProviderStatus is the UI-facing upstream-provider list plus cache state. An
// unavailable provider leaves Providers empty and reports the error; the
// editor still accepts a typed slug.
type ProviderStatus struct {
	Providers []Provider `json:"providers"`
	FetchedAt int64      `json:"fetched_at,omitempty"`
	Cached    bool       `json:"cached,omitempty"`
	Stale     bool       `json:"stale,omitempty"`
	Error     string     `json:"error,omitempty"`
}

// ProviderFetcher enumerates upstream providers for one cache key.
type ProviderFetcher func(context.Context) ([]Provider, error)

type providerCacheEntry struct {
	FetchedAt int64      `json:"fetched_at"`
	Providers []Provider `json:"providers"`
}

type providerCacheFile struct {
	Version int                           `json:"version"`
	Entries map[string]providerCacheEntry `json:"entries"`
}

// LoadProviders returns a cached upstream-provider list or refreshes it on a
// miss/stale entry. A failed refresh keeps the previous list; with no previous
// list it returns an empty catalog and the error, never a fatal result.
func (s *Service) LoadProviders(ctx context.Context, key string, fetch ProviderFetcher) ProviderStatus {
	key = strings.TrimSpace(key)
	if key == "" {
		return ProviderStatus{Providers: []Provider{}, Error: "provider catalog: missing cache key"}
	}

	s.mu.RLock()
	cached, ok := s.providers[key]
	ttl := s.ttl
	s.mu.RUnlock()

	if ok && cached.FetchedAt > 0 && time.Since(time.Unix(cached.FetchedAt, 0)) < ttl {
		return ProviderStatus{
			Providers: cached.Providers,
			FetchedAt: cached.FetchedAt,
			Cached:    true,
		}
	}
	if fetch == nil {
		return cachedProviderStatus(cached, ok, "provider catalog: no fetcher")
	}

	providers, err := fetch(ctx)
	if err != nil {
		return cachedProviderStatus(cached, ok, err.Error())
	}
	providers = normalizeProviders(providers)
	now := time.Now().UTC()
	entry := providerCacheEntry{FetchedAt: now.Unix(), Providers: providers}

	s.mu.Lock()
	if s.providers == nil {
		s.providers = map[string]providerCacheEntry{}
	}
	s.providers[key] = entry
	s.mu.Unlock()

	if err := s.writeProviderCache(); err != nil {
		s.setError(err)
	}
	return ProviderStatus{Providers: providers, FetchedAt: entry.FetchedAt}
}

func cachedProviderStatus(cached providerCacheEntry, ok bool, message string) ProviderStatus {
	status := ProviderStatus{Providers: []Provider{}, Error: message}
	if !ok {
		return status
	}
	status.Providers = cached.Providers
	status.FetchedAt = cached.FetchedAt
	status.Cached = true
	status.Stale = true
	return status
}

func normalizeProviders(in []Provider) []Provider {
	out := make([]Provider, 0, len(in))
	seen := map[string]bool{}
	for _, provider := range in {
		id := strings.TrimSpace(provider.ID)
		if id == "" || seen[strings.ToLower(id)] {
			continue
		}
		seen[strings.ToLower(id)] = true
		provider.ID = id
		provider.Name = strings.TrimSpace(provider.Name)
		if provider.Name == "" {
			provider.Name = id
		}
		out = append(out, provider)
	}
	sort.Slice(out, func(i, j int) bool {
		return strings.ToLower(out[i].ID) < strings.ToLower(out[j].ID)
	})
	return out
}

func (s *Service) loadProviderCache() {
	raw, err := os.ReadFile(s.providerCachePath)
	if err != nil {
		return
	}
	var cached providerCacheFile
	if err := json.Unmarshal(raw, &cached); err != nil || cached.Version != providerCacheVersion {
		return
	}
	if cached.Entries != nil {
		s.providers = cached.Entries
	}
}

func (s *Service) writeProviderCache() error {
	s.mu.RLock()
	entries := make(map[string]providerCacheEntry, len(s.providers))
	for key, entry := range s.providers {
		entries[key] = entry
	}
	s.mu.RUnlock()

	raw, err := json.MarshalIndent(providerCacheFile{
		Version: providerCacheVersion, Entries: entries,
	}, "", " ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.providerCachePath), 0o755); err != nil {
		return err
	}
	tmp := s.providerCachePath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.providerCachePath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
