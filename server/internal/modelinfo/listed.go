package modelinfo

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// Listed is what a provider's own model list said about one model. It goes
// before the catalog, and is kept so that it is there without asking again.
type Listed struct {
	// PDF is whether the model takes PDF files; nil is not said.
	PDF       *bool `json:"pdf,omitempty"`
	MaxOutput int64 `json:"max_output,omitempty"`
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
	s.listed = map[string]map[string]Listed{}
	if raw, err := os.ReadFile(s.listedPath()); err == nil {
		_ = json.Unmarshal(raw, &s.listed)
		if s.listed == nil {
			s.listed = map[string]map[string]Listed{}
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
	} else {
		kept := s.listed[apiID]
		if kept == nil {
			kept = map[string]Listed{}
		}
		for model, row := range rows {
			kept[model] = row
		}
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
	return s.listed[apiID][model]
}
