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

// Companion configures the Python LLMLingua-2 companion process.
type Companion struct {
	AutoLaunch bool   `json:"autolaunch"`
	Listen     string `json:"listen,omitempty"`
	Port       int    `json:"port,omitempty"`
	// Python overrides interpreter discovery (optional).
	Python string `json:"python,omitempty"`
}

// CompressionServer configures the server-side LLMLingua-2 worker.
type CompressionServer struct {
	Enabled         bool     `json:"enabled"`
	Provider        string   `json:"provider,omitempty"`
	Endpoint        string   `json:"endpoint,omitempty"`
	Model           string   `json:"model,omitempty"`
	Quantize        string   `json:"quantize,omitempty"`
	TimeoutSecs     int      `json:"timeout_secs,omitempty"`
	MaxPerScan      int      `json:"max_per_scan,omitempty"`
	ForceTokens     []string `json:"force_tokens,omitempty"`
	DropConsecutive bool     `json:"drop_consecutive"`
}

// Compression holds the shipped defaults for the browser worker and the
// server sidecar. Profiles override them under user.config.compressor.
type Compression struct {
	Enabled      bool              `json:"enabled"`
	Rate         float64           `json:"rate"`
	KeepTurns    int               `json:"keep_turns"`
	MinChars     int               `json:"min_chars"`
	ChunkSize    int               `json:"chunk_size"`
	ChunkOverlap int               `json:"chunk_overlap"`
	Model        string            `json:"model"`
	Quantize     string            `json:"quantize,omitempty"`
	Server       CompressionServer `json:"server"`
}

// App holds bootstrap values used before App_Core.db opens.
type App struct {
	Port        int         `json:"port"`
	Listen      string      `json:"listen"`
	Companion   Companion   `json:"companion,omitempty"`
	Compression Compression `json:"compression,omitempty"`
}

// Pacing is one selectable scene-advance permission. Index selects the
// active option; out-of-range indices clamp to the nearest option.
type Pacing struct {
	Select []string `json:"select,omitempty"`
	Index  int      `json:"index"`
}

// Directive returns the selected pacing line ("" when the list is empty).
func (p Pacing) Directive() string {
	if len(p.Select) == 0 {
		return ""
	}
	i := p.Index
	if i < 0 {
		i = 0
	}
	if i >= len(p.Select) {
		i = len(p.Select) - 1
	}
	return strings.TrimSpace(p.Select[i])
}

// PartyGeneration holds the party-generation instruction text. Profile and
// chat layers append to these strings; the shipped defaults are the base.
type PartyGeneration struct {
	Single       string `json:"single,omitempty"`
	Group        string `json:"group,omitempty"`
	PostInstruct string `json:"post_instruct,omitempty"`
}

// UniverseUserGeneration is the normal scene-reply tail. FinalInstruct is
// the <preplan> anchor; a profile/chat layer may replace it (an explicit
// empty value disables it).
type UniverseUserGeneration struct {
	Header        string `json:"header,omitempty"`
	Footer        string `json:"footer,omitempty"`
	FinalInstruct string `json:"final_instruct,omitempty"`
}

// UniversePartyGeneration is the universe's response to party turns.
// ConnectionID is a profile-scoped override; it is never written to a
// universe card or the shipped defaults file.
type UniversePartyGeneration struct {
	Pacing        Pacing `json:"pacing,omitempty"`
	Header        string `json:"header,omitempty"`
	Footer        string `json:"footer,omitempty"`
	PostInstruct  string `json:"post_instruct,omitempty"`
	FinalInstruct string `json:"final_instruct,omitempty"`
	ConnectionID  int64  `json:"connection_id,omitempty"`
}

// UniverseGeneration groups the two universe response surfaces.
type UniverseGeneration struct {
	User  UniverseUserGeneration  `json:"user,omitempty"`
	Party UniversePartyGeneration `json:"party,omitempty"`
}

