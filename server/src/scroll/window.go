package scroll

import "chronicles-decree/server/src/promptscope"

// Window selects one Scroll payload: which provider identity, which
// generation surface, and which allocator grouping. It replaces the old
// ContextWindowFor/ContextWindowParty variants.
type Window struct {
	// ConnID is the connection row id; 0 means the chat's active connection.
	ConnID int64 `json:"conn_id,omitempty"`
	// Surface selects the audience-specific static/post blocks. Empty means
	// promptscope.User.
	Surface promptscope.Surface `json:"surface,omitempty"`
	// Grouping is empty for the chat default or GroupPartyRows for the short
	// formats; the short request resolves through scroll.party_turn_grouping.
	Grouping string `json:"grouping,omitempty"`
	// Profile names the engine-built request shape. Empty is the plain
	// surface payload (never a specialized shape).
	Profile ProfileKind `json:"profile,omitempty"`
}
