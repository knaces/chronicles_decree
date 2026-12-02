package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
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

// userWindow is the scene/main-reply surface.
func userWindow() scroll.Window {
	return scroll.Window{Surface: promptscope.User}
}

// partyWindow is the piggyback party surface (chat grouping).
func partyWindow(connID int64) scroll.Window {
	return scroll.Window{ConnID: connID, Surface: promptscope.Party}
}

// partyShortWindow is the short party surface (party_rows grouping).
func partyShortWindow(connID int64) scroll.Window {
	return scroll.Window{ConnID: connID, Surface: promptscope.Party, Grouping: scroll.GroupPartyRows}
}

// generationIdentity is the provider cache identity: base URL + secret
// account + model. Connection row ids do not matter.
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
	return gen.rc.CacheIdentity(account)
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

// applyCacheHints copies the derived provider cache hints onto a generation.
// The window selects the same surface payload the call will send, so hints
// never come from another surface's prefix.
func (m *Manager) applyCacheHints(ctx context.Context, chatID int64, gen *generation, win scroll.Window) {
	if gen == nil {
		return
	}
	payload, err := m.windowFor(ctx, chatID, win)
	if err != nil {
		return
	}
	gen.opts.PromptCacheKey = payload.PromptCacheKey
	gen.opts.PreviousResponseID = payload.PreviousResponseID
}

// rememberResponseID stores the provider response id on its surface entry so
// the next call for that surface can refresh the provider cache. Providers
// that return none leave the field empty.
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