// ScrollCache configures the per-chat/per-identity ScrollCache lifecycle.
type ScrollCache struct {
	TTLSecs            int    `json:"ttl_secs,omitempty"`
	DeathSecs          int    `json:"death_secs,omitempty"`
	PreviousResponseID string `json:"previous_response_id,omitempty"` // auto | on | off
	PromptCacheKey     string `json:"prompt_cache_key,omitempty"`     // auto | on | off
}

// ScrollBlock configures one allocation block's target thresholds. The
// min values are floors (keep pulling history until met); the max values are
// hard caps (stop at whichever is hit first).
type ScrollBlock struct {
	MinTokens int `json:"min_tokens,omitempty"`
	MaxTokens int `json:"max_tokens,omitempty"`
	MinTurns  int `json:"min_turns,omitempty"`
	MaxTurns  int `json:"max_turns,omitempty"`
}

// ScrollBlocks holds the verbatim and middle-buffer thresholds.
type ScrollBlocks struct {
	Verbatim ScrollBlock `json:"verbatim,omitempty"`
	Middle   ScrollBlock `json:"middle,omitempty"`
}

// ScrollLore configures the consolidated baked-reference budget and the
// default compression rate used by the lore preview action.
type ScrollLore struct {
	MaxTokens    int     `json:"max_tokens,omitempty"`
	MaxPercent   int     `json:"max_percent,omitempty"`
	CompressRate float64 `json:"compress_rate,omitempty"`
}

// Scroll holds the profile-level ScrollCache settings.
type Scroll struct {
	MinHistoryTurns   int          `json:"min_history_turns,omitempty"`
	TurnGrouping      string       `json:"turn_grouping,omitempty"`
	PartyTurnGrouping string       `json:"party_turn_grouping,omitempty"`
	Cache             ScrollCache  `json:"cache,omitempty"`
	Blocks            ScrollBlocks `json:"blocks,omitempty"`
	Lore              ScrollLore   `json:"lore,omitempty"`
}

// InstructGrouping is the paired-delimiter configuration wrapped around
// the four core prompt groups: system instructions, the scenario block,
// baked (core) references, and transient (volatile) references. Each side
// is independent: an empty value removes that delimiter, so headers-only
// and fully ungrouped prompts are valid. The Scroll does not wrap the
// append scroll or the volatile tail.
type InstructGrouping struct {
	SystemHeader   string `json:"instruct_system_header,omitempty"`
	SystemFooter   string `json:"instruct_system_footer,omitempty"`
	ScenarioHeader string `json:"instruct_scenario_header,omitempty"`
	ScenarioFooter string `json:"instruct_scenario_footer,omitempty"`
	StaticHeader   string `json:"instruct_static_header,omitempty"`
	StaticFooter   string `json:"instruct_static_footer,omitempty"`
	VolatileHeader string `json:"instruct_volatile_header,omitempty"`
	VolatileFooter string `json:"instruct_volatile_footer,omitempty"`
}

// MergeInstructGrouping overlays a stored profile object
// (user.config.instruct_grouping) over the defaults. Present keys win,
// including explicit empty strings; absent keys inherit. Non-string
// values are ignored so a malformed config cannot corrupt the prompt.
func MergeInstructGrouping(base InstructGrouping, raw any) InstructGrouping {
	if raw == nil {
		return base
	}
	stored, ok := raw.(map[string]any)
	if !ok {
		return base
	}
	set := func(dst *string, key string) {
		if v, ok := stored[key].(string); ok {
			*dst = v
		}
	}
	set(&base.SystemHeader, "instruct_system_header")
	set(&base.SystemFooter, "instruct_system_footer")
	set(&base.ScenarioHeader, "instruct_scenario_header")
	set(&base.ScenarioFooter, "instruct_scenario_footer")
	set(&base.StaticHeader, "instruct_static_header")
	set(&base.StaticFooter, "instruct_static_footer")
	set(&base.VolatileHeader, "instruct_volatile_header")
	set(&base.VolatileFooter, "instruct_volatile_footer")
	return base
}

