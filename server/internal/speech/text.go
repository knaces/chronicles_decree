package speech

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The first part is short so the sound starts early; later parts are longer so
// the voice keeps its flow. Both are in characters and cut at sentence ends.
const (
	firstPartChars = 160
	partChars      = 400
)

// Read modes (setting speech.read).
const (
	ReadAll      = "all"
	ReadDialogue = "dialogue"
)

// Part is one piece of text spoken in one voice ("" = the connection's own).
type Part struct {
	Voice string
	Text  string
}

var (
	codeFence   = regexp.MustCompile("(?s)```.*?(?:```|$)")
	comment     = regexp.MustCompile(`(?s)<!--.*?-->`)
	htmlTag     = regexp.MustCompile(`</?[a-zA-Z][^<>]*>`)
	picture     = regexp.MustCompile(`!\[[^\]]*\]\([^)]*\)`)
	link        = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)
	rule        = regexp.MustCompile(`(?m)^[ \t]*(?:[-*_][ \t]*){3,}$`)
	lineMark    = regexp.MustCompile(`(?m)^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+`)
	emphasis    = regexp.MustCompile("\\*+|~~|`+")
	underBefore = regexp.MustCompile(`(^|[^\pL\pN_])_+`)
	underAfter  = regexp.MustCompile(`_+([^\pL\pN_]|$)`)
	spaces      = regexp.MustCompile(`[ \t]+`)
	lineBreaks  = regexp.MustCompile(`\s*\n\s*`)
)

// plainText removes what is written for the eye: markup, code, pictures.
func plainText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	for _, re := range []*regexp.Regexp{codeFence, comment, htmlTag, picture, rule, lineMark} {
		s = re.ReplaceAllString(s, "")
	}
	s = link.ReplaceAllString(s, "$1")
	s = emphasis.ReplaceAllString(s, "")
	s = underBefore.ReplaceAllString(s, "$1")
	s = underAfter.ReplaceAllString(s, "$1")
	s = spaces.ReplaceAllString(s, " ")
	return strings.TrimSpace(lineBreaks.ReplaceAllString(s, "\n"))
}

var closingQuote = map[rune]rune{'"': '"', '“': '”', '«': '»', '「': '」', '『': '』'}

type passage struct {
	text     string
	dialogue bool
}

// passages splits plain text into quoted speech and the rest. A quote left open
// ends with its paragraph, so one stray mark cannot flip the whole reply.
func passages(s string) []passage {
	var out []passage
	add := func(text string, dialogue bool) {
		if strings.TrimSpace(text) != "" {
			out = append(out, passage{text, dialogue})
		} else if len(out) > 0 {
			out[len(out)-1].text += text
		}
	}
	for _, paragraph := range strings.SplitAfter(s, "\n") {
		start, closing := 0, rune(0)
		for i, r := range paragraph {
			switch {
			case closing != 0 && r == closing:
				end := i + utf8.RuneLen(r)
				add(paragraph[start:end], true)
				start, closing = end, 0
			case closing == 0 && closingQuote[r] != 0:
				add(paragraph[start:i], false)
				start, closing = i, closingQuote[r]
			}
		}
		add(paragraph[start:], closing != 0)
	}
	return out
}

// Split turns a row's text into the parts to speak, in order. Text outside
// quotes uses the narrator voice when there is one.
func Split(text, read, voice, narrator string) []Part {
	text = plainText(text)
	if narrator == "" {
		narrator = voice
	}
	var spoken []Part
	if read != ReadDialogue && narrator == voice {
		spoken = []Part{{voice, text}}
	} else {
		for _, p := range passages(text) {
			switch {
			case p.dialogue:
				spoken = append(spoken, Part{voice, p.text})
			case read != ReadDialogue:
				spoken = append(spoken, Part{narrator, p.text})
			}
		}
	}
	var out []Part
	var cur Part
	flush := func() {
		if strings.ContainsFunc(cur.Text, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }) {
			out = append(out, Part{cur.Voice, strings.TrimSpace(cur.Text)})
		}
		cur = Part{}
	}
	for _, p := range spoken {
		if cur.Text != "" && cur.Voice != p.Voice {
			flush()
		}
		if cur.Text != "" && read == ReadDialogue && !strings.HasSuffix(cur.Text, "\n") {
			cur.Text += " "
		}
		for _, piece := range sentences(p.Text) {
			limit := partChars
			if len(out) == 0 {
				limit = firstPartChars
			}
			if cur.Text != "" && utf8.RuneCountInString(cur.Text)+utf8.RuneCountInString(piece) > limit {
				flush()
			}
			cur.Voice = p.Voice
			cur.Text += piece
		}
	}
	flush()
	return out
}

// sentences cuts text after each sentence or line, and cuts a longer run at a
// space. Joined, the pieces are the text again.
func sentences(s string) []string {
	var out []string
	runes := []rune(s)
	start, space := 0, -1
	cut := func(end int) {
		if end > start {
			out = append(out, string(runes[start:end]))
		}
		start, space = end, -1
	}
	for i := 0; i < len(runes); i++ {
		switch r := runes[i]; {
		case r == '\n', strings.ContainsRune("。！？", r):
			cut(i + 1)
			continue
		case unicode.IsSpace(r):
			if endsSentence(runes[start:i]) {
				cut(i + 1)
				continue
			}
			space = i
		}
		if i+1-start >= partChars {
			if space > start {
				cut(space + 1)
			} else {
				cut(i + 1)
			}
		}
	}
	cut(len(runes))
	return out
}

func endsSentence(runes []rune) bool {
	for i := len(runes) - 1; i >= 0; i-- {
		switch r := runes[i]; {
		case strings.ContainsRune(".!?…", r):
			return true
		case !strings.ContainsRune("\"'”’»)]」』", r):
			return false
		}
	}
	return false
}
