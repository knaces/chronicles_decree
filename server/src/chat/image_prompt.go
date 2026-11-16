// Image prompt construction: generation resolution and textgen messages.
package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/media"
	"chronicles-decree/server/src/scroll"
)

func (m *Manager) resolveImageGeneration(ctx context.Context, connID int64) (*generation, error) {
	if err := m.validateImageConnection(ctx, connID); err != nil {
		return nil, err
	}
	rc, err := m.apis.ResolveConnection(ctx, connID)
	if err != nil {
		return nil, err
	}
	var secret string
	if rc.SecretName != "" {
		if m.secrets == nil {
			return nil, fmt.Errorf("chat: secret store not wired")
		}
		secret, err = m.secrets.Get(ctx, rc.SecretName)
		if err != nil {
			return nil, err
		}
	}
	return &generation{rc: rc, secret: secret, opts: chatOptionsFrom(rc.Params)}, nil
}

func (m *Manager) resolveImageTextGeneration(ctx context.Context, chatID int64, settings ImageSettings) (*generation, error) {
	if settings.ImageTextConnection < 1 {
		return m.prepareGenerationFor(ctx, chatID, 0)
	}
	if err := m.validateImageTextConnection(ctx, settings.ImageTextConnection); err != nil {
		return nil, err
	}
	rc, err := m.apis.ResolveConnection(ctx, settings.ImageTextConnection)
	if err != nil {
		return nil, err
	}
	var secret string
	if rc.SecretName != "" {
		if m.secrets == nil {
			return nil, fmt.Errorf("chat: secret store not wired")
		}
		secret, err = m.secrets.Get(ctx, rc.SecretName)
		if err != nil {
			return nil, err
		}
	}
	return &generation{rc: rc, secret: secret, opts: chatOptionsFrom(rc.Params)}, nil
}

// runImageJob executes one queued image job.

func (m *Manager) imageTextMessages(ctx context.Context, chatID int64, settings ImageSettings) ([]api.Message, error) {
	history, err := m.buildImageHistoryMessages(ctx, chatID, settings)
	if err != nil {
		return nil, err
	}
	scenario := ""
	if m.universes != nil {
		if st, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
			if card, ok := m.universes.Get(st[SettingUniverse]); ok {
				if sc, ok := card.Scenario(st[SettingScenario]); ok {
					scenario = sc.Instruction
				}
			}
		}
	}
	var msgs []api.Message
	if pre := strings.TrimSpace(settings.TextgenPre); pre != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: pre})
	}
	if style := strings.TrimSpace(settings.Style); style != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: style})
	}
	if scenario != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: scenario})
	}
	msgs = append(msgs, history...)
	focus := focusDirective(settings.Focus, settings.FocusText)
	if post := strings.TrimSpace(settings.TextgenPost); post != "" {
		focus = post + "\n\n" + focus
	}
	msgs = append(msgs, api.Message{Role: "user", Content: focus})
	return msgs, nil
}

func (m *Manager) buildImageHistoryMessages(ctx context.Context, chatID int64, settings ImageSettings) ([]api.Message, error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return nil, err
	}
	type item struct {
		block scroll.Block
		tok   int
	}
	var items []item
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceSummaryHead || b.Source == scroll.SourceChatTurn {
			items = append(items, item{block: b, tok: b.Tokens})
		}
	}
	// max(tokens, turns): include until BOTH minimums are satisfied.
	tokens, turns := 0, 0
	start := len(items)
	for start > 0 && (tokens < settings.MaxTokens || turns < settings.MaxTurns) {
		start--
		tokens += items[start].tok
		turns++
	}
	filtered := make([]scroll.Block, 0, len(items)-start)
	for _, it := range items[start:] {
		filtered = append(filtered, it.block)
	}
	names, err := m.partyNames(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return messagesFromPayload(scroll.Payload{Blocks: filtered}, names, m.regexEngine(ctx, chatID), m.profileName(ctx)), nil
}

func focusDirective(focus, text string) string {
	if strings.TrimSpace(text) != "" {
		return "Focus: " + strings.TrimSpace(text)
	}
	switch focus {
	case "environment":
		return "Focus on the environment and setting."
	case "user":
		return "Focus on the user's character."
	case "npc":
		return "Focus on the party member named in the scene."
	case "target":
		return "Focus on the most important target or subject in the scene."
	default:
		return "Focus on the most visually interesting element of the current scene."
	}
}

func applyPromptTemplate(tmpl, prompt string) string {
	if strings.TrimSpace(tmpl) == "" {
		return ""
	}
	return strings.ReplaceAll(tmpl, "{{prompt}}", prompt)
}

func imageOptionsFrom(params map[string]any) api.ImageOptions {
	var opts api.ImageOptions
	raw, ok := params[api.SectionImage]
	if !ok || raw == nil {
		return opts
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return opts
	}
	_ = json.Unmarshal(b, &opts)
	return opts
}

// extensionForMIME maps a provider MIME type to an image file extension
// (unknown types fall back to PNG).
func extensionForMIME(mime string) string {
	if ext := media.ExtensionForMIME(mime); ext != "" {
		return ext
	}
	return ".png"
}
