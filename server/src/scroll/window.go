package scroll

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"

	"chronicles-decree/server/src/promptscope"
)

// MainKind selects how a pull treats the newest message.
type MainKind int

const (
	// MainContinue keeps every row and appends an optional directive after
	// the tail. It is the zero value: a pull with no new message (preview,
	// party, image, a client asking for the window) continues from the tail
	// and strips nothing.
	MainContinue MainKind = iota
	// MainText is a new user message that has no committed row yet. History
	// is every row; the text is charged as the current turn.
	MainText
	// MainTurnRefs names committed rows that are the main message. The
	// referenced rows and everything ordered after them are stripped from
	// history.
	MainTurnRefs
)

// Main is a pull's newest message: text that is not a row yet, a reference to
// committed rows, or a continuation directive.
type Main struct {
	Kind    MainKind
	Text    string
	TurnIDs []int64
}

// Key is the main-identity hash that gates previous_response_id reuse. It
// never feeds the prefix hash: the prefix stays static+scroll so provider KV
// reuse survives a new message.
func (m Main) Key() string {
	h := sha256.New()
	h.Write([]byte(strconv.Itoa(int(m.Kind))))
	h.Write([]byte{0})
	h.Write([]byte(m.Text))
	h.Write([]byte{0})
	for _, id := range m.TurnIDs {
		h.Write([]byte(strconv.FormatInt(id, 10)))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// sameRefs reports whether two mains select the same committed rows. Text is
// excluded: a text change re-composes without a rebuild.
func (m Main) sameRefs(other Main) bool {
	if m.Kind != other.Kind || len(m.TurnIDs) != len(other.TurnIDs) {
		return false
	}
	for i := range m.TurnIDs {
		if m.TurnIDs[i] != other.TurnIDs[i] {
			return false
		}
	}
	return true
}

// Window selects one Scroll payload: which provider identity, which
// generation surface, which allocator grouping, and which main message. It
// replaces the old ContextWindowFor/ContextWindowParty variants.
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
	// Main carries the newest message. The zero value continues from the
	// tail; see MainKind.
	Main Main `json:"main,omitempty"`
}