// User holds the base party prompts and any future first-run profile
// defaults. Profiles and chats append to these strings; universe and
// character cards never contribute party prompt text.
type User struct {
	InstructGrouping InstructGrouping `json:"instruct_grouping,omitempty"`

	// PartyPrefix/PartySuffix wrap each party-authored history post in
	// multi-party prompts. {{self}} expands to that post's owner.
	PartyPrefix string `json:"party_prefix,omitempty"`
	PartySuffix string `json:"party_suffix,omitempty"`

	// PartyGeneration / UniverseGeneration carry the base generation
	// prompts. Profiles and chats append to them; universe and character
	// cards never contribute party prompt text.
	PartyGeneration    PartyGeneration    `json:"party_generation,omitempty"`
	UniverseGeneration UniverseGeneration `json:"universe_generation,omitempty"`

	// Scroll holds the ScrollCache defaults (global floor, grouping, TTLs).
	Scroll Scroll `json:"scroll,omitempty"`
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
	defaultForceTokens = []string{"\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they"}
	fallbackApp        = App{
		Port: 8080, Listen: "127.0.0.1",
		Companion: Companion{Listen: "127.0.0.1", Port: 8099},
		Compression: Compression{
			Enabled: true, Rate: 0.65, KeepTurns: 8, MinChars: 80,
			ChunkSize: 256, ChunkOverlap: 20,
			Model: "Xenova/distilroberta-base", Quantize: "auto",
			Server: CompressionServer{
				Enabled: true, Provider: "auto",
				Model:    "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
				Quantize: "auto", TimeoutSecs: 60, MaxPerScan: 4,
				ForceTokens: defaultForceTokens, DropConsecutive: true,
			},
		},
	}
	fallbackUser = User{
		PartyGeneration: PartyGeneration{
			Single:       "You are {{party}}. Respond in character to the current scene.",
			Group:        "You portray the characters listed in {{party}}. Give each character a distinct response.",
			PostInstruct: "Generate a reply for {{user}} without blurring characters into one voice.",
		},
		UniverseGeneration: UniverseGeneration{
			User: UniverseUserGeneration{
				FinalInstruct: "Before the response, emit a <preplan> block with LOC / ACTORS / CHANGES / CLOCK in telegraphic shorthand under 30 words, then the reply.",
			},
			Party: UniversePartyGeneration{
				Pacing: Pacing{
					Select: []string{
						"Never advance the scene while responding.",
						"Allowed to advance the scene in a microbeat.",
						"Allowed to advance the scene in a beat.",
						"Allowed to advance the scene as a full turn.",
					},
				},
				PostInstruct:  "Respond to the actions/dialog of {{party}}.",
				FinalInstruct: "Before the response, emit a <preplan> block summarizing {{party}}'s present-tense actions and dialogue as ACTORS / ACTION / DIALOGUE / CHANGES, or NO CHANGE, under 30 words, then the reply.",
			},
		},
		Scroll: Scroll{
			MinHistoryTurns:   4,
			TurnGrouping:      "full_round",
			PartyTurnGrouping: "party_rows",
			Cache: ScrollCache{
				TTLSecs:            86400,
				DeathSecs:          604800,
				PreviousResponseID: "auto",
				PromptCacheKey:     "auto",
			},
			Blocks: ScrollBlocks{
				Verbatim: ScrollBlock{MinTokens: 4000, MaxTokens: 12000, MinTurns: 4, MaxTurns: 8},
				Middle:   ScrollBlock{MinTokens: 2000, MaxTokens: 12000, MinTurns: 8, MaxTurns: 16},
			},
			Lore: ScrollLore{MaxTokens: 12000, MaxPercent: 25, CompressRate: 0.65},
		},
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
			return applyFallbacks(Defaults{App: fallbackApp, User: fallbackUser}), nil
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
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return Defaults{}, fmt.Errorf("parse: %w", err)
	}
	var d Defaults
	if err := json.Unmarshal(expanded, &d); err != nil {
		return Defaults{}, fmt.Errorf("parse: %w", err)
	}
	return applyFallbacks(d), nil
}

