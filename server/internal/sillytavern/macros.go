package sillytavern

import (
	"fmt"
	"regexp"
	"strings"
)

// macroPattern matches one SillyTavern macro. Names are case-insensitive and
// may carry surrounding space or arguments.
var macroPattern = regexp.MustCompile(`\{\{([^{}]*)\}\}`)

// nativeMacros are the runtime macros this program expands itself.
var nativeMacros = map[string]bool{
	"user": true, "universe": true, "self": true, "party": true,
	"allparty": true, "allnotuser": true, "firstnotuser": true, "image_model": true,
}

// legacyMacros are the angle-bracket names older cards still use.
var legacyMacros = strings.NewReplacer(
	"<USER>", "{{user}}", "<user>", "{{user}}",
	"<BOT>", "{{char}}", "<bot>", "{{char}}",
	"<CHAR>", "{{char}}", "<char>", "{{char}}",
)

// exampleStart matches the marker that separates example dialogues.
var exampleStart = regexp.MustCompile(`(?i)\s*<START>\s*`)

// mapExample maps the example dialogues and turns their <START> separators,
// which only SillyTavern interprets, into plain dividers.
func mapExample(text string, warn *warningLog) string {
	var parts []string
	for _, part := range exampleStart.Split(text, -1) {
		if part = mapMacros(part, "{{self}}", warn); part != "" {
			parts = append(parts, part)
		}
	}
	return strings.Join(parts, "\n\n---\n\n")
}

// mapMacros rewrites SillyTavern macros to native ones: {{char}} becomes char,
// legacy <USER>/<BOT>/<CHAR> names map like their macro, {{original}} is removed (there is no overridden prompt to splice in), native
// names are normalized to their canonical spelling, and every other macro
// stays literal with a warning.
func mapMacros(text, char string, warn *warningLog) string {
	return strings.TrimSpace(macroPattern.ReplaceAllStringFunc(legacyMacros.Replace(text), func(token string) string {
		inner := strings.TrimSpace(token[2 : len(token)-2])
		name := strings.ToLower(inner)
		switch {
		case name == "char":
			return char
		case name == "original":
			warn.add("{{original}} removed")
			return ""
		case nativeMacros[name]:
			return "{{" + name + "}}"
		}
		if cut := strings.IndexAny(inner, ": \t\r\n"); cut > 0 {
			inner = inner[:cut]
		}
		warn.add(fmt.Sprintf("macro {{%s}} is not supported; left as text", inner))
		return token
	}))
}

func mapGreetings(greetings []string, warn *warningLog) []string {
	out := make([]string, 0, len(greetings))
	for _, greeting := range greetings {
		if greeting = mapMacros(greeting, "{{universe}}", warn); greeting != "" {
			out = append(out, greeting)
		}
	}
	return out
}

// loreMacros maps {{char}} for one lorebook destination: textChar replaces it
// in entry text and keyChar in keywords. A blank keyChar means the book has no
// character name to match on.
type loreMacros struct {
	textChar string
	keyChar  string
}

func (m loreMacros) text(text string, warn *warningLog) string {
	return mapMacros(text, m.textChar, warn)
}

// keyword maps one trigger keyword. Keywords expand {{self}} only, so a
// keyword left with any other macro can never match and is dropped.
func (m loreMacros) keyword(text string, warn *warningLog) string {
	char := m.keyChar
	if char == "" {
		char = "{{universe}}"
	}
	mapped := mapMacros(text, char, warn)
	for _, token := range macroPattern.FindAllString(mapped, -1) {
		if token != m.keyChar {
			warn.add(fmt.Sprintf("lore keyword %q uses a macro keywords cannot expand; ignored", strings.TrimSpace(text)))
			return ""
		}
	}
	return mapped
}
