package commands

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
)

// maxCommandTextRunes is the cap for a normalized command text value.
const maxCommandTextRunes = 2048

// NormalizeCommandText trims outer whitespace, collapses internal whitespace
// runs (spaces, tabs, newlines) to single spaces, and enforces the command
// text cap. An empty input normalizes to "".
func NormalizeCommandText(text string) (string, error) {
	normalized := strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(normalized) > maxCommandTextRunes {
		return "", apperr.Validation("command text is too long",
			fmt.Sprintf("maximum is %d characters", maxCommandTextRunes))
	}
	return normalized, nil
}

// isNameRune reports whether r is allowed in a command/tag slug.
func isNameRune(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
		(r >= '0' && r <= '9') || r == '_' || r == '-'
}

// validSlug reports whether name is non-empty and uses only slug runes.
func validSlug(name string) bool {
	if name == "" {
		return false
	}
	for _, r := range name {
		if !isNameRune(r) {
			return false
		}
	}
	return true
}

// splitCommandName splits text whose first byte is "/" into the raw name and
// the raw remainder after the command name, preserving inner whitespace.
func splitCommandName(trimmed string) (name, rest string) {
	body := trimmed[1:]
	idx := strings.IndexAny(body, " \t\r\n")
	if idx < 0 {
		return body, ""
	}
	return body[:idx], strings.TrimLeft(body[idx:], " \t\r\n")
}

// splitToken splits off the first whitespace-delimited token.
func splitToken(text string) (token, rest string) {
	text = strings.TrimSpace(text)
	if idx := strings.IndexAny(text, " \t\r\n"); idx >= 0 {
		return text[:idx], text[idx:]
	}
	return text, ""
}

// ParseDataCommand parses the positional generic data grammar:
//
//	/db <scope> <target> <entry> [field] <value...>
//
// args are the whitespace-split tokens after the command name. For the
// built-in chat-row target "turn", entry is parsed as a comma-separated
// selector list; other targets keep entry as a raw string.
func ParseDataCommand(args []string) (DataCommand, error) {
	if len(args) < 3 {
		return DataCommand{}, apperr.Validation("invalid /db command",
			"usage: /db <scope> <target> <entry> [field] <value...>")
	}
	scope := Scope(strings.ToLower(strings.TrimSpace(args[0])))
	switch scope {
	case ScopeApp, ScopeUser, ScopeChat:
	default:
		return DataCommand{}, apperr.Validation("invalid /db scope",
			fmt.Sprintf("scope must be app, user, or chat, got %q", strings.TrimSpace(args[0])))
	}
	target := strings.ToLower(strings.TrimSpace(args[1]))
	if target == "" {
		return DataCommand{}, apperr.Validation("invalid /db target", "target is required")
	}
	entry := strings.TrimSpace(args[2])
	if entry == "" {
		return DataCommand{}, apperr.Validation("invalid /db entry", "entry is required")
	}
	cmd := DataCommand{Scope: scope, Target: target, Entry: entry}
	if target == "turn" {
		selector, err := parseRowSelector(entry)
		if err != nil {
			return DataCommand{}, err
		}
		cmd.Selector = selector
	}

	valueTokens := args[3:]
	if len(valueTokens) == 0 {
		return DataCommand{}, apperr.Validation("invalid /db command", "value is required")
	}
	var rawValue string
	if len(valueTokens) == 1 {
		rawValue = valueTokens[0]
	} else {
		field := strings.ToLower(strings.TrimSpace(valueTokens[0]))
		if field == "" {
			return DataCommand{}, apperr.Validation("invalid /db command", "field is required")
		}
		if strings.ContainsAny(field, " \t\r\n") {
			return DataCommand{}, apperr.Validation("invalid /db command",
				fmt.Sprintf("field %q must be a single token", valueTokens[0]))
		}
		cmd.Field = field
		cmd.HasField = true
		rawValue = strings.Join(valueTokens[1:], " ")
	}
	value, err := NormalizeCommandText(rawValue)
	if err != nil {
		return DataCommand{}, err
	}
	if value == "" {
		return DataCommand{}, apperr.Validation("invalid /db command", "value is required")
	}
	cmd.Value = value
	return cmd, nil
}

