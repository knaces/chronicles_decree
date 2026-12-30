package generation

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptscope"
)

const maxActionTextBytes = 1 << 20 // 1 MiB send text guard

type actionSpecInfo struct {
	Kind       JobKind
	Work       string // JobView.Work
	Priority   int
	TextAction bool
	IsCancel   bool
	TargetLock TargetLock
	// CancelTarget is the action a cancel names; empty means the oldest live one,
	// those of side lanes last.
	CancelTarget string
}

func priorityForKind(kind JobKind) int {
	switch kind {
	case KindReply, KindContinue, KindRegenerate, KindDraft, KindReword:
		return 0
	case KindTTS, KindGuided:
		return 1
	case KindImage, KindEntityImage:
		return 2
	case KindMusic:
		return 3
	default:
		return 2
	}
}

func validateOwnerShape(owner Owner) error {
	switch owner.Kind {
	case OwnerChat, OwnerCharacter, OwnerUniverse:
		if strings.TrimSpace(owner.ID) == "" {
			return apperr.Validation("invalid owner", "owner id is required")
		}
	case OwnerGuided:
		if owner.ID != "" {
			return apperr.Validation("invalid owner", "guided owner id must be empty")
		}
	default:
		return apperr.Validation("invalid owner", fmt.Sprintf("owner kind %q is not allowed", owner.Kind))
	}
	return nil
}

func decodeStrict(data []byte, out any) error {
	if err := library.DecodeStrictJSON(data, out); err != nil {
		detail := err.Error()
		if ae, ok := apperr.From(err); ok {
			if d, ok := ae.Details["detail"].(string); ok && d != "" {
				detail = d
			} else if ae.Message != "" {
				detail = ae.Message
			}
		}
		return apperr.Validation("invalid action payload", detail)
	}
	return nil
}

// --- typed payloads ---

type sendPayload struct {
	Text string `json:"text"`
}

type stageMetaPayload struct {
	Phase string `json:"phase"`
	JobID string `json:"job_id"`
}

type stagePlanPayload struct {
	Stage    string            `json:"stage"`
	Kind     string            `json:"kind"`
	Role     string            `json:"role"`
	Author   string            `json:"author"`
	MemberID string            `json:"member_id"`
	Origin   string            `json:"origin"`
	Meta     *stageMetaPayload `json:"meta"`
}

type regeneratePayload struct {
	KeepThrough string             `json:"keepThrough"`
	Stages      []stagePlanPayload `json:"stages"`
	// Direction guides the main reply of this one regenerate; it is sent with
	// the final instruction and never saved as a chat row.
	Direction string `json:"direction"`
	// RowID asks for a new version of one party member's reply on the last turn
	// and leaves the rest of the turn alone; it stands without the other fields.
	RowID string `json:"row_id"`
}

// validateDirection rejects a direction no stage would use.
func validateDirection(p regeneratePayload) error {
	if strings.TrimSpace(p.Direction) == "" {
		return nil
	}
	if len(p.Direction) > maxActionTextBytes {
		return apperr.Validation("invalid action payload", "direction is too long")
	}
	for _, s := range p.Stages {
		if s.Stage == promptscope.StageMain {
			return nil
		}
	}
	if len(p.Stages) > 0 {
		return apperr.Validation("invalid action payload", "direction needs the main stage")
	}
	return nil
}

type emptyPayload struct{}

// partyPayload is the chat party action. Without member_ids it regenerates the
// party block of the newest reply; with them these members reply now, after
// everything the turn already has.
type partyPayload struct {
	MemberIDs []string `json:"member_ids"`
	// World gives the universe of a party chat one turn.
	World bool `json:"world"`
	// AfterRowID is the message this answers. The action is refused when
	// another one was added since, so two windows never both go on.
	AfterRowID string `json:"after_row_id"`
}

// decodePartyPayload also refuses an empty list, which would otherwise replace
// the party block instead of adding nothing.
func decodePartyPayload(canonical []byte) (partyPayload, error) {
	var p partyPayload
	if err := decodeStrict(canonical, &p); err != nil {
		return partyPayload{}, err
	}
	if p.MemberIDs != nil && len(p.MemberIDs) == 0 {
		return partyPayload{}, apperr.Validation("invalid action payload", "member_ids must name at least one member")
	}
	if p.World && len(p.MemberIDs) > 0 {
		return partyPayload{}, apperr.Validation("invalid action payload", "world and member_ids are two actions")
	}
	if p.AfterRowID != "" && len(p.MemberIDs) == 0 && !p.World {
		return partyPayload{}, apperr.Validation("invalid action payload", "after_row_id needs member_ids or world")
	}
	for i, id := range p.MemberIDs {
		if strings.TrimSpace(id) == "" || slices.Contains(p.MemberIDs[:i], id) {
			return partyPayload{}, apperr.Validation("invalid action payload", fmt.Sprintf("member_ids[%d] is blank or duplicated", i))
		}
	}
	return p, nil
}

// SpeechPayload is the chat speech action: read this row aloud.
type SpeechPayload struct {
	RowID string `json:"row_id"`
}

