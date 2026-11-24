package defaults

import (
	"encoding/json"
	"strings"
)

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
	if stored.Lore.MaxTokens > 0 {
		base.Lore.MaxTokens = stored.Lore.MaxTokens
	}
	if stored.Lore.MaxPercent > 0 {
		base.Lore.MaxPercent = stored.Lore.MaxPercent
	}
	if stored.Lore.CompressRate > 0 {
		base.Lore.CompressRate = stored.Lore.CompressRate
	}
	// A stored budget with an explicit mode is the new-style, sparse shape
	// written by Settings → Scroll: only overridden fields are present. Fields
	// present in the block win (including an explicit 0 where 0 is meaningful:
	// the lore sides, overage, and the rebuild-turn override); absent fields
	// inherit the merged base, so shipped/deployment defaults survive a mode
	// change instead of being replaced by the built-in fallbacks.
	if stored.Budget.Mode != "" {
		merged := MergeBudget(EnsureBudget(base.Budget), stored.Budget)
		present := budgetFieldPresence(b)
		applyLiteral := func(key string, apply func()) {
			if present[key] {
				apply()
			}
		}
		applyLiteral("lore_tokens", func() { merged.LoreTokens = stored.Budget.LoreTokens })
		applyLiteral("lore_percent", func() { merged.LorePercent = stored.Budget.LorePercent })
		applyLiteral("lore_append_tokens", func() { merged.LoreAppendTokens = stored.Budget.LoreAppendTokens })
		applyLiteral("lore_append_percent", func() { merged.LoreAppendPercent = stored.Budget.LoreAppendPercent })
		applyLiteral("allow_lore_overage", func() { merged.AllowLoreOverage = stored.Budget.AllowLoreOverage })
		applyLiteral("rebuild_turns", func() { merged.RebuildTurns = stored.Budget.RebuildTurns })
		base.Budget = merged
		return base
	}
	// Pre-budget profiles stored lore caps under scroll.lore; carry them into
	// the budget when the new fields are absent.
	if (stored.Lore.MaxTokens > 0 || stored.Lore.MaxPercent > 0) &&
		stored.Budget.LoreTokens == 0 && stored.Budget.LorePercent == 0 {
		base.Budget.LoreTokens = stored.Lore.MaxTokens
		base.Budget.LorePercent = stored.Lore.MaxPercent
	}
	base.Budget = MergeBudget(base.Budget, stored.Budget)
	return base
}

