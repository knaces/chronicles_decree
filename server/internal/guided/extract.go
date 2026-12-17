package guided

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"

	"chronicles-decree/server/internal/jsonschema"
)

// ExtractFailure describes a typed guided output extraction failure.
type ExtractFailure struct {
	Message   string
	Truncated bool
	Cause     string // unbalanced | unbalanced_fence | malformed | empty | not_object
}

// ExtractObject extracts one balanced JSON object from a model response. It
// supports raw JSON, fenced code blocks (```json ... ```), and JSONC comments
// or trailing commas. Leading/trailing prose outside the object is ignored.
func ExtractObject(raw string) (map[string]any, *ExtractFailure) {
	trimmed := strings.TrimSpace(strings.TrimPrefix(raw, "\ufeff"))
	if trimmed == "" {
		return nil, &ExtractFailure{Message: "guided output was empty", Truncated: false, Cause: "empty"}
	}
	candidate, fenceFailure := extractCandidate(trimmed)
	if fenceFailure != nil {
		return nil, fenceFailure
	}
	if candidate == "" {
		return nil, &ExtractFailure{Message: "guided output contained no JSON object", Truncated: false, Cause: "malformed"}
	}
	start := strings.Index(candidate, "{")
	if start < 0 {
		return nil, &ExtractFailure{Message: "guided output is not a JSON object", Truncated: false, Cause: "not_object"}
	}
	end, balanced := balancedObjectEnd(candidate[start:])
	if !balanced {
		return nil, &ExtractFailure{
			Message:   "guided output JSON object is truncated or unbalanced",
			Truncated: true,
			Cause:     "unbalanced",
		}
	}
	objectText := candidate[start : start+end]
	value, parseErr := parseJSONObject(objectText)
	if parseErr != nil {
		return nil, &ExtractFailure{
			Message:   fmt.Sprintf("guided output is not valid JSON: %v", parseErr),
			Truncated: false,
			Cause:     "malformed",
		}
	}
	return value, nil
}

// extractCandidate returns the text to search for a JSON object, unwrapping a
// fenced code block when present.
func extractCandidate(text string) (string, *ExtractFailure) {
	fence := strings.Index(text, "```")
	if fence < 0 {
		return text, nil
	}
	rest := text[fence+3:]
	// Skip the optional language token on the opening fence line.
	if newline := strings.Index(rest, "\n"); newline >= 0 {
		firstLine := strings.TrimSpace(rest[:newline])
		if firstLine == "" || isFenceLanguage(firstLine) {
			rest = rest[newline+1:]
		}
	} else {
		// Fence with no body at all.
		return "", &ExtractFailure{Message: "guided output fence is unclosed", Truncated: true, Cause: "unbalanced_fence"}
	}
	closeIdx := strings.Index(rest, "```")
	if closeIdx < 0 {
		return "", &ExtractFailure{Message: "guided output fence is unclosed", Truncated: true, Cause: "unbalanced_fence"}
	}
	return strings.TrimSpace(rest[:closeIdx]), nil
}

func isFenceLanguage(token string) bool {
	for _, r := range token {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' || r == '+') {
			return false
		}
	}
	return token != ""
}

// balancedObjectEnd returns the index just past the balanced object starting
// at text[0] ('{'), respecting JSON strings and escapes.
func balancedObjectEnd(text string) (int, bool) {
	depth := 0
	inString := false
	escaped := false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			switch ch {
			case '\\':
				escaped = true
			case '"':
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i + 1, true
			}
		}
	}
	return 0, false
}

// parseJSONObject parses one strict JSON object, falling back to JSONC
// (comments and trailing commas) when strict parsing fails.
func parseJSONObject(text string) (map[string]any, error) {
	trimmed := strings.TrimSpace(text)
	if value, err := decodeStrictObject(trimmed); err == nil {
		return value, nil
	}
	sanitized, err := stripJSONC(trimmed)
	if err != nil {
		return nil, err
	}
	return decodeStrictObject(sanitized)
}

func decodeStrictObject(text string) (map[string]any, error) {
	dec := json.NewDecoder(strings.NewReader(text))
	var value any
	if err := dec.Decode(&value); err != nil {
		return nil, err
	}
	if err := ensureTrailingEOF(dec); err != nil {
		return nil, err
	}
	obj, ok := value.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("expected a JSON object, got %s", jsonschema.TypeName(value))
	}
	return obj, nil
}

func ensureTrailingEOF(dec *json.Decoder) error {
	var extra any
	err := dec.Decode(&extra)
	if err == io.EOF {
		return nil
	}
	if err == nil {
		return fmt.Errorf("unexpected trailing data after JSON value")
	}
	return fmt.Errorf("unexpected trailing data after JSON value")
}

// stripJSONC removes // and /* */ comments and trailing commas before } or ]
// outside JSON strings.
func stripJSONC(text string) (string, error) {
	var b strings.Builder
	b.Grow(len(text))
	inString := false
	escaped := false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if inString {
			b.WriteByte(ch)
			if escaped {
				escaped = false
				continue
			}
			switch ch {
			case '\\':
				escaped = true
			case '"':
				inString = false
			}
			continue
		}
		if ch == '"' {
			inString = true
			b.WriteByte(ch)
			continue
		}
		if ch == '/' && i+1 < len(text) {
			switch text[i+1] {
			case '/':
				i += 2
				for i < len(text) && text[i] != '\n' {
					i++
				}
				if i < len(text) {
					b.WriteByte('\n')
				}
				continue
			case '*':
				closeRel := strings.Index(text[i+2:], "*/")
				if closeRel < 0 {
					return "", fmt.Errorf("unterminated block comment")
				}
				i = i + 2 + closeRel + 1
				continue
			}
		}
		if ch == ',' {
			// Look ahead past whitespace/comments for a closing bracket.
			j := i + 1
			for j < len(text) {
				c := text[j]
				if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
					j++
					continue
				}
				if c == '/' && j+1 < len(text) && text[j+1] == '/' {
					j += 2
					for j < len(text) && text[j] != '\n' {
						j++
					}
					continue
				}
				if c == '/' && j+1 < len(text) && text[j+1] == '*' {
					closeRel := strings.Index(text[j+2:], "*/")
					if closeRel < 0 {
						return "", fmt.Errorf("unterminated block comment")
					}
					j = j + 2 + closeRel + 2
					continue
				}
				break
			}
			if j < len(text) && (text[j] == '}' || text[j] == ']') {
				continue
			}
		}
		b.WriteByte(ch)
	}
	if inString {
		return "", fmt.Errorf("unterminated JSON string")
	}
	return b.String(), nil
}
