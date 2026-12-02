// Image prompt construction: generation resolution and textgen messages.
package chat

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/promptscope"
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
	return api.IsLocalHost(parsed.Hostname())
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

// imageTextMessages builds the image-textgen profile. It stays on the user
// surface: the scenario instruction applies only when its scope includes
// user, and no dedicated image surface exists.
func (m *Manager) imageTextMessages(ctx context.Context, chatID int64, settings ImageSettings, native bool, imageModel string, connID int64) (profilePrompt, error) {
	history, err := m.buildImageHistoryBlocks(ctx, chatID, settings)
	if err != nil {
		return profilePrompt{}, err
	}
	scenario := ""
	if m.universes != nil {
		if st, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
			if card, ok := m.universes.Get(st[SettingUniverse]); ok {
				if sc, ok := card.Scenario(st[SettingScenario]); ok &&
					sc.Scope.Includes(promptscope.User) {
					scenario = sc.Instruction
				}
			}
		}
	}
	pre := strings.TrimSpace(settings.TextgenPre)
	if native {
		pre = nativeImagePre
	}
	style := strings.TrimSpace(settings.Style)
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
	// Expand the image model before hashing so the profile hash describes the
	// exact stable blocks; prompt.Rules.ImageModel covers any remaining token
	// in history.
	pre = macros.ExpandImageModel(pre, imageModel)
	style = macros.ExpandImageModel(style, imageModel)
	scenario = macros.ExpandImageModel(scenario, imageModel)
	focus = macros.ExpandImageModel(focus, imageModel)

	trimPrefix := 0
	for _, text := range []string{pre, style, scenario} {
		if text != "" {
			trimPrefix++
		}
	}
	plan := scroll.ProfilePlan{
		Kind: scroll.ProfileImageTextgen, Surface: promptscope.User,
		ConnID: connID, ImageModel: imageModel,
		Pre: pre, Style: style, Scenario: scenario, Turns: history, Focus: focus,
		TrimPrefix: trimPrefix, HashPrefix: trimPrefix,
	}
	return m.renderProfile(ctx, chatID, plan), nil
}

// expandImageModel is the shared macros rule. Kept as a chat-local alias so
// existing image call sites read the same name.
func expandImageModel(text, model string) string {
	return macros.ExpandImageModel(text, model)
}

func (m *Manager) buildImageHistoryBlocks(ctx context.Context, chatID int64, settings ImageSettings) ([]scroll.Block, error) {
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
	return filtered, nil
}

// imageFocusPrefix makes the focus slot unambiguous and subject-neutral. It
// applies equally to a predefined focus reference and user-supplied /img text.
const imageFocusPrefix = "Image focus: "

// imageFocusAliases is the single focus table: base terms and legacy aliases
// all map to the short canonical term. Prompt focus slots, /img, and regex
// image commands resolve through canonicalFocus.
var imageFocusAliases = map[string]string{
	"free": "free", "freefocus": "free",
	"blank": "blank", "none": "blank",
	"env": "env", "environment": "env",
	"user":   "user",
	"npc":    "npc",
	"active": "active", "participant": "active", "target": "active",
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

// canonicalFocus maps aliases to the short canonical term. Empty focus means
// free; any other unmatched value is custom text, not a focus term.
func canonicalFocus(focus string) string {
	focus = strings.ToLower(strings.TrimSpace(focus))
	if focus == "" {
		return "free"
	}
	return imageFocusAliases[focus]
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
