// Turn metadata shared by committed chatlog rows and pending swipe drafts.
package storage

import (
	"encoding/json"
	"strings"
)

// TurnMeta records message ownership and the reply target for one turn or
// pending variant group. Unknown future fields can ride in Extra.
type TurnMeta struct {
	GroupID          string         `json:"group_id,omitempty"`
	Slot             string         `json:"slot,omitempty"`
	Phase            string         `json:"phase,omitempty"`
	GroupMode        string         `json:"group_mode,omitempty"`
	OwnerKind        string         `json:"owner_kind,omitempty"`
	OwnerMember      int64          `json:"owner_member,omitempty"`
	TargetKind       string         `json:"target_kind,omitempty"`
	TargetMember     int64          `json:"target_member,omitempty"`
	TargetMembers    []int64        `json:"target_members,omitempty"`
	ReplyToTurnID    int64          `json:"reply_to_turn_id,omitempty"`
	ReplyToTurnIDs   []int64        `json:"reply_to_turn_ids,omitempty"`
	ReplyToDraftKeys []string       `json:"reply_to_draft_keys,omitempty"`
	AnchorTurnID     int64          `json:"anchor_turn_id,omitempty"`
	Source           string         `json:"source,omitempty"`
	System           bool           `json:"system,omitempty"`
	Extra            map[string]any `json:"extra,omitempty"`
}

// DecodeTurnMeta parses a stored JSON blob; invalid content yields an
// empty metadata value so legacy rows remain readable.
func DecodeTurnMeta(raw string) TurnMeta {
	if strings.TrimSpace(raw) == "" {
		return TurnMeta{}
	}
	var m TurnMeta
	if json.Unmarshal([]byte(raw), &m) != nil {
		return TurnMeta{}
	}
	return m
}

// EncodeTurnMeta serializes metadata for SQLite.
func EncodeTurnMeta(m TurnMeta) string {
	b, err := json.Marshal(m)
	if err != nil {
		return "{}"
	}
	return string(b)
}