// maxPreviewChars keeps a voice preview a short, cheap call.
const maxPreviewChars = 300

// SpeechPreviewPayload is the profile-wide speech.preview action: let one tts
// connection say a short text. Empty voice and text use its own voice and a
// sample sentence.
type SpeechPreviewPayload struct {
	ConnectionID string `json:"connection_id"`
	Voice        string `json:"voice"`
	Text         string `json:"text"`
}

type cancelPayload struct {
	ActionID *string `json:"action_id"`
}

var (
	validStageRoles   = map[string]bool{"user": true, "assistant": true, "system": true}
	validStageOrigins = map[string]bool{"": true, "greeting": true, "party": true, "universe": true}
	validStagePhases  = map[string]bool{"": true, "reply": true, "party": true, "universe": true, "continue": true, "greeting": true}
)

func validStageName(name string) bool {
	switch name {
	case "main", "party", "party:group":
		return true
	}
	if strings.HasPrefix(name, "party:") {
		rest := strings.TrimSpace(name[len("party:"):])
		return rest != "" && !strings.ContainsAny(rest, ": \t\r\n")
	}
	if strings.HasPrefix(name, "universe:") {
		raw := name[len("universe:"):]
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || strconv.Itoa(n) != raw {
			return false
		}
		return true
	}
	return false
}

func validateStagePlans(stages []stagePlanPayload) error {
	seen := make(map[string]bool, len(stages))
	for i, st := range stages {
		name := strings.TrimSpace(st.Stage)
		if name == "" {
			return apperr.Validation("invalid action payload", fmt.Sprintf("stages[%d].stage is required", i))
		}
		if !validStageName(name) {
			return apperr.Validation("invalid action payload", fmt.Sprintf("stages[%d].stage is not a known stage", i))
		}
		if seen[name] {
			return apperr.Validation("invalid action payload", fmt.Sprintf("stages[%d].stage is duplicated", i))
		}
		seen[name] = true
		if st.Role != "" && !validStageRoles[st.Role] {
			return apperr.Validation("invalid action payload", fmt.Sprintf("stages[%d].role is not allowed", i))
		}
		if !validStageOrigins[st.Origin] {
			return apperr.Validation("invalid action payload", fmt.Sprintf("stages[%d].origin is not allowed", i))
		}
		if st.Meta != nil && !validStagePhases[st.Meta.Phase] {
			return apperr.Validation("invalid action payload", fmt.Sprintf("stages[%d].meta.phase is not allowed", i))
		}
	}
	return nil
}

// analyzeAction validates the action type/payload for owner and returns its
// job mapping and target lock. canonical is the canonical payload JSON.
func analyzeAction(owner Owner, typ string, canonical []byte) (actionSpecInfo, error) {
	if typ == "" {
		return actionSpecInfo{}, apperr.Validation("invalid action type", "type is required")
	}
	switch owner.Kind {
	case OwnerChat:
		return analyzeChatAction(owner, typ, canonical)
	case OwnerCharacter, OwnerUniverse:
		return analyzeEntityAction(owner, typ, canonical)
	case OwnerGuided:
		return analyzeGuidedAction(typ, canonical)
	default:
		return actionSpecInfo{}, apperr.Validation("invalid owner", fmt.Sprintf("owner kind %q is not allowed", owner.Kind))
	}
}

func analyzeCancelPayload(canonical []byte) (actionSpecInfo, error) {
	var p cancelPayload
	if err := decodeStrict(canonical, &p); err != nil {
		return actionSpecInfo{}, err
	}
	spec := actionSpecInfo{IsCancel: true}
	if p.ActionID != nil {
		spec.CancelTarget = strings.TrimSpace(*p.ActionID)
		// A blank target must not fall back to cancelling something else.
		if spec.CancelTarget == "" {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "action_id must not be empty")
		}
	}
	return spec, nil
}

