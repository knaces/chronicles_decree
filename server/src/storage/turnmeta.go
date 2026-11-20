// Turn metadata shared by committed chatlog rows and pending swipe drafts.
package storage

import (
	"encoding/json"
	"strings"
)

// TurnMeta records message ownership and the reply target for one turn or
// pending variant group. Unknown future fields can ride in Extra.
// PromptMeta records one provider generation. It rides on TurnMeta for
// committed turns and on each draft variant, so the inspector can show what
// was sent, how long it took, cache behavior, and whether the stored prompt
// still matches the current transcript.
type PromptMeta struct {
	// Token accounting. Usage-sourced values are exact; when the provider
	// reports nothing the chat layer falls back to the local tokenizer and
	// sets Source=estimate.
	PromptTokens        int `json:"prompt_tokens,omitempty"`
	CompletionTokens    int `json:"completion_tokens,omitempty"`
	TotalTokens         int `json:"total_tokens,omitempty"`
	CacheReadTokens     int `json:"cache_read_tokens,omitempty"`
	CacheCreationTokens int `json:"cache_creation_tokens,omitempty"`

	// Timing (milliseconds). GeneratedAt is the request start, FinishedAt the
	// final delta/response; TimeToGenerateMS covers the full call.
	TimeToGenerateMS int64 `json:"time_to_generate_ms,omitempty"`
	FirstTokenMS     int64 `json:"first_token_ms,omitempty"`
	GeneratedAt      int64 `json:"generated_at,omitempty"`
	FinishedAt       int64 `json:"finished_at,omitempty"`

	// Stale means the transcript changed after this prompt was sent (the turn
	// was edited, or an earlier turn was edited/deleted/reordered), so the
	// stored prompt metadata no longer describes the current context.
	Stale bool `json:"stale,omitempty"`

	Model        string `json:"model,omitempty"`
	ConnectionID int64  `json:"connection_id,omitempty"`
	// Source is "usage" when the provider reported tokens, "estimate"
	// when the local tokenizer filled them in.
	Source string `json:"source,omitempty"`

	// Request is the exact provider body when debug payload storage is on.
	// Auth headers are never included. RequestBytes is the serialized size;
	// RequestTruncated means the body exceeded the storage cap and was not
	// kept.
	Request          json.RawMessage `json:"request,omitempty"`
	RequestBytes     int             `json:"request_bytes,omitempty"`
	RequestTruncated bool            `json:"request_truncated,omitempty"`
}

type TurnMeta struct {
	GroupID          string   `json:"group_id,omitempty"`
	Slot             string   `json:"slot,omitempty"`
	Phase            string   `json:"phase,omitempty"`
	GroupMode        string   `json:"group_mode,omitempty"`
	OwnerKind        string   `json:"owner_kind,omitempty"`
	OwnerMember      int64    `json:"owner_member,omitempty"`
	TargetKind       string   `json:"target_kind,omitempty"`
	TargetMember     int64    `json:"target_member,omitempty"`
	TargetMembers    []int64  `json:"target_members,omitempty"`
	ReplyToTurnID    int64    `json:"reply_to_turn_id,omitempty"`
	ReplyToTurnIDs   []int64  `json:"reply_to_turn_ids,omitempty"`
	ReplyToDraftKeys []string `json:"reply_to_draft_keys,omitempty"`
	AnchorTurnID     int64    `json:"anchor_turn_id,omitempty"`
	// JobID is the generation job that produced this draft/turn, so a turn
	// can be followed into the debug capture and job views.
	JobID  string         `json:"job_id,omitempty"`
	Source string         `json:"source,omitempty"`
	System bool           `json:"system,omitempty"`
	Extra  map[string]any `json:"extra,omitempty"`
	Prompt *PromptMeta    `json:"prompt,omitempty"`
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

// RemapTurnMeta rewrites turn references through a source→new id map and
// drops reply-to-draft keys (drafts are never copied between chats).
// Unmapped references are cleared rather than left dangling.
func RemapTurnMeta(meta TurnMeta, idMap map[int64]int64) TurnMeta {
	if meta.ReplyToTurnID != 0 {
		if mapped, ok := idMap[meta.ReplyToTurnID]; ok {
			meta.ReplyToTurnID = mapped
		} else {
			meta.ReplyToTurnID = 0
		}
	}
	for i, id := range meta.ReplyToTurnIDs {
		if mapped, ok := idMap[id]; ok {
			meta.ReplyToTurnIDs[i] = mapped
		} else {
			meta.ReplyToTurnIDs[i] = 0
		}
	}
	if meta.AnchorTurnID != 0 {
		if mapped, ok := idMap[meta.AnchorTurnID]; ok {
			meta.AnchorTurnID = mapped
		} else {
			meta.AnchorTurnID = 0
		}
	}
	meta.ReplyToDraftKeys = nil
	return meta
}

// EncodeTurnMeta serializes metadata for SQLite.
func EncodeTurnMeta(m TurnMeta) string {
	b, err := json.Marshal(m)
	if err != nil {
		return "{}"
	}
	return string(b)
}
