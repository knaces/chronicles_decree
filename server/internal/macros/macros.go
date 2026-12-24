// Package macros expands prompt context tokens in one pass.
//
// Expansion is never recursive: tokens are matched and replaced against the
// original text only, so replacement values that happen to contain token
// syntax are emitted verbatim and not scanned again. Missing or empty context
// leaves the token literal so a missing value stays visible rather than
// collapsing to an empty subject.
//
// Expansion stages are explicit and owned by call sites: contributor build
// expands entity-bound values ({{self}} and card/scenario/universe refs),
// message render expands runtime values ({{user}}, party rosters,
// {{image_model}}), the action/regex layer expands command macros, and saved
// text expands {{user}} after response rules. The single-token helpers and
// ExpandAll exist for those narrow stages; Expand covers all context tokens
// for the message renderer.
package macros

import "strings"

// DefaultUserName is the user's display name until a persona is chosen.
const DefaultUserName = "User"

// NoCompanionName stands in for {{allnotuser}} while the user is alone, so
// card prose still reads as a sentence.
const NoCompanionName = "a companion"

// Context is the runtime context available to the message render stage.
// User is the profile display name; Universe, Self, Party, and ImageModel are
// the active universe name, owning entity name, party member text, and image
// model id. Roster is the ordered roster display-name list; HasUser reports
// that roster[0] is the user row (positional, never name-matched).
type Context struct {
	User       string
	Universe   string
	Self       string
	Party      string
	ImageModel string
	Roster     []string
	HasUser    bool
}

// expand scans text once, replacing {{name}} tokens with the value returned by
// resolve. Tokens with an empty name, braces, or line breaks are not tokens.
// When resolve reports false the token is preserved exactly as written.
func expand(text string, resolve func(name string) (string, bool)) string {
	if !strings.Contains(text, "{{") {
		return text
	}
	var b strings.Builder
	b.Grow(len(text))
	for i := 0; i < len(text); {
		rel := strings.Index(text[i:], "{{")
		if rel < 0 {
			b.WriteString(text[i:])
			break
		}
		start := i + rel
		rel = strings.Index(text[start+2:], "}}")
		if rel < 0 {
			b.WriteString(text[i:])
			break
		}
		end := start + 2 + rel
		name := text[start+2 : end]
		if !validTokenName(name) {
			b.WriteString(text[i : start+2])
			i = start + 2
			continue
		}
		if value, ok := resolve(name); ok {
			b.WriteString(text[i:start])
			b.WriteString(value)
		} else {
			b.WriteString(text[i : end+2])
		}
		i = end + 2
	}
	return b.String()
}

// validTokenName reports whether inner is a macro token name: non-empty and
// free of braces and line breaks.
func validTokenName(inner string) bool {
	if inner == "" {
		return false
	}
	return !strings.ContainsAny(inner, "{} \t\r\n")
}

// expandSingle replaces one named token with value. A blank value leaves the
// token literal; surrounding space is trimmed from the replacement.
func expandSingle(text, name, value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return text
	}
	return expand(text, func(token string) (string, bool) {
		if token == name {
			return value, true
		}
		return "", false
	})
}

// ExpandUser replaces {{user}} with the profile display name. An empty or
// blank name leaves the token literal.
func ExpandUser(text, user string) string {
	return expandSingle(text, "user", user)
}

// ExpandParty replaces {{party}} with the supplied party context string. An
// empty or blank value leaves the token literal.
func ExpandParty(text, party string) string {
	return expandSingle(text, "party", party)
}

// ExpandUniverse replaces {{universe}} with the active universe display name.
// An empty or blank name leaves the token literal.
func ExpandUniverse(text, universe string) string {
	return expandSingle(text, "universe", universe)
}

// ExpandSelf replaces {{self}} with the owning entity's display name -- the
// character sheet for character text, the universe card for universe text.
// It is resolved where the text is authored, not from the active chat. An
// empty or blank name leaves the token literal.
func ExpandSelf(text, self string) string {
	return expandSingle(text, "self", self)
}

