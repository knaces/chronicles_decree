// Package defaults loads the consolidated application defaults from
// templates/defaults.json.
//
// This file is the one place base prompt text lives: the chat package
// appends universe/character/chat text to it, and new user profiles are
// seeded from the user block. Keep it free of duplicated Go constants.
package defaults

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"chronicles-decree/server/src/jsonc"
)

// App holds bootstrap values used before App_Core.db opens.
type App struct {
	Port   int    `json:"port"`
	Listen string `json:"listen"`
}

// User holds the base party prompts and any future first-run profile
// defaults. Universe and character cards append to these strings.
type User struct {
	PartyGroupResponsePre   string `json:"party_group_response_pre,omitempty"`
	PartyGroupResponsePost  string `json:"party_group_response_post,omitempty"`
	PartySingleResponsePre  string `json:"party_single_response_pre,omitempty"`
	PartySingleResponsePost string `json:"party_single_response_post,omitempty"`
}

// Defaults is the whole file.
type Defaults struct {
	App  App  `json:"app"`
	User User `json:"user"`
}

// fallbackApp and fallbackUser keep a bare binary usable when the
// template file is missing. They are intentionally shorter than the
// shipped defaults.json: the file, not this code, is the canonical text.
var (
	fallbackApp  = App{Port: 8080, Listen: "127.0.0.1"}
	fallbackUser = User{
		PartySingleResponsePre: "You are {{party}}. Respond in character to the current scene.",
		PartyGroupResponsePre:  "You portray the characters listed in {{party}}. Give each character a distinct response.",
	}
)

// Path returns the defaults file next to the executable, falling back
// to the source checkout layout (repo root or server/ as cwd).
func Path() string {
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "templates", "defaults.json"))
	}
	candidates = append(candidates,
		filepath.Join(".", "templates", "defaults.json"),
		filepath.Join("..", "templates", "defaults.json"),
	)
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return candidates[len(candidates)-1]
}

// Load reads and parses a defaults file. Missing files are not an
// error: the built-in fallbacks are returned so the server still boots.
func Load(path string) (Defaults, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return applyFallbacks(Defaults{}), nil
		}
		return Defaults{}, fmt.Errorf("defaults: read %q: %w", path, err)
	}
	d, err := Parse(raw)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: %q: %w", path, err)
	}
	return d, nil
}

// Parse decodes JSONC bytes and applies fallbacks for omitted values.
func Parse(raw []byte) (Defaults, error) {
	var d Defaults
	if err := json.Unmarshal(jsonc.Strip(raw), &d); err != nil {
		return Defaults{}, fmt.Errorf("parse: %w", err)
	}
	return applyFallbacks(d), nil
}

func applyFallbacks(d Defaults) Defaults {
	if d.App.Port == 0 {
		d.App.Port = fallbackApp.Port
	}
	if strings.TrimSpace(d.App.Listen) == "" {
		d.App.Listen = fallbackApp.Listen
	}
	if strings.TrimSpace(d.User.PartySingleResponsePre) == "" {
		d.User.PartySingleResponsePre = fallbackUser.PartySingleResponsePre
	}
	if strings.TrimSpace(d.User.PartyGroupResponsePre) == "" {
		d.User.PartyGroupResponsePre = fallbackUser.PartyGroupResponsePre
	}
	return d
}
