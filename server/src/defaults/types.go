package defaults

import (
	"strings"

	"chronicles-decree/server/src/regex"
)

// Companion configures the Python LLMLingua-2 companion process.
type Companion struct {
	AutoLaunch bool   `json:"autolaunch"`
	Listen     string `json:"listen,omitempty"`
	Port       int    `json:"port,omitempty"`
	// Python overrides interpreter discovery (optional).
	Python string `json:"python"`
	// Venv points at a venv directory when it lives outside the companion dir
	// (for example a read-only install or a custom -companion-venv path).
	Venv string `json:"venv"`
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
// server sidecar. The browser knobs materialize into user.config.compressor at
// profile creation; the server block stays application config.
type Compression struct {
	Enabled      bool              `json:"enabled"`
	Profile      string            `json:"profile,omitempty"` // off | light | balanced | strong | custom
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
	Starter     Starter     `json:"starter,omitempty"`
	SQLite      SQLite      `json:"sqlite,omitempty"`
	Spaces      Spaces      `json:"spaces,omitempty"`
	Debug       Debug       `json:"debug,omitempty"`
	Companion   Companion   `json:"companion,omitempty"`
	Compression Compression `json:"compression,omitempty"`
}

// Starter is the shipped first-load selection: content names the startup
// picker preselects. Names match a card's name or display name,
// case-insensitively; an empty list selects nothing (never everything).
// This is application policy, not a profile seed.
type Starter struct {
	Universes  []string `json:"universes,omitempty"`
	Characters []string `json:"characters,omitempty"`
}

// Includes reports whether a shipped item is in the starter set.
func (s Starter) Includes(universes bool, name, display string) bool {
	list := s.Universes
	if !universes {
		list = s.Characters
	}
	for _, want := range list {
		want = strings.TrimSpace(want)
		if want == "" {
			continue
		}
		if strings.EqualFold(want, strings.TrimSpace(name)) ||
			strings.EqualFold(want, strings.TrimSpace(display)) {
			return true
		}
	}
	return false
}

// Debug holds development-only switches. None of them belong in a release
// configuration; each one is destructive or bypasses a production rule.
type Debug struct {
	// ResetPreAuth deletes <data> when a pre-auth App_Core.db (a system DB
	// with no users table) is found. There is no migration path for
	// pre-auth data; with this disabled, startup refuses to continue
	// instead of deleting anything.
	//
	// TODO(release): set app.debug.reset_pre_auth=false in
	// defaults/configs/app.json before the first non-dev release.
	ResetPreAuth bool `json:"reset_pre_auth"`
}

// SQLite holds the handful of app-wide database settings. Everything else
// that shapes prompts or profile content belongs to the profile.
type SQLite struct {
	// Synchronous is full | normal | off (default normal). NORMAL lets a
	// few seconds of unflushed writes be lost on a hard crash in exchange
	// for much cheaper commits.
	Synchronous string `json:"synchronous,omitempty"`
	// BusyTimeoutMS waits for a competing writer (default 5000).
	BusyTimeoutMS int `json:"busy_timeout_ms,omitempty"`
	// CacheSizeKiB is the per-connection page cache in KiB (default 8000).
	CacheSizeKiB int `json:"cache_size_kib,omitempty"`
	// TempStore is memory | file (default memory).
	TempStore string `json:"temp_store,omitempty"`
	// MmapSizeMB maps a DB prefix into memory (default 16; negative disables).
	MmapSizeMB int `json:"mmap_size_mb,omitempty"`
}

// Spaces controls profile-space lifecycle.
type Spaces struct {
	// IdleMinutes closes a profile (and checkpoints its DBs) after this many
	// idle minutes; 0 disables the reaper.
	IdleMinutes int `json:"idle_minutes,omitempty"`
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

// PartyGeneration holds the party-generation instruction text. The shipped
// defaults are the base; a materialized profile value replaces it, and chat
// overrides append to that value.
// The sticky variants replace the top instruction when trigger_mode=sticky.
// PostInstructPiggyback reinforces the response format when a piggyback call
// reuses the universe cache prefix (the top instruction is not at the top).
type PartyGeneration struct {
	Single                string `json:"single,omitempty"`
	SingleSticky          string `json:"single_sticky,omitempty"`
	Group                 string `json:"group,omitempty"`
	GroupSticky           string `json:"group_sticky,omitempty"`
	PostInstruct          string `json:"post_instruct,omitempty"`
	PostInstructPiggyback string `json:"post_instruct_piggyback,omitempty"`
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

// LoreBudget is the profile-wide lore allocation: the ceiling, the transient
// share, and the living-append cap. It is stored under user.config.scroll.lore.
type LoreBudget struct {
	Tokens           int  `json:"tokens,omitempty"`
	Percent          int  `json:"percent,omitempty"`
	TransientPercent int  `json:"transient_percent,omitempty"`
	AppendTokens     int  `json:"append_tokens,omitempty"`
	AppendPercent    int  `json:"append_percent,omitempty"`
	AllowOverage     bool `json:"allow_overage,omitempty"`
}

// Scroll holds the profile-level Scroll settings: grouping and the lore budget.
// Budget and cache lifecycle belong to a connection (ConnectionScroll).
type Scroll struct {
	TurnGrouping      string     `json:"turn_grouping,omitempty"`
	PartyTurnGrouping string     `json:"party_turn_grouping,omitempty"`
	Lore              LoreBudget `json:"lore,omitempty"`
}

// ConnectionBudget is the connection-owned Scroll budget: mode, preset, rebuild
// cadence, protected-block reserves, shares, and the formula ramp bounds.
type ConnectionBudget struct {
	Mode               string       `json:"mode,omitempty"`          // simple | advanced
	Preset             string       `json:"preset,omitempty"`        // balanced | traditional
	RebuildTurns       int          `json:"rebuild_turns,omitempty"` // 0 = auto (MCW/4000)
	CurrentTurnTokens  int          `json:"current_turn_tokens,omitempty"`
	CurrentTurnPercent int          `json:"current_turn_percent,omitempty"`
	RecentRounds       int          `json:"recent_rounds,omitempty"`
	Shares             BudgetShares `json:"shares,omitempty"`
	RampMin            int          `json:"ramp_min,omitempty"`
	RampMax            int          `json:"ramp_max,omitempty"`
}

// ConnectionScroll is the connection-owned Scroll block: budget plus cache
// lifecycle. A nil ConnectionConfig.Scroll means "use the shipped block".
type ConnectionScroll struct {
	Budget ConnectionBudget `json:"budget,omitempty"`
	Cache  ScrollCache      `json:"cache,omitempty"`
}

// ConnectionDefaults groups the shipped connection-owned blocks.
type ConnectionDefaults struct {
	Scroll ConnectionScroll `json:"scroll,omitempty"`
}

// BudgetShares are Advanced-mode AT shares. A nil pointer means "use the
// formula"; a non-nil 0 disables the bucket.
type BudgetShares struct {
	Verbatim    *float64 `json:"verbatim,omitempty"`
	Compression *float64 `json:"compression,omitempty"`
	Reserved    *float64 `json:"reserved,omitempty"`
	Summary     *float64 `json:"summary,omitempty"`
}

// Budget carries the Simple/Advanced budget configuration. Empty/zero values
// fall back to the shipped formula; a chat override supplies the effective
// max context window separately.
type Budget struct {
	Mode                 string       `json:"mode,omitempty"`          // simple | advanced
	Preset               string       `json:"preset,omitempty"`        // balanced | traditional
	Compression          string       `json:"compression,omitempty"`   // planner profile: off | light | balanced | strong | custom
	RebuildTurns         int          `json:"rebuild_turns,omitempty"` // 0 = auto (MCW/4000)
	CurrentTurnTokens    int          `json:"current_turn_tokens,omitempty"`
	CurrentTurnPercent   int          `json:"current_turn_percent,omitempty"`
	RecentRounds         int          `json:"recent_rounds,omitempty"`
	LoreTokens           int          `json:"lore_tokens,omitempty"`
	LorePercent          int          `json:"lore_percent,omitempty"`
	LoreTransientPercent int          `json:"lore_transient_percent,omitempty"`
	LoreAppendTokens     int          `json:"lore_append_tokens,omitempty"`
	LoreAppendPercent    int          `json:"lore_append_percent,omitempty"`
	AllowLoreOverage     bool         `json:"allow_lore_overage,omitempty"`
	Shares               BudgetShares `json:"shares,omitempty"`
	RampMin              int          `json:"ramp_min,omitempty"`
	RampMax              int          `json:"ramp_max,omitempty"`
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
// defaults. A materialized profile value replaces these strings; chat layers
// then append to the profile value. Universe and character cards never
// contribute party prompt text.
type User struct {
	InstructGrouping InstructGrouping `json:"instruct_grouping,omitempty"`

	// PartyPrefix/PartySuffix wrap each party-authored history post in
	// multi-party prompts. {{self}} expands to that post's owner.
	PartyPrefix string `json:"party_prefix,omitempty"`
	PartySuffix string `json:"party_suffix,omitempty"`

	// PartyGeneration / UniverseGeneration carry the base generation
	// prompts. A materialized profile value replaces the base; chat overrides
	// append (or replace for wrappers). Universe and character cards never
	// contribute party prompt text.
	PartyGeneration    PartyGeneration    `json:"party_generation,omitempty"`
	UniverseGeneration UniverseGeneration `json:"universe_generation,omitempty"`

	// Scroll holds the ScrollCache defaults (global floor, grouping, TTLs).
	Scroll Scroll `json:"scroll,omitempty"`

	// Image holds the default prompt-generation instructions. The
	// text-generation pre/post wrappers surround the model call that
	// writes the image description; Prompt is the template applied to that
	// description before the image driver runs ({{prompt}} = description).
	Image ImageDefaults `json:"image,omitempty"`

	// Guided is the guided card-generation prompt set: the design brief,
	// the exact JSON schema, and the user-message wrapper for universe and
	// character drafts (reviewed in the editor, never auto-saved).
	Guided GuidedDefaults `json:"guided,omitempty"`

	// Promptbook is the shipped promptbook preset list. A space seeds these
	// once into the profile promptbook (marker in user.config) so they are
	// optional entries the user can attach to any chat; deleting one is not
	// undone on the next open.
	Promptbook []PromptbookPreset `json:"promptbook,omitempty"`

	// Regex is the shipped profile rule seed. A space seeds it into
	// user.config.regex when that key is absent, so the default image
	// trigger is visible and editable in Settings → Regex (cards add
	// their own rules through their `regex` field).
	Regex regex.RuleSet `json:"regex,omitempty"`

	// DB is the optional <db> command-block instruction. It is contributed
	// only when a chat enables the `actions.db` toggle.
	DB string `json:"db,omitempty"`
}

// PromptbookPreset is one shipped promptbook entry.
type PromptbookPreset struct {
	Name      string   `json:"name"`
	Note      string   `json:"note,omitempty"`
	Text      string   `json:"text"`
	Placement string   `json:"placement,omitempty"`
	Scope     []string `json:"scope,omitempty"`
	CreatedBy string   `json:"created_by,omitempty"`
	Version   string   `json:"version,omitempty"`
	// DefaultRef attaches the seeded entry to the profile's default
	// promptbook refs (Settings -> Profile can turn it off later).
	DefaultRef bool `json:"default_ref,omitempty"`
}

// GuidedDefaults is the shipped guided draft-generation text.
type GuidedDefaults struct {
	Universe  GuidedPrompt `json:"universe,omitempty"`
	Character GuidedPrompt `json:"character,omitempty"`
	Scenario  GuidedPrompt `json:"scenario,omitempty"`
	Greeting  GuidedPrompt `json:"greeting,omitempty"`
}

// GuidedPrompt is one guided-generation surface.
//
// Template is the profile-editable instruction document rendered by
// texttemplate ({{NAME}}, {{IF FLAG:...}}, {{IF UR:...}}). A template scope
// keeps its JSON schema separate so it can change without touching the
// template. Character still uses the older System/Schema/User split.
type GuidedPrompt struct {
	// Template is the full prompt document, loaded from guided_<scope>.txt.
	Template string `json:"template,omitempty"`
	// System is the role, design purpose, and behavioral rules.
	System string `json:"system,omitempty"`
	// Schema is the exact output shape the model must return.
	Schema string `json:"schema,omitempty"`
	// User wraps the user's brief; {{input}} is replaced with that brief.
	User string `json:"user,omitempty"`
}

// ImageDefaults is the shipped image-prompt-generation text.
type ImageDefaults struct {
	// TextgenPre is the system instruction for the model that writes the
	// image description from the scene.
	TextgenPre string `json:"textgen_pre,omitempty"`
	// TextgenPost is the format tail after the focus instruction.
	TextgenPost string `json:"textgen_post,omitempty"`
	// FocusInstructions holds one focus instruction per focus type
	// (free|blank|env|user|npc|active). "blank" is intentionally empty.
	FocusInstructions map[string]string `json:"focus_instructions,omitempty"`
	// Prompt is the image prompt template. {{prompt}} is replaced with the
	// generated description; a template without it is used as a prefix.
	Prompt string `json:"prompt,omitempty"`
	// Negative is the optional negative prompt template. {{prompt}} also
	// resolves there when present.
	Negative string `json:"negative,omitempty"`
}

// Defaults is the whole file.
type Defaults struct {
	App        App                `json:"app"`
	Connection ConnectionDefaults `json:"connection,omitempty"`
	User       User               `json:"user"`
	// Profile is the numeric/operational seed catalog materialized into
	// user.config (see ProfileSeeds). Prompt text stays in User.
	Profile ProfileSeeds `json:"profile,omitempty"`
	// Sources is loader metadata, not a config value: it records the file
	// that last set each config group (dotted path -> defines|configs|override
	// file). GET /defaults exposes it so the UI can label fields.
	Sources map[string]string `json:"sources,omitempty"`
}
