package chat

import (
	"context"
	"log"
	"strings"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/regex"
)

// Regex/action commands are the action half of a rule or <db> block: the match
// is replaced in the text and the command is dispatched once per match.
// Image generation is one command; db/lastreply share the same dispatcher.
var imageFocusWords = map[string]bool{
	"freefocus": true, "environment": true, "user": true, "npc": true, "target": true,
}

// runRegexCommands executes supported commands and returns how many image jobs
// were queued. Unsupported commands and failures are ignored: a command is a
// best-effort side effect and never fails the reply that produced it.
// replyCtx supplies {{selfid}}/{{targetid}} and the target of /lastreply.
func (m *Manager) runRegexCommands(ctx context.Context, chatID int64, anchor *int64, draftKey string, commands []regex.Command, replyCtx action.ReplyContext) int {
	queued := 0
	for _, command := range commands {
		text := expandReplyCommand(command.Text, replyCtx)
		head, _ := splitCommand(strings.TrimPrefix(strings.TrimSpace(text), "/"))
		switch strings.ToLower(head) {
		case "image":
			req, ok := parseImageCommand(text)
			if !ok {
				continue
			}
			req.TurnID = anchor
			req.DraftKey = draftKey
			if _, _, err := m.StartImage(ctx, chatID, req, "auto"); err == nil {
				queued++
			}
		case "db", "lastreply":
			m.runReplyCommand(ctx, chatID, text, replyCtx)
		}
	}
	return queued
}

// runReplyCommand expands command-level context macros, executes one /db or
// /lastreply command, and records a model-side get (it has no return channel).
func (m *Manager) runReplyCommand(ctx context.Context, chatID int64, raw string, replyCtx action.ReplyContext) {
	text := expandReplyCommand(raw, replyCtx)
	result, err := m.executeReplyCommand(ctx, chatID, text, replyCtx)
	if err == nil && result.Action == "get" {
		log.Printf("chat %d: /db get turn=%d %s=%q", chatID, result.TurnID, result.Field, result.Value)
	}
}

// commandAnchor returns a turn id pointer for image anchoring, or nil when no
// anchor turn exists (the image path then falls back to the latest reply).
func commandAnchor(id int64) *int64 {
	if id <= 0 {
		return nil
	}
	return &id
}

// runGeneratedCommands runs the <db> block bodies (main and universe-reaction
// responses only) plus the from-provider rule commands. Callers invoke it
// after the draft exists so /lastreply always has a row to address.
func (m *Manager) runGeneratedCommands(ctx context.Context, chatID int64, anchor *int64, draftKey string, replyCtx action.ReplyContext, responseTarget string, blocks action.Result, commands []regex.Command) {
	if responseTarget != regex.TargetToPartyGeneration {
		// The <db> block is stripped even when its action is off, but its
		// commands only run when the chat opted in. Regex-rule commands
		// (the seeded preplan summary) are always independent of this toggle.
		if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil &&
			chatsettings.ActionEnabled(settings, chatsettings.ActionDB) {
			for _, body := range blocks.Blocks[chatsettings.ActionDB] {
				if strings.TrimSpace(body) == "" {
					continue
				}
				m.runReplyCommand(ctx, chatID, body, replyCtx)
			}
		}
	}
	m.runRegexCommands(ctx, chatID, anchor, draftKey, commands, replyCtx)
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