// parseRowSelector parses the chat-row selector entry:
// comma-separated key=value tokens (turn, back, role, origin, owner,
// lastreply), plus a bare universe|user|party owner token or a bare turn id.
func parseRowSelector(entry string) (RowSelector, error) {
	var sel RowSelector
	seen := make(map[string]bool)
	mark := func(key string) error {
		if seen[key] {
			return apperr.Validation("invalid row selector", fmt.Sprintf("duplicate %s selector", key))
		}
		seen[key] = true
		return nil
	}
	for _, raw := range strings.Split(entry, ",") {
		token := strings.TrimSpace(raw)
		if token == "" {
			return RowSelector{}, apperr.Validation("invalid row selector", "selector token cannot be empty")
		}
		eq := strings.IndexByte(token, '=')
		if eq < 0 {
			lower := strings.ToLower(token)
			switch lower {
			case "universe", "user", "party":
				if err := mark("owner"); err != nil {
					return RowSelector{}, err
				}
				sel.Owner = lower
			default:
				if err := mark("turn"); err != nil {
					return RowSelector{}, err
				}
				sel.TurnID = token
			}
			continue
		}
		key := strings.ToLower(strings.TrimSpace(token[:eq]))
		value := strings.TrimSpace(token[eq+1:])
		if key == "" {
			return RowSelector{}, apperr.Validation("invalid row selector",
				fmt.Sprintf("selector %q is missing a key", token))
		}
		if value == "" {
			return RowSelector{}, apperr.Validation("invalid row selector",
				fmt.Sprintf("selector %q needs a value", key))
		}
		switch key {
		case "turn":
			if err := mark("turn"); err != nil {
				return RowSelector{}, err
			}
			sel.TurnID = value
		case "back":
			if err := mark("back"); err != nil {
				return RowSelector{}, err
			}
			n, err := strconv.Atoi(value)
			if err != nil || n < 0 {
				return RowSelector{}, apperr.Validation("invalid row selector",
					"back must be a non-negative integer")
			}
			sel.Back = &n
		case "role":
			if err := mark("role"); err != nil {
				return RowSelector{}, err
			}
			role := strings.ToLower(value)
			switch role {
			case "user", "assistant", "system":
				sel.Role = role
			default:
				return RowSelector{}, apperr.Validation("invalid row selector",
					"role must be user, assistant, or system")
			}
		case "origin":
			if err := mark("origin"); err != nil {
				return RowSelector{}, err
			}
			origin := strings.ToLower(value)
			switch origin {
			case "normal", "party", "universe":
				sel.Origin = origin
			default:
				return RowSelector{}, apperr.Validation("invalid row selector",
					"origin must be normal, party, or universe")
			}
		case "owner":
			if err := mark("owner"); err != nil {
				return RowSelector{}, err
			}
			identity, err := normalizeSelectorIdentity(value, "owner")
			if err != nil {
				return RowSelector{}, err
			}
			sel.Owner = identity
		case "lastreply":
			if err := mark("lastreply"); err != nil {
				return RowSelector{}, err
			}
			flag := strings.ToLower(value)
			switch flag {
			case "true":
				sel.NewestReply = true
			case "false":
				sel.NewestReply = false
			default:
				return RowSelector{}, apperr.Validation("invalid row selector",
					"lastreply must be true or false")
			}
		default:
			return RowSelector{}, apperr.Validation("invalid row selector",
				fmt.Sprintf("unknown selector key %q", key))
		}
	}
	return sel, nil
}

// normalizeSelectorIdentity normalizes universe|user|party to lowercase and
// accepts any other non-empty token as a party member identity.
func normalizeSelectorIdentity(value, field string) (string, error) {
	identity := strings.TrimSpace(value)
	if identity == "" {
		return "", apperr.Validation("invalid row selector", field+" identity is required")
	}
	switch lower := strings.ToLower(identity); lower {
	case "universe", "user", "party":
		return lower, nil
	}
	if strings.ContainsAny(identity, " \t\r\n,") {
		return "", apperr.Validation("invalid row selector",
			fmt.Sprintf("%s identity %q is invalid", field, identity))
	}
	return identity, nil
}
