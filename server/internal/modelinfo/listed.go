package modelinfo

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"chronicles-decree/server/internal/api"
)

// Listed is what a provider's own model list said about one model. It goes
// before the catalog, and is kept so that it is there without asking again.
type Listed struct {
	// PDF is whether the model takes PDF files; nil is not said.
	PDF *bool `json:"pdf,omitempty"`
	// References is how many reference pictures the model takes; nil is not said.
	References *int `json:"references,omitempty"`
	// Sizes are the only picture sizes the model takes; none is any size in
	// pixels, nil is not said. Aspects are the shapes beside a size without one.
	Sizes     []string `json:"sizes,omitzero"`
	Aspects   []string `json:"aspects,omitempty"`
	MaxOutput int64    `json:"max_output,omitempty"`
	Efforts   []string `json:"efforts,omitempty"`
	Settings  []string `json:"settings,omitempty"`
	// Prices in dollars per million tokens; 0 is not said.
	Input        float64 `json:"input,omitempty"`
	Output       float64 `json:"output,omitempty"`
	CacheRead    float64 `json:"cache_read,omitempty"`
	CacheWrite   float64 `json:"cache_write,omitempty"`
	CacheWrite1h float64 `json:"cache_write_1h,omitempty"`
	// Track is the price of one track of a music model; nil is not said.
	Track *api.TrackPrice `json:"track,omitempty"`
}

// listedAPI is what is kept of one API's lists.
type listedAPI struct {
	At     int64             `json:"at"`
	Models map[string]Listed `json:"models"`
}

// listedMaxAge is how old kept rows get before the list is asked again, and
// listedRetry how long a failed asking waits.
const (
	listedMaxAge = 24 * time.Hour
	listedRetry  = time.Hour
)

// ListedDue says the API's kept rows are old or missing, once per listedRetry:
// whoever gets true reads the list again.
func (s *Service) ListedDue(apiID string) bool {
	s.listedMu.Lock()
	defer s.listedMu.Unlock()
	s.loadListed()
	now := time.Now()
	if now.Sub(time.UnixMilli(s.listed[apiID].At)) < listedMaxAge || now.Sub(s.listedAsked[apiID]) < listedRetry {
		return false
	}
	if s.listedAsked == nil {
		s.listedAsked = map[string]time.Time{}
	}
	s.listedAsked[apiID] = now
	return true
}

// Priced is the catalog's entry with the prices the provider's own list states
// in place of the catalog's; ok is false when neither prices the model.
func (l Listed) Priced(entry Entry, ok bool) (Entry, bool) {
	perToken := func(base **float64, perMillion float64) {
		if perMillion > 0 {
			value := perMillion / 1e6
			*base = &value
		}
	}
	perToken(&entry.InputCostPerToken, l.Input)
	perToken(&entry.OutputCostPerToken, l.Output)
	perToken(&entry.CacheReadInputTokenCost, l.CacheRead)
	perToken(&entry.CacheCreationInputTokenCost, l.CacheWrite)
	if l.CacheWrite1h > 0 {
		raw := map[string]any{}
		for key, value := range entry.Raw {
			raw[key] = value
		}
		raw["cache_creation_input_token_cost_above_1hr"] = l.CacheWrite1h / 1e6
		entry.Raw = raw
	}
	return entry, ok || l.Input > 0
}

func (s *Service) listedPath() string {
	return filepath.Join(filepath.Dir(s.cachePath), "listed.json")
}

// loadListed reads the kept rows the first time they are needed. The caller
// holds listedMu. A file that cannot be read is like none.
func (s *Service) loadListed() {
	if s.listed != nil {
		return
	}
	s.listed = map[string]listedAPI{}
	if raw, err := os.ReadFile(s.listedPath()); err == nil {
		_ = json.Unmarshal(raw, &s.listed)
		if s.listed == nil {
			s.listed = map[string]listedAPI{}
		}
	}
}

// RememberListed keeps the rows of one API's model list, beside those of its
// other lists. No rows forgets the API.
func (s *Service) RememberListed(apiID string, rows map[string]Listed) {
	s.listedMu.Lock()
	defer s.listedMu.Unlock()
	s.loadListed()
	if rows == nil {
		delete(s.listed, apiID)
		delete(s.listedAsked, apiID)
	} else {
		kept := s.listed[apiID]
		if kept.Models == nil {
			kept.Models = map[string]Listed{}
		}
		for model, row := range rows {
			kept.Models[model] = row
		}
		kept.At = time.Now().UnixMilli()
		s.listed[apiID] = kept
	}
	raw, err := json.Marshal(s.listed)
	if err != nil {
		return
	}
	// A lost write only means asking the provider's list again.
	if os.MkdirAll(filepath.Dir(s.listedPath()), 0o700) == nil {
		_ = os.WriteFile(s.listedPath(), raw, 0o600)
	}
}

// Listed is what the API's model list said about model; zero when nothing.
func (s *Service) Listed(apiID, model string) Listed {
	s.listedMu.Lock()
	defer s.listedMu.Unlock()
	s.loadListed()
	return s.listed[apiID].Models[model]
}
