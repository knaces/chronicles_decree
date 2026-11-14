// Package macros expands simple prompt context tokens.
//
// {{user}} is a global replacement (profile name). {{party}} is only
// meaningful inside party instructions, where the caller supplies the
// current member (individual) or the member list (grouped).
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
