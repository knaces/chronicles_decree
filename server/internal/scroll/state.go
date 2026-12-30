package scroll

import (
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/script"
)

// promptState fills {{= expression }} in the text that follows the history:
// post instructions and transient lore. Cached text never reads it, because a
// value that changes every turn would drop the prefix.
type promptState struct {
	records  func(character string) (map[string]any, error)
	values   map[string]map[string]any // by character
	reply    map[string]any
	pictures func(character string) ([]pictures.Gallery, error)
	music    func() (moods []string, now string, err error)
	playing  map[string]any
	shown    map[string][]pictures.Gallery // by character
	warnings []string
}

const cachedPlaceholderWarning = script.Open + " " + script.Close + " works only in post instructions and transient lore; the cached text of this prompt has one that was sent as written"

// newPromptState reads the chat's records when the first expression asks for
// them. history is what the call sees before its main message.
func newPromptState(ext *ExtensionSnapshot, history []Row) *promptState {
	s := &promptState{reply: map[string]any{"choices": offeredChoices(history)}}
	if ext != nil {
		s.records, s.pictures, s.music = ext.Values, ext.Galleries, ext.Music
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

func (s *promptState) lookup(character, name string) (any, bool, error) {
	values, ok := s.values[character]
	if !ok {
		if s.records != nil {
			var err error
			if values, err = s.records(character); err != nil {
				return nil, false, err
			}
		}
		if s.values == nil {
			s.values = map[string]map[string]any{}
		}
		s.values[character] = values
	}
	if value, ok := values[name]; ok {
		return value, true, nil
	}
	switch name {
	case "reply":
		return s.reply, true, nil
	case "music":
		playing, err := s.moods()
		return playing, true, err
	}
	return nil, false, nil
}

// moods is what {{= music }} shows: the moods the story may choose from, none
// while it may not, and what plays now. It is read once for a prompt.
func (s *promptState) moods() (map[string]any, error) {
	if s.playing != nil {
		return s.playing, nil
	}
	list, now := []any{}, ""
	if s.music != nil {
		moods, playing, err := s.music()
		if err != nil {
			return nil, err
		}
		for _, mood := range moods {
			list = append(list, mood)
		}
		now = playing
	}
	s.playing = map[string]any{"moods": list, "now": now}
	return s.playing, nil
}

// galleries reads the galleries once for a prompt.
func (s *promptState) galleries(character string) ([]pictures.Gallery, error) {
	held, ok := s.shown[character]
	if ok || s.pictures == nil {
		return held, nil
	}
	held, err := s.pictures(character)
	if err != nil {
		return nil, err
	}
	if s.shown == nil {
		s.shown = map[string][]pictures.Gallery{}
	}
	s.shown[character] = held
	return held, nil
}

// fill replaces the expressions in text. One that fails is left out with a
// warning: a mistake in a card must not stop the reply. Results are not read
// again, and there is no chance here, so equal state gives equal text.
func (s *promptState) fill(text string) string { return s.fillFor("", text) }

// fillFor is fill for a text of one character.
func (s *promptState) fillFor(character, text string) string {
	if s == nil || !strings.Contains(text, script.Open) {
		return text
	}
	env := pictures.InScript(script.Env{Lookup: func(name string) (any, bool, error) { return s.lookup(character, name) }},
		func() ([]pictures.Gallery, error) { return s.galleries(character) })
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
