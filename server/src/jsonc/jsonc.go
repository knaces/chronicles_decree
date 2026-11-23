// Package jsonc strips JavaScript-style comments from JSON documents and
// expands the <<< ... >>> text delimiters used for prompt text.
//
// Templates in this repo are annotated with // and /* */ notes, and
// long prompt strings are easier to write without escaping every quote:
//
//	"instructions": <<<He said "hello" and left.>>>
//
// Loading them with encoding/json directly would fail, so every template
// reader passes bytes through Expand (or Strip) first.
package jsonc

import (
	"bytes"
	"fmt"
)

// Strip removes comments only. Kept for callers that do not want the
// delimiter extension.
func Strip(raw []byte) []byte {
	out, _ := scan(raw, false)
	return out
}

// Expand removes comments and rewrites <<< ... >>> text blocks into JSON
// string literals. The scanner is string-aware: delimiters inside a
// quoted string or a comment stay literal. The first >>> terminates a
// block; content cannot contain >>>.
func Expand(raw []byte) ([]byte, error) {
	return scan(raw, true)
}

func scan(raw []byte, delimiters bool) ([]byte, error) {
	// A UTF-8 BOM is legal at the start of a file but not in JSON; editors on
	// Windows add it silently, so strip it before scanning.
	raw = bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))
	out := make([]byte, 0, len(raw))
	inString := false
	escaped := false
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if inString {
			out = append(out, c)
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch {
		case c == '"':
			inString = true
			out = append(out, c)
		case delimiters && c == '<' && i+2 < len(raw) &&
			raw[i+1] == '<' && raw[i+2] == '<':
			end := bytes.Index(raw[i+3:], []byte(">>>"))
			if end < 0 {
				return nil, fmt.Errorf("jsonc: unterminated <<< delimiter at byte %d", i)
			}
			out = appendJSONString(out, raw[i+3:i+3+end])
			// Position the loop on the last '>' so the increment lands
			// on the byte after the closing delimiter.
			i = i + 3 + end + 2
		case c == '/' && i+1 < len(raw) && raw[i+1] == '/':
			for i < len(raw) && raw[i] != '\n' {
				i++
			}
			if i < len(raw) {
				out = append(out, '\n')
			}
		case c == '/' && i+1 < len(raw) && raw[i+1] == '*':
			i += 2
			for i+1 < len(raw) && (raw[i] != '*' || raw[i+1] != '/') {
				if raw[i] == '\n' {
					out = append(out, '\n')
				}
				i++
			}
			i++ // skip the closing '/'
		default:
			out = append(out, c)
		}
	}
	return stripTrailingCommas(out), nil
}

// stripTrailingCommas removes a comma followed only by whitespace and
// then `}` or `]`. JSONC tolerates trailing commas; encoding/json does
// not, and the shipped templates use them. String literals are left
// untouched (the scanner already handled escapes).
func stripTrailingCommas(raw []byte) []byte {
	out := make([]byte, 0, len(raw))
	inString := false
	escaped := false
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if inString {
			out = append(out, c)
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
			out = append(out, c)
		case ',':
			j := i + 1
			for j < len(raw) && (raw[j] == ' ' || raw[j] == '\t' || raw[j] == '\n' || raw[j] == '\r') {
				j++
			}
			if j >= len(raw) || (raw[j] != '}' && raw[j] != ']') {
				out = append(out, c)
			}
		default:
			out = append(out, c)
		}
	}
	return out
}

// appendJSONString writes src as an escaped JSON string literal.
func appendJSONString(dst, src []byte) []byte {
	dst = append(dst, '"')
	for _, c := range src {
		switch c {
		case '"':
			dst = append(dst, '\\', '"')
		case '\\':
			dst = append(dst, '\\', '\\')
		case '\n':
			dst = append(dst, '\\', 'n')
		case '\r':
			dst = append(dst, '\\', 'r')
		case '\t':
			dst = append(dst, '\\', 't')
		case '\b':
			dst = append(dst, '\\', 'b')
		case '\f':
			dst = append(dst, '\\', 'f')
		default:
			if c < 0x20 {
				dst = append(dst, fmt.Sprintf("\\u%04x", c)...)
				continue
			}
			dst = append(dst, c)
		}
	}
	return append(dst, '"')
}