// EnsureUser applies the built-in fallbacks to a bare User block. Managers
// built without Load (tests, embedded wiring) use this instead of copying
// fallback prompt text into another package.
func EnsureUser(u User) User {
	return applyFallbacks(Defaults{User: u}).User
}

// EnsureScroll applies the built-in ScrollCache fallbacks to a bare block.
func EnsureScroll(s Scroll) Scroll {
	return applyFallbacks(Defaults{User: User{Scroll: s}}).User.Scroll
}

// MergeScroll overlays a stored profile object (user.config.scroll) over
// the base. Present non-zero values win; absent values inherit.
func MergeScroll(base Scroll, raw any) Scroll {
	if raw == nil {
		return base
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return base
	}
	var stored Scroll
	if err := json.Unmarshal(b, &stored); err != nil {
		return base
	}
	if stored.MinHistoryTurns > 0 {
		base.MinHistoryTurns = stored.MinHistoryTurns
	}
	if stored.TurnGrouping != "" {
		base.TurnGrouping = stored.TurnGrouping
	}
	if stored.PartyTurnGrouping != "" {
		base.PartyTurnGrouping = stored.PartyTurnGrouping
	}
	if stored.Cache.TTLSecs > 0 {
		base.Cache.TTLSecs = stored.Cache.TTLSecs
	}
	if stored.Cache.DeathSecs > 0 {
		base.Cache.DeathSecs = stored.Cache.DeathSecs
	}
	if stored.Cache.PreviousResponseID != "" {
		base.Cache.PreviousResponseID = stored.Cache.PreviousResponseID
	}
	if stored.Cache.PromptCacheKey != "" {
		base.Cache.PromptCacheKey = stored.Cache.PromptCacheKey
	}
	base.Blocks.Verbatim = mergeScrollBlock(base.Blocks.Verbatim, stored.Blocks.Verbatim)
	base.Blocks.Middle = mergeScrollBlock(base.Blocks.Middle, stored.Blocks.Middle)
	if stored.Lore.MaxTokens > 0 {
		base.Lore.MaxTokens = stored.Lore.MaxTokens
	}
	if stored.Lore.MaxPercent > 0 {
		base.Lore.MaxPercent = stored.Lore.MaxPercent
	}
	if stored.Lore.CompressRate > 0 {
		base.Lore.CompressRate = stored.Lore.CompressRate
	}
	return base
}

func mergeScrollBlock(base, stored ScrollBlock) ScrollBlock {
	if stored.MinTokens > 0 {
		base.MinTokens = stored.MinTokens
	}
	if stored.MaxTokens > 0 {
		base.MaxTokens = stored.MaxTokens
	}
	if stored.MinTurns > 0 {
		base.MinTurns = stored.MinTurns
	}
	if stored.MaxTurns > 0 {
		base.MaxTurns = stored.MaxTurns
	}
	return base
}

// DefaultCompression returns the built-in compression defaults. The shipped
// defaults.json is canonical; this keeps a bare binary (or a manager built in
// tests) usable without the template file.
func DefaultCompression() Compression {
	c := fallbackApp.Compression
	c.Server.ForceTokens = append([]string(nil), c.Server.ForceTokens...)
	return c
}

