package httpapi

import (
	"chronicles-decree/server/internal/party"
	vals "chronicles-decree/server/internal/values"
)

// PartyUser is the chat user/persona row view.
type PartyUser struct {
	Name        string `json:"name"`
	CharacterID string `json:"character_id"`
}

// PartyMember is one NPC party roster member view.
type PartyMember struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	CharacterID  string          `json:"character_id"`
	Enabled      bool            `json:"enabled"`
	Present      bool            `json:"present"`
	TriggerMode  string          `json:"trigger_mode"`
	Triggers     []string        `json:"triggers"`
	Toggles      map[string]bool `json:"toggles"`
	ToggleState  map[string]any  `json:"toggle_state"`
	MatchTurns   int             `json:"match_turns"`
	Fuzzy        bool            `json:"fuzzy"`
	WordOrder    string          `json:"word_order"`
	Cooldown     int             `json:"cooldown"`
	ConnectionID string          `json:"connection_id"`
	Overrides    map[string]any  `json:"overrides"`
	CreatedAt    int64           `json:"created_at"`
	UpdatedAt    int64           `json:"updated_at"`
	Revision     int64           `json:"revision"`
}

// Party is the full chat party aggregate view.
type Party struct {
	User             PartyUser     `json:"user"`
	Members          []PartyMember `json:"members"`
	Fallback         string        `json:"fallback"`
	Order            string        `json:"order"`
	ResponseMode     string        `json:"response_mode"`
	UniverseReaction string        `json:"universe_reaction"`
	CreatedAt        int64         `json:"created_at"`
	UpdatedAt        int64         `json:"updated_at"`
	Revision         int64         `json:"revision"`
}

// PartyUserInput configures the user/persona row on PUT /chats/{id}/party.
type PartyUserInput struct {
	Name        string `json:"name"`
	CharacterID string `json:"character_id"`
}

// PartyMemberInput configures one NPC member on PUT /chats/{id}/party.
type PartyMemberInput struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	CharacterID  string          `json:"character_id"`
	Enabled      *bool           `json:"enabled,omitempty"`
	Present      *bool           `json:"present,omitempty"`
	TriggerMode  string          `json:"trigger_mode"`
	Triggers     []string        `json:"triggers"`
	Toggles      map[string]bool `json:"toggles"`
	ToggleState  map[string]any  `json:"toggle_state"`
	MatchTurns   *int            `json:"match_turns,omitempty"`
	Fuzzy        *bool           `json:"fuzzy,omitempty"`
	WordOrder    *string         `json:"word_order,omitempty"`
	Cooldown     *int            `json:"cooldown,omitempty"`
	ConnectionID string          `json:"connection_id"`
	Overrides    map[string]any  `json:"overrides"`
}

// PartyPutRequest is PUT /chats/{id}/party.
type PartyPutRequest struct {
	ExpectedRevision int64              `json:"expected_revision"`
	User             PartyUserInput     `json:"user"`
	Members          []PartyMemberInput `json:"members"`
	Fallback         string             `json:"fallback"`
	Order            string             `json:"order"`
	ResponseMode     string             `json:"response_mode"`
	UniverseReaction string             `json:"universe_reaction"`
}

// PartyRenameRequest is POST /chats/{id}/party/members/{memberID}/rename. Tell
// leaves a line about the new name after the newest message, for the reader and
// the AI, and earlier replies keep the old name; without it every message says
// the new one.
type PartyRenameRequest struct {
	ExpectedRevision int64  `json:"expected_revision"`
	Name             string `json:"name"`
	Tell             bool   `json:"tell"`
}

// PartyResponse is GET/PUT /chats/{id}/party and the rename of a member.
type PartyResponse struct {
	Party Party `json:"party"`
}

func partyDTO(p party.Party) Party {
	members := make([]PartyMember, 0, len(p.Members))
	for _, m := range p.Members {
		members = append(members, PartyMember{
			ID:           m.ID,
			Name:         m.Name,
			CharacterID:  m.CharacterID,
			Enabled:      m.Enabled,
			Present:      m.Present,
			TriggerMode:  m.TriggerMode,
			Triggers:     vals.CloneSliceNonNil(m.Triggers),
			Toggles:      vals.CloneMapNonNil(m.Toggles),
			ToggleState:  vals.CloneMapNonNil(m.ToggleState),
			MatchTurns:   m.MatchTurns,
			Fuzzy:        m.Fuzzy,
			WordOrder:    m.WordOrder,
			Cooldown:     m.Cooldown,
			ConnectionID: m.ConnectionID,
			Overrides:    vals.CloneMapNonNil(m.Overrides),
			CreatedAt:    m.CreatedAt,
			UpdatedAt:    m.UpdatedAt,
			Revision:     m.Revision,
		})
	}
	return Party{
		User: PartyUser{
			Name:        p.User.Name,
			CharacterID: p.User.CharacterID,
		},
		Members:          members,
		Fallback:         p.Fallback,
		Order:            p.Order,
		ResponseMode:     p.ResponseMode,
		UniverseReaction: p.UniverseReaction,
		CreatedAt:        p.CreatedAt,
		UpdatedAt:        p.UpdatedAt,
		Revision:         p.Revision,
	}
}

func partyPutInput(req PartyPutRequest) party.PutInput {
	members := make([]party.MemberInput, 0, len(req.Members))
	for _, m := range req.Members {
		in := party.MemberInput{
			ID:           m.ID,
			Name:         m.Name,
			CharacterID:  m.CharacterID,
			TriggerMode:  m.TriggerMode,
			Triggers:     vals.CloneSlice(m.Triggers),
			Toggles:      vals.CloneMap(m.Toggles),
			ToggleState:  vals.CloneMap(m.ToggleState),
			MatchTurns:   m.MatchTurns,
			Fuzzy:        m.Fuzzy,
			WordOrder:    m.WordOrder,
			Cooldown:     m.Cooldown,
			ConnectionID: m.ConnectionID,
			Overrides:    vals.CloneMap(m.Overrides),
		}
		if m.Enabled != nil {
			v := *m.Enabled
			in.Enabled = &v
		}
		if m.Present != nil {
			v := *m.Present
			in.Present = &v
		}
		members = append(members, in)
	}
	return party.PutInput{
		ExpectedRevision: req.ExpectedRevision,
		User: party.UserInput{
			Name:        req.User.Name,
			CharacterID: req.User.CharacterID,
		},
		Members:          members,
		Fallback:         req.Fallback,
		Order:            req.Order,
		ResponseMode:     req.ResponseMode,
		UniverseReaction: req.UniverseReaction,
	}
}

// PartyNextRequest is POST /chats/{id}/party/next. Passed maps a member id to
// the row it was asked to answer last and had nothing to say to.
type PartyNextRequest struct {
	Passed map[string]string `json:"passed,omitempty"`
}

// PartyNextResponse names who writes next, after which row. An empty member id
// means nobody has anything to add; "world" is a turn of the universe, which the
// party action takes as world instead of member_ids.
type PartyNextResponse struct {
	AfterRowID string `json:"after_row_id"`
	MemberID   string `json:"member_id"`
	Name       string `json:"name"`
	// Line is everyone who could write, the likeliest first.
	Line []PartyCandidateResponse `json:"line"`
}

// PartyCandidateResponse is one who could write next. Reason is what speaks
// most for it: waited, named, named_by_user or triggered (the world). Waited is
// how many messages came since its last turn.
type PartyCandidateResponse struct {
	MemberID string `json:"member_id"`
	Reason   string `json:"reason"`
	Waited   int    `json:"waited"`
}