// ExpandImageModel replaces {{image_model}} with the image target's model id.
// An empty or blank model leaves the token literal.
func ExpandImageModel(text, model string) string {
	return expandSingle(text, "image_model", model)
}

// Values builds the token map for runtime context expansion. Values that are
// blank or unavailable are omitted so the token stays literal.
func Values(ctx Context) map[string]string {
	values := rosterValues(ctx.User, ctx.Roster, ctx.HasUser)
	add := func(name, value string) {
		if v := strings.TrimSpace(value); v != "" {
			values[name] = v
		}
	}
	add("user", ctx.User)
	add("universe", ctx.Universe)
	add("self", ctx.Self)
	add("party", ctx.Party)
	add("image_model", ctx.ImageModel)
	return values
}

// rosterValues computes the roster-wide tokens:
//
//	{{allparty}}     every roster display name, including the user row
//	{{allnotuser}}   every roster display name except the user row, or
//	                 NoCompanionName when nobody else is in the party
//	{{firstnotuser}} the first display name except the user row
//
// hasUser reports that roster[0] is the user row, so allnotuser never drops an
// NPC when the user row was deleted; an unnamed user row goes by user. Tokens
// are omitted (stay literal) when there is no roster, and firstnotuser when
// there is no other member: it names one specific attached character, so cards
// can tell the model what a missing one means.
func rosterValues(user string, roster []string, hasUser bool) map[string]string {
	values := map[string]string{}
	if len(roster) == 0 {
		return values
	}
	var all, others []string
	for i, name := range roster {
		isUser := i == 0 && hasUser
		name = strings.TrimSpace(name)
		if isUser && name == "" {
			name = strings.TrimSpace(user)
		}
		if name == "" {
			continue
		}
		all = append(all, name)
		if !isUser {
			others = append(others, name)
		}
	}
	if len(all) > 0 {
		values["allparty"] = strings.Join(all, ", ")
	}
	if len(others) > 0 {
		values["allnotuser"] = strings.Join(others, ", ")
		values["firstnotuser"] = others[0]
	} else {
		values["allnotuser"] = NoCompanionName
	}
	return values
}

// ExpandAll expands {{user}} and the roster-wide tokens in one pass:
//
//	{{allparty}}     every roster display name, including the user row
//	{{allnotuser}}   every roster display name except the user row
//	{{firstnotuser}} the first display name except the user row
//
// roster is ordered; hasUser reports that roster[0] is the user row (id 0).
// Missing values stay literal. Other context tokens are left untouched so
// callers keep their explicit expansion stage.
func ExpandAll(text, user string, roster []string, hasUser bool) string {
	values := rosterValues(user, roster, hasUser)
	if u := strings.TrimSpace(user); u != "" {
		values["user"] = u
	}
	return expand(text, func(name string) (string, bool) {
		value, ok := values[name]
		return value, ok
	})
}

// Expand expands every runtime context token in one pass: {{user}},
// {{universe}}, {{self}}, {{party}}, {{image_model}}, and the roster tokens
// {{allparty}}, {{allnotuser}}, {{firstnotuser}}. Missing or blank values
// leave the token literal.
func Expand(text string, ctx Context) string {
	values := Values(ctx)
	return expand(text, func(name string) (string, bool) {
		value, ok := values[name]
		return value, ok
	})
}

// ExpandCommand expands command macros in one pass: any {{name}} whose entry
// is present and non-blank in values is replaced with the trimmed value.
// Unknown or blank entries leave the token literal.
func ExpandCommand(text string, values map[string]string) string {
	if len(values) == 0 {
		return text
	}
	return expand(text, func(name string) (string, bool) {
		raw, ok := values[name]
		if !ok {
			return "", false
		}
		value := strings.TrimSpace(raw)
		if value == "" {
			return "", false
		}
		return value, true
	})
}
