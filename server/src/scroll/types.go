package scroll

// Engine tunables (spec §2 defaults).
const (
	// DefaultRebuildTurns is RB ("Rebuild config with default
	// optimized 16").
	DefaultRebuildTurns = 16
	// DefaultMaxWindow is the target envelope ceiling.
	DefaultMaxWindow = 48000
	// DefaultMinWindow is the target fill after instructions.
	DefaultMinWindow = 24000
	// sessionGapSeconds is the same-session window (5 minutes
	// including session_keepalive).
	sessionGapSeconds int64 = 300
)

// ChangeKind describes what chat persisted.
type ChangeKind string

const (
	ChangeAppended  ChangeKind = "appended"
	ChangeEdited    ChangeKind = "edited"
	ChangeDeleted   ChangeKind = "deleted"
	ChangeReordered ChangeKind = "reordered"
	ChangeLorebook  ChangeKind = "lorebook"
	ChangeSettings  ChangeKind = "settings"
	ChangeParty     ChangeKind = "party"
	// ChangeState reports a chat-state note edit. Notes are cheap to
	// re-render, so only a static-placement change forces a rebuild.
	ChangeState ChangeKind = "state"
)

// ChangeAction describes the lorebook mutation (ChangeLorebook only).
type ChangeAction string

const (
	LorebookAdded   ChangeAction = "added"
	LorebookUpdated ChangeAction = "updated"
	LorebookDeleted ChangeAction = "deleted"
	// LorebookCompressed replaces the baked rendering text and forces a
	// rebuild instead of appending an update directive.
	LorebookCompressed ChangeAction = "compressed"
)

// Change is chat's update notification to the scroll engine.
// OldestTouched is the lowest chatlog id affected by the mutation
// (0 = append-only / no known boundary). RefID identifies the mutated
// row for row-scoped kinds (lorebook entry id). Chat writes the rows;
// the engine decides what the change means for the window.
type Change struct {
	OldestTouched int64        `json:"oldest_touched"`
	Kind          ChangeKind   `json:"kind"`
	RefID         int64        `json:"ref_id,omitempty"`
	Action        ChangeAction `json:"action,omitempty"`
}
