package defaults

// ProfileSeeds is the shipped seed catalog for the numeric/operational
// profile families. Each family is materialized into user.config.<family>
// when a profile is created and re-applied by a scoped reimport.
//
// Prompt text and guides stay in User: they are seeded through the profile
// prompt snapshot, not this block. This block exists so the values that used
// to be Go constants in chat/ (party structure, image numbers, history
// windows, generation queue) have a real file origin and can be diffed,
// reset, and reimported like any other seed.
type ProfileSeeds struct {
	Party      PartySeed      `json:"party,omitempty"`
	Image      ImageSeed      `json:"image,omitempty"`
	History    HistorySeed    `json:"history,omitempty"`
	Generation GenerationSeed `json:"generation,omitempty"`
}

// PartySeed is the structural party baseline (user.config.party). It never
// carries prompt text, connection ids, or per-chat values.
type PartySeed struct {
	Enabled          bool   `json:"enabled"`
	PartyResponse    string `json:"party_response"`
	UniverseResponse string `json:"universe_response"`
	Sort             string `json:"sort"`
	GroupConnection  string `json:"group_connection"`
	ChainLimit       int    `json:"chain_limit"`
	Display          string `json:"display"`
}

// ImageSeed is the numeric image baseline (user.config.image). Prompt text
// lives in User.Image.
type ImageSeed struct {
	Focus     string  `json:"focus"`
	MaxTokens int     `json:"max_tokens"`
	MaxTurns  int     `json:"max_turns"`
	Width     int     `json:"image_width"`
	Height    int     `json:"image_height"`
	Steps     int     `json:"image_steps"`
	CFG       float64 `json:"image_cfg"`
}

// HistorySeed is the history pull baseline (user.config.history).
type HistorySeed struct {
	MainTurns     int    `json:"main_turns"`
	OlderTurns    int    `json:"older_turns"`
	MainImages    int    `json:"main_images"`
	OlderImages   int    `json:"older_images"`
	DefaultFilter string `json:"default_filter"`
}

// GenerationSeed is the job queue/adaptive-pool baseline
// (user.config.generation).
type GenerationSeed struct {
	GlobalQueueMax  int          `json:"global_queue_max"`
	PerChatQueueMax int          `json:"per_chat_queue_max"`
	Adaptive        AdaptiveSeed `json:"adaptive"`
}

// AdaptiveSeed is the adaptive-pool baseline under user.config.generation.
type AdaptiveSeed struct {
	Enabled             bool `json:"enabled"`
	MinConcurrency      int  `json:"min_concurrency"`
	PoolMax             int  `json:"pool_max"`
	IncrementTimerSecs  int  `json:"increment_timer_secs"`
	InitialCooldownSecs int  `json:"initial_cooldown_secs"`
	MaxCooldownSecs     int  `json:"max_cooldown_secs"`
	MaxRetryWaitSecs    int  `json:"max_retry_wait_secs"`
	MaxAttempts         int  `json:"max_attempts"`
}

// HasAny reports whether the catalog carries at least one family. A missing
// shipped catalog is a startup error, so this distinguishes "not shipped"
// from a legitimately empty family.
func (p ProfileSeeds) HasAny() bool {
	return p.Party.ChainLimit != 0 || p.Image.Width != 0 || p.Image.Height != 0 ||
		p.History.MainTurns != 0 || p.Generation.GlobalQueueMax != 0
}