func analyzeChatAction(owner Owner, typ string, canonical []byte) (actionSpecInfo, error) {
	switch typ {
	case "send":
		var p sendPayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		if strings.TrimSpace(p.Text) == "" {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "text is required")
		}
		if len(p.Text) > maxActionTextBytes {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "text is too long")
		}
		return actionSpecInfo{
			Kind: KindReply, Priority: priorityForKind(KindReply), TextAction: true,
			TargetLock: TargetLock{ChatID: owner.ID, Type: "text"},
		}, nil
	case "regenerate":
		var p regeneratePayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		if err := validateStagePlans(p.Stages); err != nil {
			return actionSpecInfo{}, err
		}
		if err := validateDirection(p); err != nil {
			return actionSpecInfo{}, err
		}
		if p.RowID != "" && (p.KeepThrough != "" || len(p.Stages) > 0 || p.Direction != "") {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "row_id takes no other fields")
		}
		return actionSpecInfo{
			Kind: KindRegenerate, Priority: priorityForKind(KindRegenerate), TextAction: true,
			TargetLock: TargetLock{ChatID: owner.ID, Type: "text"},
		}, nil
	case "continue":
		var p emptyPayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		return actionSpecInfo{
			Kind: KindContinue, Priority: priorityForKind(KindContinue), TextAction: true,
			TargetLock: TargetLock{ChatID: owner.ID, Type: "text"},
		}, nil
	case "party":
		p, err := decodePartyPayload(canonical)
		if err != nil {
			return actionSpecInfo{}, err
		}
		kind, work := KindRegenerate, WorkParty
		switch {
		case len(p.MemberIDs) > 0:
			kind, work = KindReply, WorkPartyReply
		case p.World:
			kind, work = KindReply, WorkWorld
		}
		return actionSpecInfo{
			Kind: kind, Work: work, Priority: priorityForKind(kind), TextAction: true,
			TargetLock: TargetLock{ChatID: owner.ID, Type: "text"},
		}, nil
	case "image":
		if _, err := DecodeImagePayloadJSON(canonical); err != nil {
			return actionSpecInfo{}, err
		}
		return actionSpecInfo{
			Kind: KindImage, Priority: priorityForKind(KindImage),
		}, nil
	case "image.regenerate":
		if _, _, err := DecodeImageRegeneratePayloadJSON(canonical); err != nil {
			return actionSpecInfo{}, err
		}
		return actionSpecInfo{
			Kind: KindImage, Priority: priorityForKind(KindImage),
		}, nil
	case "music":
		return analyzeMusic(canonical)
	case "draft":
		var p draftPayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		if len(p.Text) > maxActionTextBytes {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "text is too long")
		}
		return actionSpecInfo{
			Kind: KindDraft, Priority: priorityForKind(KindDraft),
			TargetLock: TargetLock{ChatID: owner.ID, Type: "draft"},
		}, nil
	case "reword":
		var p rewordPayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		if strings.TrimSpace(p.RowID) == "" {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "row_id is required")
		}
		if len(p.Direction) > maxActionTextBytes {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "direction is too long")
		}
		return actionSpecInfo{
			Kind: KindReword, Priority: priorityForKind(KindReword),
			TargetLock: TargetLock{ChatID: owner.ID, Turn: p.RowID, Type: "reword"},
		}, nil
	case "speech":
		var p SpeechPayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		if strings.TrimSpace(p.RowID) == "" {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "row_id is required")
		}
		return actionSpecInfo{
			Kind: KindTTS, Priority: priorityForKind(KindTTS),
			TargetLock: TargetLock{ChatID: owner.ID, Turn: p.RowID, Type: "speech"},
		}, nil
	case "cancel":
		return analyzeCancelPayload(canonical)
	default:
		return actionSpecInfo{}, apperr.Validation("unknown action type", fmt.Sprintf("action type %q is not allowed for owner %q", typ, owner.Kind))
	}
}

func analyzeEntityAction(owner Owner, typ string, canonical []byte) (actionSpecInfo, error) {
	switch typ {
	case "image.generate":
		if _, err := DecodeImagePayloadJSON(canonical); err != nil {
			return actionSpecInfo{}, err
		}
		return actionSpecInfo{
			Kind: KindEntityImage, Priority: priorityForKind(KindEntityImage),
		}, nil
	case "music.generate":
		if owner.Kind != OwnerUniverse {
			return actionSpecInfo{}, apperr.Validation("unknown action type", "a character has no music")
		}
		return analyzeMusic(canonical)
	case "cancel":
		return analyzeCancelPayload(canonical)
	default:
		return actionSpecInfo{}, apperr.Validation("unknown action type", fmt.Sprintf("action type %q is not allowed for owner %q", typ, owner.Kind))
	}
}

func analyzeGuidedAction(typ string, canonical []byte) (actionSpecInfo, error) {
	switch typ {
	case "card":
		// Transport-level check only: canonicalizePayload guarantees an object
		// payload; full card payload strict decode, kind registry membership,
		// and preflight validation are owned by the guided package through the
		// space-composed ValidateAction hook.
		return actionSpecInfo{
			Kind: KindGuided, Priority: priorityForKind(KindGuided),
			TargetLock: TargetLock{Type: "guided"},
		}, nil
	case "music.generate": // for the user's own music
		return analyzeMusic(canonical)
	case "speech.preview":
		var p SpeechPreviewPayload
		if err := decodeStrict(canonical, &p); err != nil {
			return actionSpecInfo{}, err
		}
		if strings.TrimSpace(p.ConnectionID) == "" {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", "connection_id is required")
		}
		if utf8.RuneCountInString(p.Text) > maxPreviewChars {
			return actionSpecInfo{}, apperr.Validation("invalid action payload", fmt.Sprintf("text must be at most %d characters", maxPreviewChars))
		}
		return actionSpecInfo{Kind: KindTTS, Priority: priorityForKind(KindTTS)}, nil
	case "cancel":
		return analyzeCancelPayload(canonical)
	default:
		return actionSpecInfo{}, apperr.Validation("unknown action type", fmt.Sprintf("action type %q is not allowed for owner %q", typ, OwnerGuided))
	}
}
