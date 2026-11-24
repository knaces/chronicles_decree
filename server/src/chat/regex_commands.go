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
var imageFocusTerms = map[string]string{
	"free": "free", "freefocus": "free",
	"blank": "blank", "none": "blank",
	"env": "env", "environment": "env",
	"user":   "user",
	"npc":    "npc",
	"active": "active", "participant": "active", "target": "active",
}

// parseImageCommand mirrors the composer:
//
//	/image <prompt>   direct (raw/text are hidden aliases)
//	/img <term|text>  two-step; a known term uses its reference text, anything
//	                  else is the focus instruction itself.
func parseImageCommand(raw string) (ImagePromptRequest, bool) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ImagePromptRequest{}, false
	}
	if strings.HasPrefix(text, "/") {
		text = strings.TrimSpace(text[1:])
	}
	head, rest := splitCommand(text)
	switch strings.ToLower(head) {
	case "image":
		if rest == "" {
			return ImagePromptRequest{}, false
		}
		first, tail := splitCommand(rest)
		if first == "raw" || first == "text" {
			if tail == "" {
				return ImagePromptRequest{}, false
			}
			return ImagePromptRequest{Mode: "raw", Prompt: tail}, true
		}
		return ImagePromptRequest{Mode: "raw", Prompt: rest}, true
	case "img":
		if rest == "" {
			return ImagePromptRequest{}, true // default focus
		}
		if term, ok := imageFocusTerms[strings.ToLower(rest)]; ok {
			return ImagePromptRequest{Focus: term}, true
		}
		return ImagePromptRequest{FocusText: rest}, true
	}
	return ImagePromptRequest{}, false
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
		case "image", "img":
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
