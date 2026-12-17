package space

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// connectionReferenceChecker implements provider.ConnectionReferenceChecker at
// the profile-space level. It scans profile connection reference leaves
// (image.connection_id, party.role.*, guided.connection_id), every registered
// chat's settings connection reference keys (built-in connection_id plus every
// registered ConnectionRef key), and stored party member connection ids and
// overrides so a referenced connection cannot be deleted. Each chat is read
// through chat.Manager.ReadTx and party state only through
// party.Manager.ConnectionRefsTx (no raw SQL, no nested chat sessions). Chats
// that disappear or lack readable state between List and ReadTx (apperr.
// NotFound) are skipped.
type connectionReferenceChecker struct {
	chats   *chat.Manager
	party   *party.Manager
	profile *config.ProfileConfig
}

func newConnectionReferenceChecker(chats *chat.Manager, partyMgr *party.Manager, profile *config.ProfileConfig) *connectionReferenceChecker {
	return &connectionReferenceChecker{chats: chats, party: partyMgr, profile: profile}
}

// PrepareConnectionReferences acquires every existing chat session before the
// provider write transaction starts, honoring the chat-session -> profile lock
// order. The returned guard rechecks profile + held chat settings inside the
// provider transaction and releases sessions on Close.
func (c *connectionReferenceChecker) PrepareConnectionReferences(ctx context.Context, connectionID string) (provider.ConnectionReferenceGuard, error) {
	if c == nil || c.chats == nil {
		return nil, apperr.Internal(errors.New("space: connection reference checker requires a chat manager"))
	}
	target := strings.TrimSpace(connectionID)
	if target == "" {
		return nil, nil
	}
	chats, err := c.chats.List(ctx)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(chats))
	for _, item := range chats {
		ids = append(ids, item.ID)
	}
	sessions, err := c.chats.AcquireExistingSessions(ctx, ids)
	if err != nil {
		return nil, err
	}
	return &preparedConnectionReferences{checker: c, target: target, sessions: sessions}, nil
}

type preparedConnectionReferences struct {
	checker  *connectionReferenceChecker
	target   string
	sessions map[string]*chat.Session
}

func (g *preparedConnectionReferences) Close() {
	if g == nil {
		return
	}
	for _, sess := range g.sessions {
		if sess != nil {
			sess.Release()
		}
	}
	g.sessions = nil
}

func (g *preparedConnectionReferences) ConnectionReferencedTx(ctx context.Context, tx storage.Tx, connectionID string) (bool, error) {
	if g == nil || g.checker == nil {
		return false, nil
	}
	target := strings.TrimSpace(connectionID)
	if target == "" {
		return false, nil
	}
	referenced, err := g.checker.profileReferencedTx(ctx, tx, target)
	if err != nil {
		return false, err
	}
	if referenced {
		return true, nil
	}
	chats, err := g.checker.chats.ListTx(ctx, tx)
	if err != nil {
		return false, err
	}
	keys := g.checker.chats.ConnectionRefKeys()
	for _, item := range chats {
		sess, held := g.sessions[item.ID]
		if !held {
			// A chat appeared after session acquisition; abort the delete so a
			// fresh guard can include it rather than risk a dangling reference.
			return false, apperr.Conflict("connection references changed", nil)
		}
		referenced, rerr := g.checker.chatReferencedSession(ctx, sess, target, keys)
		if rerr != nil {
			if apperr.Is(rerr, apperr.CodeNotFound) {
				continue
			}
			return false, rerr
		}
		if referenced {
			return true, nil
		}
	}
	return false, nil
}

func (c *connectionReferenceChecker) chatReferencedSession(ctx context.Context, sess *chat.Session, target string, keys []string) (bool, error) {
	if sess == nil || sess.DB == nil {
		return false, nil
	}
	referenced := false
	err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		values, err := chat.SettingsValuesTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, key := range keys {
			raw, ok := values[key]
			if !ok {
				continue
			}
			value, ok := raw.(string)
			if !ok {
				continue
			}
			if strings.TrimSpace(value) == target {
				referenced = true
				return nil
			}
		}
		if c.party == nil {
			return nil
		}
		refs, err := c.party.ConnectionRefsTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, ref := range refs {
			if strings.TrimSpace(ref) == target {
				referenced = true
				return nil
			}
		}
		return nil
	})
	return referenced, err
}

// ConnectionReferencedTx reports whether connectionID is referenced by profile
// config, chat settings, or stored party state across the space's profile chat
// registry, inside the provider write transaction that owns the delete. The
// profile config and chat registry reads reuse the same profile transaction
// (no nested DB connection); each existing chat database is read through its
// owner with ReadExistingTx.
func (c *connectionReferenceChecker) ConnectionReferencedTx(ctx context.Context, tx storage.Tx, connectionID string) (bool, error) {
	if c == nil || c.chats == nil {
		return false, apperr.Internal(errors.New("space: connection reference checker requires a chat manager"))
	}
	target := strings.TrimSpace(connectionID)
	if target == "" {
		return false, nil
	}
	referenced, err := c.profileReferencedTx(ctx, tx, target)
	if err != nil {
		return false, err
	}
	if referenced {
		return true, nil
	}
	chats, err := c.chats.ListTx(ctx, tx)
	if err != nil {
		return false, err
	}
	keys := c.chats.ConnectionRefKeys()
	for _, item := range chats {
		referenced, rerr := c.chatReferencedTx(ctx, item.ID, target, keys)
		if rerr != nil {
			if apperr.Is(rerr, apperr.CodeNotFound) {
				continue
			}
			return false, rerr
		}
		if referenced {
			return true, nil
		}
	}
	return false, nil
}

func (c *connectionReferenceChecker) profileReferencedTx(ctx context.Context, tx storage.Tx, target string) (bool, error) {
	if c.profile == nil {
		return false, nil
	}
	snap, err := c.profile.LoadTx(ctx, tx)
	if err != nil {
		return false, err
	}
	for _, ref := range profileConnectionRefs {
		if id, ok := profileConnectionID(snap.Values, ref.key); ok && id == target {
			return true, nil
		}
	}
	return false, nil
}

func (c *connectionReferenceChecker) chatReferencedTx(ctx context.Context, chatID, target string, keys []string) (bool, error) {
	referenced := false
	err := c.chats.ReadExistingTx(ctx, chatID, func(chatTx storage.Tx) error {
		values, err := chat.SettingsValuesTx(ctx, chatTx)
		if err != nil {
			return err
		}
		for _, key := range keys {
			raw, ok := values[key]
			if !ok {
				continue
			}
			value, ok := raw.(string)
			if !ok {
				continue
			}
			if strings.TrimSpace(value) == target {
				referenced = true
				return nil
			}
		}
		if c.party == nil {
			return nil
		}
		refs, err := c.party.ConnectionRefsTx(ctx, chatTx)
		if err != nil {
			return err
		}
		for _, ref := range refs {
			if strings.TrimSpace(ref) == target {
				referenced = true
				return nil
			}
		}
		return nil
	})
	return referenced, err
}
