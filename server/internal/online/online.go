// Package online owns the one file of the project's public repository that may
// change between releases: models tried for a job, and the newest release. It
// only informs; nothing here changes a setting. See docs/online-file.md.
package online

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/webfile"
)

// Source is the file on the main branch of the public repository; the bundle
// ships the same file as FileName in the defaults folder.
const (
	Source   = "https://raw.githubusercontent.com/knaces/chronicles_decree/main/server/defaults/online.json"
	FileName = "online.json"
)

const (
	formatVersion = 1
	maxBytes      = 1 << 20
	keepFor       = 24 * time.Hour
	// retryAfter spaces the tries while the source cannot be reached.
	retryAfter = time.Hour
)

// TriedModel is one model somebody tried for a job of the app.
type TriedModel struct {
	Name string `json:"name"`
	// Where is "local" (runs on the user's computer) or "provider".
	Where string `json:"where"`
	// For names the jobs it was tried for: "reword", "summary", "music".
	For  []string `json:"for"`
	Size string   `json:"size,omitempty"`
	Note string   `json:"note,omitempty"`
	Link string   `json:"link,omitempty"`
}

// Release is the newest official release for one platform.
type Release struct {
	Version string `json:"version"`
	Date    string `json:"date,omitempty"`
	Link    string `json:"link,omitempty"`
}

// OnlineFile is what the app understands of the file. Sections and fields it does
// not know are skipped, so the file can grow without breaking older apps.
type OnlineFile struct {
	Version  int                `json:"version"`
	Updated  string             `json:"updated"`
	Releases map[string]Release `json:"releases"`
	Models   []TriedModel       `json:"models"`
}

type kept struct {
	FetchedAt int64           `json:"fetched_at"`
	File      json.RawMessage `json:"file"`
}

// Service holds the newest copy it has: the shipped one, or a later download.
type Service struct {
	source string
	path   string
	client *http.Client
	clock  func() time.Time

	mu        sync.Mutex
	file      OnlineFile
	fetchedAt time.Time
	triedAt   time.Time
	busy      bool
	wait      sync.WaitGroup
}

// New reads the shipped file and the kept download; it asks nobody. An empty
// source keeps the service offline.
func New(dataDir, defaultsDir, source string, client *http.Client, clock func() time.Time) *Service {
	s := &Service{source: source, path: filepath.Join(dataDir, "cache", "online.json"), client: client, clock: clock,
		file: OnlineFile{Releases: map[string]Release{}, Models: []TriedModel{}}}
	if raw, err := os.ReadFile(filepath.Join(defaultsDir, FileName)); err == nil {
		if file, err := parse(raw); err == nil {
			s.file = file
		}
	}
	var last kept
	if raw, err := os.ReadFile(s.path); err == nil && json.Unmarshal(raw, &last) == nil {
		if file, err := parse(last.File); err == nil {
			s.fetchedAt = time.Unix(last.FetchedAt, 0)
			s.take(file)
		}
	}
	return s
}

// Current answers at once with what is there. A copy older than a day is
// renewed behind the answer, so nothing is downloaded while nobody asks.
func (s *Service) Current() OnlineFile {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.clock()
	if s.source != "" && !s.busy && now.Sub(s.fetchedAt) >= keepFor && now.Sub(s.triedAt) >= retryAfter {
		s.busy, s.triedAt = true, now
		s.wait.Add(1)
		go s.refresh(now)
	}
	return s.file
}

// refresh keeps the present copy when the download fails or does not parse.
func (s *Service) refresh(now time.Time) {
	defer s.wait.Done()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	raw, err := webfile.Get(ctx, s.client, s.source, "chronicles-decree", maxBytes)
	var file OnlineFile
	if err == nil {
		file, err = parse(raw)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.busy = false
	if err != nil {
		return
	}
	s.fetchedAt = now
	s.take(file)
	if encoded, err := json.Marshal(kept{FetchedAt: now.Unix(), File: raw}); err == nil {
		_ = webfile.Replace(s.path, encoded)
	}
}

// take prefers the later date, so an update of the app is not hidden by an
// older download.
func (s *Service) take(file OnlineFile) {
	if file.Updated >= s.file.Updated {
		s.file = file
	}
}

func parse(raw []byte) (OnlineFile, error) {
	var file OnlineFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return OnlineFile{}, err
	}
	if file.Version != formatVersion {
		return OnlineFile{}, errors.New("online: this file is for another version of the app")
	}
	models := make([]TriedModel, 0, len(file.Models))
	for _, m := range file.Models {
		if strings.TrimSpace(m.Name) == "" || len(m.For) == 0 {
			continue
		}
		m.Link = webLink(m.Link)
		models = append(models, m)
	}
	file.Models = models
	releases := make(map[string]Release, len(file.Releases))
	for platform, r := range file.Releases {
		r.Link = webLink(r.Link)
		releases[platform] = r
	}
	file.Releases = releases
	return file, nil
}

// webLink keeps a link only when it is an ordinary https address.
func webLink(link string) string {
	if u, err := url.Parse(link); err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil {
		return link
	}
	return ""
}
