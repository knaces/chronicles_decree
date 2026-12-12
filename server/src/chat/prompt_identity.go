package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
)

// windowFor pulls one Scroll surface payload. Fake scrolls in tests may only
// implement the default ContextWindow; they fall back to the chat payload.
func (m *Manager) windowFor(ctx context.Context, chatID int64, win scroll.Window) (scroll.Payload, error) {
	type windower interface {
		Window(ctx context.Context, chatID int64, req scroll.Window) (scroll.Payload, error)
	}
	if s, ok := m.scroll.(windower); ok {
		return s.Window(ctx, chatID, win)
	}
	return m.ContextWindow(ctx, chatID)
}

// userWindow is the scene/main-reply surface pull window. main is the request's
// newest message; the zero value continues from the tail.
func userWindow(main scroll.Main) scroll.Window {
	return scroll.Window{Surface: promptscope.User, Main: main}
}

// partyWindow is the piggyback party surface (chat grouping).
func partyWindow(connID int64, main scroll.Main) scroll.Window {
	return scroll.Window{ConnID: connID, Surface: promptscope.Party, Main: main}
}

// partyShortWindow is the short party surface (party_rows grouping).
func partyShortWindow(connID int64, main scroll.Main) scroll.Window {
	return scroll.Window{
		ConnID: connID, Surface: promptscope.Party,
		Grouping: scroll.GroupPartyRows, Main: main,
	}
}

// generationIdentity is the provider cache key: base URL + secret account +
// model + the cache-affecting option variant. Connection row ids do not matter;
// editing reasoning or a router/body override starts a new provider cache.
func (m *Manager) generationIdentity(ctx context.Context, gen *generation) string {
	if gen == nil {
		return ""
	}
	account := ""
	if gen.rc.SecretName != "" && m.secrets != nil {
		if a, err := m.secrets.Account(ctx, gen.rc.SecretName); err == nil {
			account = a
		}
	}
	return gen.rc.CacheKey(account, gen.opts)
}

// sameIdentity reports whether two generations share the provider cache.
func (m *Manager) sameIdentity(ctx context.Context, a, b *generation) bool {
	if a == nil || b == nil {
		return false
	}
	return m.generationIdentity(ctx, a) == m.generationIdentity(ctx, b)
}

// partySpecializedEnabled reports the connection-level short-format switch.
func partySpecializedEnabled(rc *api.ResolvedConnection) bool {
	return rc != nil && rc.PartySpecialized != nil && rc.PartySpecialized.Enabled
}

// partySpecializedWindow returns the short-format token ceiling for a
// generation. When specialization is off, the connection's normal window
// applies.
func partySpecializedWindow(gen *generation, fallback int) int {
	if gen == nil {
		return fallback
	}
	if ps := gen.rc.PartySpecialized; ps != nil && ps.Enabled && ps.MaxWindow > 0 {
		return ps.MaxWindow
	}
	if ps := gen.rc.PartySpecialized; ps != nil && ps.Enabled && ps.MinWindow > 0 && fallback <= 0 {
		return ps.MinWindow
	}
	return fallback
}

// shortContext splits a Scroll payload into triggered lore and history for
// the short party formats. Universe instructions are intentionally excluded.
func shortContext(blocks []scroll.Block) (lore, history []scroll.Block) {
	for _, b := range blocks {
		switch b.Source {
		case scroll.SourceLorebookBaked, scroll.SourceLorebookAppend, scroll.SourceLorebookTransient:
			lore = append(lore, b)
		case scroll.SourceSummaryHead, scroll.SourceChatTurn:
			history = append(history, b)
		}
	}
	return lore, history
}

// profilePrompt is one built profile shape plus the window that identifies its
// cache entry. Callers apply hints and store the response id from this value;
// they never pull a second payload.
type profilePrompt struct {
	messages []api.Message
	window   scroll.Window
	payload  scroll.Payload
	budget   prompt.BudgetInfo
}

// profileRenderer is optionally implemented by the real scroll manager. Test
// doubles without it fall back to the same pure BuildProfile path.
type profileRenderer interface {
	RenderProfile(ctx context.Context, chatID, connID int64, plan scroll.ProfilePlan) (scroll.Payload, error)
}

// renderProfile builds one profile through the engine when available and
// always renders it through the shared prompt path.
func (m *Manager) renderProfile(ctx context.Context, chatID int64, plan scroll.ProfilePlan) profilePrompt {
	kind := plan.Kind.Normalized()
	surface := plan.Surface
	if surface == "" {
		surface = scroll.SurfaceForProfile(kind)
	}
	payload := scroll.BuildProfile(plan, scroll.ProfileOptions{
		ChatID: chatID,
		Count:  m.tokenCounter(ctx, chatID),
	})
	if renderer, ok := m.scroll.(profileRenderer); ok {
		if built, err := renderer.RenderProfile(ctx, chatID, plan.ConnID, plan); err == nil {
			payload = built
		}
	}
	rules := m.promptRules(ctx, chatID)
	rules.Target = profileRequestTarget(kind)
	rules.ImageModel = plan.ImageModel
	blocks, budget := prompt.Budget(payload.Blocks, len(payload.Blocks), 0, m.tokenCounter(ctx, chatID))
	return profilePrompt{
		messages: prompt.Messages(blocks, rules),
		window: scroll.Window{
			ConnID: plan.ConnID, Surface: surface, Grouping: plan.Grouping,
			Profile: kind, Main: plan.MainRef,
		},
		payload: payload,
		budget:  budget,
	}
}

// applyProfileHints copies the built profile's provider cache hints onto a
// generation. The hints always describe the exact payload about to be sent.
func applyProfileHints(gen *generation, payload scroll.Payload) {
	if gen == nil {
		return
	}
	gen.opts.PromptCacheKey = payload.PromptCacheKey
	gen.opts.PreviousResponseID = payload.PreviousResponseID
}

// rememberResponseID stores the provider response id on its profile entry so
// the next call for that shape can refresh the provider cache. Providers that
// return none leave the field empty.
func (m *Manager) rememberResponseID(ctx context.Context, chatID int64, gen *generation, win scroll.Window) {
	if gen == nil || strings.TrimSpace(gen.streamResponseID) == "" {
		return
	}
	if s, ok := m.scroll.(interface {
		SetResponseID(ctx context.Context, chatID int64, req scroll.Window, responseID string)
	}); ok {
		s.SetResponseID(ctx, chatID, win, gen.streamResponseID)
	}
}
