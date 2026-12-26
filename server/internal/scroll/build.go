package scroll

// BuildReason says why a prompt was built again instead of extended.
type BuildReason string

const (
	BuildNew      BuildReason = "new"      // no earlier prompt in memory: first turn, app restart, other model
	BuildExpired  BuildReason = "expired"  // the cache lifetime ran out
	BuildHistory  BuildReason = "history"  // older turns were edited, deleted, or moved
	BuildSummary  BuildReason = "summary"  // a summary or shortened text in use was replaced
	BuildLore     BuildReason = "lore"     // lore already sent was switched off or deleted
	BuildSettings BuildReason = "settings" // settings, instructions, cast, or connection changed
	BuildInterval BuildReason = "interval" // the planned number of turns has passed
	BuildRoom     BuildReason = "room"     // the next turn no longer fit; the normal end of a run of appends
)

// PromptBuild describes how one sent prompt came about. The sizes are those of
// the finished prompt.
type PromptBuild struct {
	Rebuilt bool        `json:"rebuilt"`
	Reason  BuildReason `json:"reason,omitempty"`
	// BuildMs is the time the engine took to put the prompt together.
	BuildMs float64 `json:"build_ms"`
	// ContextSize is the context size in force, ContextLimit the most the model
	// takes (0 = not known).
	ContextSize  int `json:"context_size"`
	ContextLimit int `json:"context_limit,omitempty"`
	Instructions int `json:"instructions"`
	Lore         int `json:"lore"`
}

// markStale makes the next pull rebuild. The first reason stands until then.
func (e *entryState) markStale(reason BuildReason) {
	e.dirty = true
	if e.staleReason == "" {
		e.staleReason = reason
	}
}
