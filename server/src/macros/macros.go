// Package macros expands simple prompt context tokens.
//
// {{user}} is a global replacement (profile name). {{party}} is only
// meaningful inside party instructions, where the caller supplies the
// current member (individual) or the member list (grouped).
// {{allparty}} / {{allnotuser}} are roster-wide and expand wherever the
// prompt pipeline has the roster loaded.
package macros

import "strings"

// DefaultUser is used when the profile name is empty.
const DefaultUser = "User"

// ExpandUser replaces {{user}} with the profile name (default "User").
func ExpandUser(text, user string) string {
	if strings.TrimSpace(user) == "" {
		user = DefaultUser
	}
	return strings.ReplaceAll(text, "{{user}}", user)
}

// ExpandParty replaces {{party}} with the supplied context string.
func ExpandParty(text, party string) string {
	if party == "" {
		return text
	}
	return strings.ReplaceAll(text, "{{party}}", party)
}

// ExpandUniverse replaces {{universe}} with the active universe display
// name. An empty name leaves the token literal, so a missing context is
// visible.
func ExpandUniverse(text, universe string) string {
	universe = strings.TrimSpace(universe)
	if universe == "" {
		return text
	}
	return strings.ReplaceAll(text, "{{universe}}", universe)
}

// ExpandSelf replaces {{self}} with the owning entity's display name —
// the character sheet for character text, the universe card for universe
// text. It is resolved where the text is authored, not from the active
// chat, so a party prompt containing several characters still names the
// right one per sheet. Empty names leave the token literal.
func ExpandSelf(text, self string) string {
	self = strings.TrimSpace(self)
	if self == "" {
		return text
	}
	return strings.ReplaceAll(text, "{{self}}", self)
}

// ExpandImageModel replaces {{image_model}} with the image target's model id.
// An empty model leaves a visible placeholder instead of an empty subject.
func ExpandImageModel(text, model string) string {
	if !strings.Contains(text, "{{image_model}}") {
		return text
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = "the configured image model"
	}
	return strings.ReplaceAll(text, "{{image_model}}", model)
}

// ExpandAll expands the roster-wide tokens after {{user}}:
//
//	{{allparty}}    every roster display name, including the user row
//	{{allnotuser}}  every roster display name except the user row
//	{{firstnotuser}} the first roster name except the user row
//
// roster is ordered; hasUser reports that roster[0] is the user row (id 0),
// so allnotuser never drops an NPC when the user row was deleted. Tokens
// stay literal when there is no roster (or no other member for
// allnotuser), so a missing context/typo is visible instead of silently
// blank.
func ExpandAll(text, user string, roster []string, hasUser bool) string {
	text = ExpandUser(text, user)
	if len(roster) == 0 {
		return text
	}
	text = strings.ReplaceAll(text, "{{allparty}}", strings.Join(roster, ", "))
	others := roster
	if hasUser {
		others = roster[1:]
	}
	if len(others) > 0 {
		text = strings.ReplaceAll(text, "{{allnotuser}}", strings.Join(others, ", "))
		text = strings.ReplaceAll(text, "{{firstnotuser}}", others[0])
	}
	return text
}
