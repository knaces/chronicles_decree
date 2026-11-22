package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/regex"
)

// Regex commands are the action half of a rule: the match is replaced in the
// text and each match additionally runs one supported prompt command. Image
// generation is the only server-side command today; a rule can therefore
// replace a model-emitted <image>...</image> block with nothing and queue a
// raw image from its capture group.
var imageFocusWords = map[string]bool{
	"freefocus": true, "environment": true, "user": true, "npc": true, "target": true,
}

// runRegexCommands executes supported commands and returns how many jobs were
// queued. Unsupported commands and generation failures are ignored: a command
// is a best-effort side effect and never fails the reply that produced it.
func (m *Manager) runRegexCommands(ctx context.Context, chatID int64, anchor *int64, commands []regex.Command) int {
	queued := 0
	for _, command := range commands {
		req, ok := parseImageCommand(command.Text)
		if !ok {
			continue
		}
		req.TurnID = anchor
		if _, _, err := m.StartImage(ctx, chatID, req, "auto"); err == nil {
			queued++
		}
	}
	return queued
}

// parseImageCommand mirrors the composer's /image family for regex commands:
// a leading slash is optional, and `/image raw $1` is the usual trigger form.
func parseImageCommand(raw string) (ImagePromptRequest, bool) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ImagePromptRequest{}, false
	}
	if strings.HasPrefix(text, "/") {
		text = strings.TrimSpace(text[1:])
	}
	head, rest := splitCommand(text)
	if !strings.EqualFold(head, "image") {
		return ImagePromptRequest{}, false
	}
	if rest == "" {
		return ImagePromptRequest{}, true // scene mode with inherited focus
	}
	first, tail := splitCommand(rest)
	switch strings.ToLower(first) {
	case "raw", "text":
		if tail == "" {
			return ImagePromptRequest{}, false
		}
		return ImagePromptRequest{Mode: "raw", Prompt: tail}, true
	case "scene":
		return sceneImageRequest(tail, ""), true
	}
	if imageFocusWords[strings.ToLower(first)] {
		return sceneImageRequest(tail, first), true
	}
	// A bare prompt is direct text-to-image, matching the composer.
	return ImagePromptRequest{Mode: "raw", Prompt: rest}, true
}

// sceneImageRequest parses the scene mode's optional focus keyword.
func sceneImageRequest(text, explicitFocus string) ImagePromptRequest {
	rest := strings.TrimSpace(text)
	focus := explicitFocus
	if focus == "" {
		first, tail := splitCommand(rest)
		if imageFocusWords[strings.ToLower(first)] {
			focus = first
			rest = tail
		}
	}
	return ImagePromptRequest{Focus: focus, FocusText: rest}
}

// splitCommand splits at the first whitespace run and trims both sides.
func splitCommand(text string) (string, string) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", ""
	}
	index := strings.IndexAny(text, " \t\r\n")
	if index < 0 {
		return text, ""
	}
	return text[:index], strings.TrimSpace(text[index:])
}
