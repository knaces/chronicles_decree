package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/scroll"
)

// contextWindowFor pulls the ScrollCache payload for a specific connection
// identity. Fake scrolls in tests may not implement it; they fall back to
// the chat payload.
//
// GEN-07: the main payload and the party short-format payload are the only two
// Scroll identity modes. Their wrappers (here and applyCacheHints below) stay
// separate on purpose; collapse them into a kind parameter only when a third
// identity mode actually appears.
func (m *Manager) contextWindowFor(ctx context.Context, chatID, connID int64) (scroll.Payload, error) {
	type forWindow interface {
		ContextWindowFor(ctx context.Context, chatID, connID int64) (scroll.Payload, error)
	}
	if s, ok := m.scroll.(forWindow); ok {
		return s.ContextWindowFor(ctx, chatID, connID)
	}
	return m.ContextWindow(ctx, chatID)
}

// contextWindowPartyFor is the short-format pull (party_rows grouping and a
// separate cache entry).
func (m *Manager) contextWindowPartyFor(ctx context.Context, chatID, connID int64) (scroll.Payload, error) {
	type forWindow interface {
		ContextWindowParty(ctx context.Context, chatID, connID int64) (scroll.Payload, error)
	}
	if s, ok := m.scroll.(forWindow); ok {
		return s.ContextWindowParty(ctx, chatID, connID)
	}
	return m.contextWindowFor(ctx, chatID, connID)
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
	return gen.rc.Connection + "\x00" + account + "\x00" + gen.rc.Model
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

// promptbookPostsFor returns post promptbook blocks whose scope includes the
// requested generation surface. An empty scope means every surface.
func promptbookPostsFor(blocks []scroll.Block, surface string) []scroll.Block {
	var out []scroll.Block
	for _, block := range blocks {
		if block.Source != scroll.SourceUserPostSupplement {
			continue
		}
		if blockScopeIncludes(block.Scope, surface) {
			out = append(out, block)
		}
	}
	return out
}

func blockScopeIncludes(scope []string, surface string) bool {
	if len(scope) == 0 {
		return true
	}
	for _, value := range scope {
		if value == surface {
			return true
		}
	}
	return false
}

// applyCacheHints copies the derived provider cache hints onto a generation.
// connID 0 means the chat's active connection.
func (m *Manager) applyCacheHints(ctx context.Context, chatID int64, gen *generation, connID int64) {
	if gen == nil {
		return
	}
	payload, err := m.contextWindowFor(ctx, chatID, connID)
	if err != nil {
		return
	}
	gen.opts.PromptCacheKey = payload.PromptCacheKey
	gen.opts.PreviousResponseID = payload.PreviousResponseID
}

// applyPartyCacheHints is the short-format variant (party cache entry).
func (m *Manager) applyPartyCacheHints(ctx context.Context, chatID int64, gen *generation, connID int64) {
	if gen == nil {
		return
	}
	payload, err := m.contextWindowPartyFor(ctx, chatID, connID)
	if err != nil {
		return
	}
	gen.opts.PromptCacheKey = payload.PromptCacheKey
	gen.opts.PreviousResponseID = payload.PreviousResponseID
}

// rememberResponseID stores the provider response id on the identity cache so
// the next call can refresh the provider cache. Party short-format calls use
// the party identity; everything else uses the main one. Providers that return
// none leave the field empty.
func (m *Manager) rememberResponseID(ctx context.Context, chatID int64, gen *generation, connID int64, party bool) {
	if gen == nil || strings.TrimSpace(gen.streamResponseID) == "" {
		return
	}
	if party {
		if s, ok := m.scroll.(interface {
			SetPartyResponseID(ctx context.Context, chatID, connID int64, responseID string)
		}); ok {
			s.SetPartyResponseID(ctx, chatID, connID, gen.streamResponseID)
		}
		return
	}
	if s, ok := m.scroll.(interface {
		SetResponseID(ctx context.Context, chatID, connID int64, responseID string)
	}); ok {
		s.SetResponseID(ctx, chatID, connID, gen.streamResponseID)
	}
}