// budgetFieldPresence reports which keys the stored budget object actually
// contains. The sparse profile shape cannot distinguish an explicit zero from
// an omitted field after decoding into a struct, so the raw JSON is consulted.
func budgetFieldPresence(raw []byte) map[string]bool {
	var scroll map[string]json.RawMessage
	if err := json.Unmarshal(raw, &scroll); err != nil {
		return nil
	}
	budget, ok := scroll["budget"]
	if !ok {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(budget, &fields); err != nil {
		return nil
	}
	out := make(map[string]bool, len(fields))
	for key := range fields {
		out[key] = true
	}
	return out
}

// DefaultCompression returns the built-in compression defaults. The shipped
// The shipped defaults are canonical; this keeps a bare binary (or a manager built in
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
	if d.App.SQLite.BusyTimeoutMS <= 0 {
		d.App.SQLite.BusyTimeoutMS = fallbackApp.SQLite.BusyTimeoutMS
	}
	if d.App.SQLite.CacheSizeKiB <= 0 {
		d.App.SQLite.CacheSizeKiB = fallbackApp.SQLite.CacheSizeKiB
	}
	if strings.TrimSpace(d.App.SQLite.TempStore) == "" {
		d.App.SQLite.TempStore = fallbackApp.SQLite.TempStore
	}
	if d.App.SQLite.MmapSizeMB == 0 {
		d.App.SQLite.MmapSizeMB = fallbackApp.SQLite.MmapSizeMB
	}
	// app.spaces.idle_minutes: 0 disables the profile reaper; a missing key
	// keeps the shipped 30 because the merge starts from the shipped config.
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
	if strings.TrimSpace(d.User.PartyGeneration.SingleSticky) == "" {
		d.User.PartyGeneration.SingleSticky = fallbackUser.PartyGeneration.SingleSticky
	}
	if strings.TrimSpace(d.User.PartyGeneration.Group) == "" {
		d.User.PartyGeneration.Group = fallbackUser.PartyGeneration.Group
	}
	if strings.TrimSpace(d.User.PartyGeneration.GroupSticky) == "" {
		d.User.PartyGeneration.GroupSticky = fallbackUser.PartyGeneration.GroupSticky
	}
	if strings.TrimSpace(d.User.PartyGeneration.PostInstruct) == "" {
		d.User.PartyGeneration.PostInstruct = fallbackUser.PartyGeneration.PostInstruct
	}
	if strings.TrimSpace(d.User.PartyGeneration.PostInstructPiggyback) == "" {
		d.User.PartyGeneration.PostInstructPiggyback = fallbackUser.PartyGeneration.PostInstructPiggyback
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
	// Image prompt generation: a blank field means "use the shipped text".
	if strings.TrimSpace(d.User.Image.TextgenPre) == "" {
		d.User.Image.TextgenPre = fallbackUser.Image.TextgenPre
	}
	if strings.TrimSpace(d.User.Image.TextgenPost) == "" {
		d.User.Image.TextgenPost = fallbackUser.Image.TextgenPost
	}
	// Focus instructions are keyed by type; a missing key inherits, while an
	// explicitly empty value (for example "blank") stays empty.
	if d.User.Image.FocusInstructions == nil {
		d.User.Image.FocusInstructions = map[string]string{}
	}
	for focus, instruction := range fallbackUser.Image.FocusInstructions {
		if _, ok := d.User.Image.FocusInstructions[focus]; !ok {
			d.User.Image.FocusInstructions[focus] = instruction
		}
	}
	if strings.TrimSpace(d.User.Image.Prompt) == "" {
		d.User.Image.Prompt = fallbackUser.Image.Prompt
	}
	// Guided card generation: a blank surface means "use the shipped text".
	if strings.TrimSpace(d.User.Guided.Universe.System) == "" {
		d.User.Guided.Universe.System = fallbackUser.Guided.Universe.System
	}
	if strings.TrimSpace(d.User.Guided.Universe.Schema) == "" {
		d.User.Guided.Universe.Schema = fallbackUser.Guided.Universe.Schema
	}
	if strings.TrimSpace(d.User.Guided.Universe.User) == "" {
		d.User.Guided.Universe.User = fallbackUser.Guided.Universe.User
	}
	if strings.TrimSpace(d.User.Guided.Character.System) == "" {
		d.User.Guided.Character.System = fallbackUser.Guided.Character.System
	}
	if strings.TrimSpace(d.User.Guided.Character.Schema) == "" {
		d.User.Guided.Character.Schema = fallbackUser.Guided.Character.Schema
	}
	if strings.TrimSpace(d.User.Guided.Character.User) == "" {
		d.User.Guided.Character.User = fallbackUser.Guided.Character.User
	}
	if strings.TrimSpace(d.User.Guided.Scenario.System) == "" {
		d.User.Guided.Scenario.System = fallbackUser.Guided.Scenario.System
	}
	if strings.TrimSpace(d.User.Guided.Scenario.Schema) == "" {
		d.User.Guided.Scenario.Schema = fallbackUser.Guided.Scenario.Schema
	}
	if strings.TrimSpace(d.User.Guided.Scenario.User) == "" {
		d.User.Guided.Scenario.User = fallbackUser.Guided.Scenario.User
	}
	// The user final instruction is intentionally not backfilled: an
	// explicit empty value disables the <preplan> anchor.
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
	if d.User.Scroll.Lore.MaxTokens <= 0 && d.User.Scroll.Lore.MaxPercent <= 0 {
		d.User.Scroll.Lore = fallbackUser.Scroll.Lore
	}
	if d.User.Scroll.Lore.CompressRate <= 0 {
		d.User.Scroll.Lore.CompressRate = fallbackUser.Scroll.Lore.CompressRate
	}
	d.User.Scroll.Budget = EnsureBudget(d.User.Scroll.Budget)
	return d
}

// EnsureBudget applies the shipped budget defaults to a bare block.
func EnsureBudget(b Budget) Budget {
	def := fallbackUser.Scroll.Budget
	if b.Mode == "" {
		b.Mode = def.Mode
	}
	if b.Preset == "" {
		b.Preset = def.Preset
	}
	if b.Compression == "" {
		b.Compression = def.Compression
	}
	if b.CurrentTurnPercent <= 0 && b.CurrentTurnTokens <= 0 {
		b.CurrentTurnPercent = def.CurrentTurnPercent
	}
	if b.RecentRounds <= 0 {
		b.RecentRounds = def.RecentRounds
	}
	if b.LorePercent <= 0 && b.LoreTokens <= 0 {
		b.LorePercent = def.LorePercent
	}
	if b.LoreTransientPercent <= 0 {
		b.LoreTransientPercent = def.LoreTransientPercent
	}
	if b.LoreAppendTokens <= 0 && b.LoreAppendPercent <= 0 {
		b.LoreAppendPercent = def.LoreAppendPercent
	}
	if b.RampMin <= 0 {
		b.RampMin = def.RampMin
	}
	if b.RampMax <= b.RampMin {
		b.RampMax = def.RampMax
	}
	return b
}

// MergeBudget overlays a stored budget over the base. Present strings,
// positive ints, and non-nil shares win; absent values inherit.
func MergeBudget(base, stored Budget) Budget {
	if stored.Mode != "" {
		base.Mode = stored.Mode
	}
	if stored.Preset != "" {
		base.Preset = stored.Preset
	}
	if stored.Compression != "" {
		base.Compression = stored.Compression
	}
	if stored.RebuildTurns > 0 {
		base.RebuildTurns = stored.RebuildTurns
	}
	if stored.CurrentTurnTokens > 0 {
		base.CurrentTurnTokens = stored.CurrentTurnTokens
	}
	if stored.CurrentTurnPercent > 0 {
		base.CurrentTurnPercent = stored.CurrentTurnPercent
	}
	if stored.RecentRounds > 0 {
		base.RecentRounds = stored.RecentRounds
	}
	if stored.LoreTokens > 0 {
		base.LoreTokens = stored.LoreTokens
	}
	if stored.LorePercent > 0 {
		base.LorePercent = stored.LorePercent
	}
	if stored.LoreTransientPercent > 0 {
		base.LoreTransientPercent = stored.LoreTransientPercent
	}
	if stored.LoreAppendTokens > 0 {
		base.LoreAppendTokens = stored.LoreAppendTokens
	}
	if stored.LoreAppendPercent > 0 {
		base.LoreAppendPercent = stored.LoreAppendPercent
	}
	if stored.AllowLoreOverage {
		base.AllowLoreOverage = true
	}
	if stored.RampMin > 0 {
		base.RampMin = stored.RampMin
	}
	if stored.RampMax > 0 {
		base.RampMax = stored.RampMax
	}
	if stored.Shares.Verbatim != nil {
		base.Shares.Verbatim = stored.Shares.Verbatim
	}
	if stored.Shares.Compression != nil {
		base.Shares.Compression = stored.Shares.Compression
	}
	if stored.Shares.Reserved != nil {
		base.Shares.Reserved = stored.Shares.Reserved
	}
	if stored.Shares.Summary != nil {
		base.Shares.Summary = stored.Shares.Summary
	}
	return base
}
