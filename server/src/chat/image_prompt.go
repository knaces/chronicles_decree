// Image prompt construction: generation resolution and textgen messages.
package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
)

func (m *Manager) resolveImageGeneration(ctx context.Context, connID int64) (*generation, error) {
	gen, err := m.resolveConnection(ctx, connID, useImage)
	if err != nil {
		return nil, err
	}
	return requireImageAuth(gen)
}

// requireImageAuth rejects a *remote* image target with no API key. Local and
// private endpoints are allowed to be unauthenticated; a public host without
// a secret only produces a provider 401, which is a configuration error the
// UI can route to the connection editor.
func requireImageAuth(gen *generation) (*generation, error) {
	if gen == nil {
		return nil, fmt.Errorf("%w: image target could not be resolved", apperr.ErrNotConfigured)
	}
	if strings.TrimSpace(gen.secret) == "" &&
		!strings.EqualFold(strings.TrimSpace(gen.rc.AuthScheme), "none") &&
		!isLocalProviderBase(gen.rc.Connection) {
		return nil, fmt.Errorf(
			"%w: image connection %s has no API key — add a secret to its provider endpoint, or set that endpoint's auth scheme to none for an unauthenticated local server",
			apperr.ErrNotConfigured, quoteName(gen.rc.Name))
	}
	return gen, nil
}

// isLocalProviderBase reports loopback/private/link-local/.local hosts, where
// an unauthenticated request is a legitimate setup.
func isLocalProviderBase(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	host := parsed.Hostname()
	if host == "" || strings.EqualFold(host, "localhost") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
	}
	return strings.HasSuffix(strings.ToLower(host), ".local")
}

func quoteName(name string) string {
	if strings.TrimSpace(name) == "" {
		return "target"
	}
	return fmt.Sprintf("%q", name)
}

func (m *Manager) resolveImageTextGeneration(ctx context.Context, chatID int64, settings ImageSettings) (*generation, error) {
	if settings.ImageTextConnection < 1 {
		return m.prepareGenerationFor(ctx, chatID, 0)
	}
	return m.resolveConnection(ctx, settings.ImageTextConnection, useImageText)
}

// runImageJob executes one queued image job.

func (m *Manager) imageTextMessages(ctx context.Context, chatID int64, settings ImageSettings, native bool, imageModel string) ([]api.Message, error) {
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
	pre := strings.TrimSpace(settings.TextgenPre)
	if native {
		pre = nativeImagePre
	}
	if pre != "" {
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
	if native {
		focus = nativeImageDirective + "\n\n" + focus
	} else if post := strings.TrimSpace(settings.TextgenPost); post != "" {
		focus = post + "\n\n" + focus
	}
	msgs = append(msgs, api.Message{Role: "user", Content: focus})
	// The configured pre/style/post and focus text can use prompt macros too.
	rules := m.promptRules(ctx, chatID)
	for i := range msgs {
		content := macros.ExpandAll(msgs[i].Content, rules.User, rules.Roster, rules.RosterHasUser)
		content = macros.ExpandUniverse(content, rules.Universe)
		msgs[i].Content = expandImageModel(content, imageModel)
	}
	return msgs, nil
}

// expandImageModel replaces {{image_model}} with the image target's model id.
// It is available to style, pre/post, focus text, templates, and the generated
// prompt template — anywhere the image request text is authored.
func expandImageModel(text, model string) string {
	if !strings.Contains(text, "{{image_model}}") {
		return text
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = "the configured image model"
	}
	return strings.ReplaceAll(text, "{{image_model}}", model)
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
	return m.renderMessages(ctx, chatID, filtered, 0, 0, regex.InboundUniverseToUser).Messages, nil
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

// applyPromptTemplate inserts the generated description into the image
// prompt template. A template without {{prompt}} is treated as a style
// prefix, so the generated description is never silently dropped. An empty
// template passes the description through unchanged.
func applyPromptTemplate(tmpl, prompt string) string {
	tmpl = strings.TrimSpace(tmpl)
	prompt = strings.TrimSpace(prompt)
	if tmpl == "" {
		return prompt
	}
	if strings.Contains(tmpl, "{{prompt}}") {
		return strings.ReplaceAll(tmpl, "{{prompt}}", prompt)
	}
	if prompt == "" {
		return tmpl
	}
	return strings.TrimSpace(tmpl + ", " + prompt)
}

// renderNegativePrompt resolves {{prompt}} in a negative prompt but never
// appends the positive description: a negative template is exclusions only.
func renderNegativePrompt(tmpl, prompt string) string {
	tmpl = strings.TrimSpace(tmpl)
	if tmpl == "" {
		return ""
	}
	return strings.ReplaceAll(tmpl, "{{prompt}}", strings.TrimSpace(prompt))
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
