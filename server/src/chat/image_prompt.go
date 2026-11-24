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
	focus := focusDirective(settings.Focus, settings.FocusText, settings.FocusInstructions)
	if native {
		if focus == "" {
			focus = nativeImageDirective
		} else {
			focus = nativeImageDirective + "\n\n" + focus
		}
	} else if post := strings.TrimSpace(settings.TextgenPost); post != "" {
		if focus == "" {
			focus = post
		} else {
			focus += "\n\n" + post
		}
	}
	if focus != "" {
		msgs = append(msgs, api.Message{Role: "user", Content: focus})
	}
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
	return m.renderMessages(ctx, chatID, filtered, 0, 0, regex.TargetUserMessage).Messages, nil
}

// imageFocusPrefix makes the focus slot unambiguous and subject-neutral. It
// applies equally to a predefined focus reference and user-supplied /img text.
const imageFocusPrefix = "Image focus: "

// imageFocusAliases keeps the longer/legacy terms working while the short
// command tokens stay compact.
var imageFocusAliases = map[string]string{
	"freefocus":   "free",
	"environment": "env",
	"participant": "active",
	"target":      "active",
	"none":        "blank",
}

// focusDirective builds the focus slot: a predefined instruction for a known
// focus term, or the exact text supplied by /img. No subject wrapper, no extra
// instruction layer.
func focusDirective(focus, text string, instructions map[string]string) string {
	text = strings.TrimSpace(text)
	focus = strings.TrimSpace(focus)
	instruction := ""
	if text != "" {
		// Explicit text is the custom focus instruction.
		instruction = text
	} else if term := canonicalFocus(focus); term != "" {
		instruction = strings.TrimSpace(instructions[term])
	} else {
		// A non-term focus value is itself custom instruction text.
		instruction = focus
	}
	instruction = strings.TrimSpace(instruction)
	if instruction == "" {
		return ""
	}
	return imageFocusPrefix + instruction
}

// canonicalFocus maps aliases to the short canonical term. Empty means the
// value is custom text, not a focus term.
func canonicalFocus(focus string) string {
	focus = strings.ToLower(strings.TrimSpace(focus))
	if focus == "" {
		return "free"
	}
	if alias, ok := imageFocusAliases[focus]; ok {
		return alias
	}
	switch focus {
	case "free", "blank", "env", "user", "npc", "active":
		return focus
	}
	return ""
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