func applyFallbacks(d Defaults) Defaults {
	if d.App.Port == 0 {
		d.App.Port = fallbackApp.Port
	}
	if strings.TrimSpace(d.App.Listen) == "" {
		d.App.Listen = fallbackApp.Listen
	}
	if strings.TrimSpace(d.App.Companion.Listen) == "" {
		d.App.Companion.Listen = fallbackApp.Companion.Listen
	}
	if d.App.Companion.Port == 0 {
		d.App.Companion.Port = fallbackApp.Companion.Port
	}
	// An absent/partial compression block (no model) falls back wholesale;
	// the shipped file always carries the full block.
	if strings.TrimSpace(d.App.Compression.Model) == "" {
		d.App.Compression = DefaultCompression()
	} else {
		if len(d.App.Compression.Server.ForceTokens) == 0 {
			d.App.Compression.Server.ForceTokens = append([]string(nil), defaultForceTokens...)
		}
		if d.App.Compression.Server.TimeoutSecs <= 0 {
			d.App.Compression.Server.TimeoutSecs = fallbackApp.Compression.Server.TimeoutSecs
		}
		if d.App.Compression.Server.MaxPerScan <= 0 {
			d.App.Compression.Server.MaxPerScan = fallbackApp.Compression.Server.MaxPerScan
		}
	}
	if strings.TrimSpace(d.User.PartyGeneration.Single) == "" {
		d.User.PartyGeneration.Single = fallbackUser.PartyGeneration.Single
	}
	if strings.TrimSpace(d.User.PartyGeneration.Group) == "" {
		d.User.PartyGeneration.Group = fallbackUser.PartyGeneration.Group
	}
	if strings.TrimSpace(d.User.PartyGeneration.PostInstruct) == "" {
		d.User.PartyGeneration.PostInstruct = fallbackUser.PartyGeneration.PostInstruct
	}
	if len(d.User.UniverseGeneration.Party.Pacing.Select) == 0 {
		d.User.UniverseGeneration.Party.Pacing.Select = fallbackUser.UniverseGeneration.Party.Pacing.Select
	}
	if d.User.UniverseGeneration.Party.Pacing.Index < 0 {
		d.User.UniverseGeneration.Party.Pacing.Index = 0
	}
	if strings.TrimSpace(d.User.UniverseGeneration.Party.PostInstruct) == "" {
		d.User.UniverseGeneration.Party.PostInstruct = fallbackUser.UniverseGeneration.Party.PostInstruct
	}
	if strings.TrimSpace(d.User.UniverseGeneration.Party.FinalInstruct) == "" {
		d.User.UniverseGeneration.Party.FinalInstruct = fallbackUser.UniverseGeneration.Party.FinalInstruct
	}
	// The user final instruction is intentionally not backfilled: an
	// explicit empty value disables the <preplan> anchor.
	if d.User.Scroll.MinHistoryTurns <= 0 {
		d.User.Scroll.MinHistoryTurns = fallbackUser.Scroll.MinHistoryTurns
	}
	if d.User.Scroll.TurnGrouping == "" {
		d.User.Scroll.TurnGrouping = fallbackUser.Scroll.TurnGrouping
	}
	if d.User.Scroll.PartyTurnGrouping == "" {
		d.User.Scroll.PartyTurnGrouping = fallbackUser.Scroll.PartyTurnGrouping
	}
	if d.User.Scroll.Cache.TTLSecs <= 0 {
		d.User.Scroll.Cache.TTLSecs = fallbackUser.Scroll.Cache.TTLSecs
	}
	if d.User.Scroll.Cache.DeathSecs <= 0 {
		d.User.Scroll.Cache.DeathSecs = fallbackUser.Scroll.Cache.DeathSecs
	}
	if d.User.Scroll.Cache.PreviousResponseID == "" {
		d.User.Scroll.Cache.PreviousResponseID = fallbackUser.Scroll.Cache.PreviousResponseID
	}
	if d.User.Scroll.Cache.PromptCacheKey == "" {
		d.User.Scroll.Cache.PromptCacheKey = fallbackUser.Scroll.Cache.PromptCacheKey
	}
	if d.User.Scroll.Blocks.Verbatim.MaxTokens <= 0 {
		d.User.Scroll.Blocks.Verbatim = fallbackUser.Scroll.Blocks.Verbatim
	}
	if d.User.Scroll.Blocks.Middle.MaxTokens <= 0 {
		d.User.Scroll.Blocks.Middle = fallbackUser.Scroll.Blocks.Middle
	}
	if d.User.Scroll.Lore.MaxTokens <= 0 && d.User.Scroll.Lore.MaxPercent <= 0 {
		d.User.Scroll.Lore = fallbackUser.Scroll.Lore
	}
	if d.User.Scroll.Lore.CompressRate <= 0 {
		d.User.Scroll.Lore.CompressRate = fallbackUser.Scroll.Lore.CompressRate
	}
	return d
}
