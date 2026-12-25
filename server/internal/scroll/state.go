package scroll

import (
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/script"
)

// promptState fills {{= expression }} in the text that follows the history:
// post instructions and transient lore. Cached text never reads it, because a
// value that changes every turn would drop the prefix.
type promptState struct {
	records  func() (map[string]any, error)
	values   map[string]any
	reply    map[string]any
	warnings []string
}

const cachedPlaceholderWarning = script.Open + " " + script.Close + " works only in post instructions and transient lore; the cached text of this prompt has one that was sent as written"

// newPromptState reads the chat's records when the first expression asks for
// them. history is what the call sees before its main message.
func newPromptState(ext *ExtensionSnapshot, history []Row) *promptState {
	s := &promptState{reply: map[string]any{"choices": offeredChoices(history)}}
	if ext != nil {
		s.records = ext.Values
	}
	return s
}

// offeredChoices are the answers offered since the user last wrote.
func offeredChoices(history []Row) []any {
	for _, row := range slices.Backward(history) {
		if isUserRow(row) {
			break
		}
		if len(row.Choices) > 0 {
			out := make([]any, len(row.Choices))
			for i, choice := range row.Choices {
				out[i] = choice
			}
			return out
		}
	}
	return nil
}

func (s *promptState) lookup(name string) (any, bool, error) {
	if s.values == nil {
		s.values = map[string]any{}
		if s.records != nil {
			values, err := s.records()
			if err != nil {
				return nil, false, err
			}
			s.values = values
		}
	}
	if value, ok := s.values[name]; ok {
		return value, true, nil
	}
	if name == "reply" {
		return s.reply, true, nil
	}
	return nil, false, nil
}

// fill replaces the expressions in text. One that fails is left out with a
// warning: a mistake in a card must not stop the reply. Results are not read
// again, and there is no chance here, so equal state gives equal text.
func (s *promptState) fill(text string) string {
	if s == nil || !strings.Contains(text, script.Open) {
		return text
	}
	env := script.Env{Lookup: s.lookup}
	var b strings.Builder
	for {
		before, rest, found := strings.Cut(text, script.Open)
		b.WriteString(before)
		if !found {
			return b.String()
		}
		value, after, err := script.EvalPrefix(rest, script.Close, env)
		result := ""
		if err == nil && value != nil {
			result, err = script.Text(value)
		}
		if err != nil {
			s.warnings = append(s.warnings, fmt.Sprintf("%s in an instruction was left out: %v", script.Open, err))
			if after == "" {
				_, after, _ = strings.Cut(rest, script.Close)
			}
		}
		b.WriteString(result)
		text = after
	}
}

// stateWarnings reports expressions that failed or stand in cached text.
func stateWarnings(s *promptState, static []Block) []string {
	var out []string
	if s != nil {
		out = append(out, s.warnings...)
	}
	if slices.ContainsFunc(static, func(b Block) bool { return strings.Contains(b.Text, script.Open) }) {
		out = append(out, cachedPlaceholderWarning)
	}
	return out
}
