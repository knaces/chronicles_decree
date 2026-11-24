// Package texttemplate renders the shipped guided prompt templates.
//
// The syntax is deliberately small: {{NAME}} substitutes a registry value,
// {{IF FLAG:text}} emits text when the flag is true, and the single
// {{IF UR:text}} marker splits the rendered template into a system message and
// a user message. Text after the marker (including the marker's own header)
// becomes the user message, and the user's brief is inserted at the marker.
//
// Substitution is single-pass: values are written verbatim and never scanned
// again, so runtime macros such as {{user}} inside reference or example prose
// reach the model untouched. Unknown tags fail loudly unless they are in the
// passthrough allowlist.
package texttemplate

import (
	"fmt"
	"strings"
)

// DefaultSplit is the user-message marker name.
const DefaultSplit = "UR"

// Options carries one render.
type Options struct {
	// Vars are substituted by name (case-insensitive).
	Vars map[string]string
	// Flags decide {{IF ...}} sections (case-insensitive).
	Flags map[string]bool
	// Passthrough names are emitted literally when they appear as {{name}}.
	// Runtime roleplay macros live here.
	Passthrough []string
	// Request is inserted at the split marker.
	Request string
	// Split is the marker name; empty uses DefaultSplit.
	Split string
	// RequireSplit fails when the template has no split marker.
	RequireSplit bool
}

// Render returns the system and user messages. Every template tag is resolved
// or reported; no literal template syntax is sent to a model.
func Render(text string, opts Options) (string, string, error) {
	split := strings.ToUpper(strings.TrimSpace(opts.Split))
	if split == "" {
		split = DefaultSplit
	}
	vars := make(map[string]string, len(opts.Vars)+1)
	for key, value := range opts.Vars {
		vars[strings.ToUpper(strings.TrimSpace(key))] = value
	}
	flags := make(map[string]bool, len(opts.Flags))
	for key, value := range opts.Flags {
		flags[strings.ToUpper(strings.TrimSpace(key))] = value
	}
	pass := make(map[string]bool, len(opts.Passthrough))
	for _, name := range opts.Passthrough {
		pass[strings.ToUpper(strings.TrimSpace(name))] = true
	}

	var system, user strings.Builder
	target := &system
	splitSeen := false
	index := 0
	for index < len(text) {
		offset := strings.Index(text[index:], "{{")
		if offset < 0 {
			target.WriteString(text[index:])
			break
		}
		start := index + offset
		target.WriteString(text[index:start])
		closeOffset := strings.Index(text[start+2:], "}}")
		if closeOffset < 0 {
			return "", "", fmt.Errorf("unterminated template tag at offset %d", start)
		}
		end := start + 2 + closeOffset
		after := end + 2
		token := strings.TrimSpace(text[start+2 : end])
		if body, ok := conditionalBody(token); ok {
			colon := strings.Index(body, ":")
			if colon < 0 {
				return "", "", fmt.Errorf("template conditional {{%s}} is missing ':'", token)
			}
			flag := strings.ToUpper(strings.TrimSpace(body[:colon]))
			header := body[colon+1:]
			standalone, lineStart, lineEnd := standaloneLine(text, start, after)
			if flag == split {
				if splitSeen {
					return "", "", fmt.Errorf("template has more than one {{IF %s:...}} marker", split)
				}
				if strings.TrimSpace(opts.Request) == "" {
					return "", "", fmt.Errorf("user request is empty")
				}
				splitSeen = true
				if standalone {
					trimLinePrefix(&system, text[lineStart:start])
					trimmed := strings.TrimRight(system.String(), " \t\r\n")
					system.Reset()
					system.WriteString(trimmed)
					after = skipLine(text, lineEnd)
				}
				target = &user
				if header = strings.TrimSpace(header); header != "" {
					user.WriteString(header)
					user.WriteString("\n\n")
				}
				user.WriteString(strings.TrimSpace(opts.Request))
				user.WriteString("\n\n")
				index = after
				continue
			}
			if flags[flag] {
				target.WriteString(header)
			} else if standalone {
				trimLinePrefix(target, text[lineStart:start])
				after = skipLine(text, lineEnd)
			}
			index = after
			continue
		}
		key := strings.ToUpper(token)
		if value, ok := vars[key]; ok {
			target.WriteString(value)
		} else if pass[key] {
			target.WriteString(text[start:after])
		} else {
			return "", "", fmt.Errorf("unknown template variable {{%s}}", token)
		}
		index = after
	}
	if !splitSeen {
		if opts.RequireSplit {
			return "", "", fmt.Errorf("template has no {{IF %s:...}} marker", split)
		}
		user.Reset()
	}
	return strings.TrimSpace(system.String()), strings.TrimSpace(user.String()), nil
}

// conditionalBody reports whether a tag is an IF conditional and returns the
// text after the leading "IF ".
func conditionalBody(token string) (string, bool) {
	upper := strings.ToUpper(token)
	if !strings.HasPrefix(upper, "IF ") {
		return "", false
	}
	return strings.TrimSpace(token[3:]), true
}

// standaloneLine reports whether the tag occupies its own line and returns the
// line bounds. Only whitespace may surround it on that line.
func standaloneLine(text string, start, end int) (bool, int, int) {
	lineStart := strings.LastIndexByte(text[:start], '\n') + 1
	prefix := text[lineStart:start]
	next := strings.IndexByte(text[end:], '\n')
	lineEnd := len(text)
	if next >= 0 {
		lineEnd = end + next
	}
	suffix := text[end:lineEnd]
	return strings.TrimSpace(prefix) == "" && strings.TrimSpace(suffix) == "", lineStart, lineEnd
}

// trimLinePrefix removes the already-written indentation of a tag's line.
func trimLinePrefix(buffer *strings.Builder, prefix string) {
	if len(prefix) == 0 {
		return
	}
	value := buffer.String()
	if len(value) < len(prefix) {
		return
	}
	buffer.Reset()
	buffer.WriteString(value[:len(value)-len(prefix)])
}

// skipLine returns the offset just past the newline that ends the line.
func skipLine(text string, lineEnd int) int {
	if lineEnd < len(text) && text[lineEnd] == '\n' {
		return lineEnd + 1
	}
	return lineEnd
}
