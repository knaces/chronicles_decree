package chat

import (
	"strconv"
	"strings"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/storage"
)

// replyContextFromMeta builds the command context for a generated message.
func replyContextFromMeta(groupID string, meta storage.TurnMeta) action.ReplyContext {
	return action.ReplyContext{
		GroupID:       groupID,
		OwnerKind:     meta.OwnerKind,
		OwnerMember:   meta.OwnerMember,
		TargetKind:    meta.TargetKind,
		TargetMember:  meta.TargetMember,
		TargetMembers: append([]int64(nil), meta.TargetMembers...),
	}
}

// replySelfID is the owner selector used by {{selfid}}: 0 for the user row, a
// party attachment id, or "universe".
func replySelfID(c action.ReplyContext) string {
	if c.OwnerMember > 0 {
		return strconv.FormatInt(c.OwnerMember, 10)
	}
	if c.OwnerKind == "user" {
		return "0"
	}
	if c.OwnerKind == "party" {
		return "party"
	}
	// Main/universe replies (and greetings, which are not command targets)
	// have no party id.
	return "universe"
}

// replyTargetID is the destination selector used by {{targetid}}: 0 for the
// user row, a party attachment id, "universe", or "party" for a group.
func replyTargetID(c action.ReplyContext) string {
	switch c.TargetKind {
	case "user":
		return "0"
	case "universe":
		return "universe"
	case "party":
		if c.TargetMember > 0 {
			return strconv.FormatInt(c.TargetMember, 10)
		}
		if len(c.TargetMembers) == 1 {
			return strconv.FormatInt(c.TargetMembers[0], 10)
		}
		return "party"
	case "party_group":
		return "party"
	default:
		if c.TargetMember > 0 {
			return strconv.FormatInt(c.TargetMember, 10)
		}
		if len(c.TargetMembers) == 1 {
			return strconv.FormatInt(c.TargetMembers[0], 10)
		}
		return ""
	}
}

// expandReplyCommand fills the command-level context macros. It is applied to
// command text only, never to find/replace or the raw generated text.
func expandReplyCommand(text string, ctx action.ReplyContext) string {
	if !strings.Contains(text, "{{selfid}}") && !strings.Contains(text, "{{targetid}}") {
		return text
	}
	text = strings.ReplaceAll(text, "{{selfid}}", replySelfID(ctx))
	text = strings.ReplaceAll(text, "{{targetid}}", replyTargetID(ctx))
	return text
}
