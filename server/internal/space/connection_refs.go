package space

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/party"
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

// ConnectionReferenced reports whether connectionID is referenced by profile
// config, chat settings, or stored party state across the space's profile chat
// registry.
func (c *connectionReferenceChecker) ConnectionReferenced(ctx context.Context, connectionID string) (bool, error) {
	if c == nil || c.chats == nil {
		return false, apperr.Internal(errors.New("space: connection reference checker requires a chat manager"))
	}
	target := strings.TrimSpace(connectionID)
	if target == "" {
		return false, nil
	}
	referenced, err := c.profileReferenced(ctx, target)
	if err != nil {
		return false, err
	}
	if referenced {
		return true, nil
	}
	chats, err := c.chats.List(ctx)
	if err != nil {
		return false, err
	}
	keys := c.chats.ConnectionRefKeys()
	for _, item := range chats {
		referenced, rerr := c.chatReferenced(ctx, item.ID, target, keys)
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

func (c *connectionReferenceChecker) profileReferenced(ctx context.Context, target string) (bool, error) {
	if c.profile == nil {
		return false, nil
	}
	snap, err := c.profile.Get(ctx)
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

func (c *connectionReferenceChecker) chatReferenced(ctx context.Context, chatID, target string, keys []string) (bool, error) {
	referenced := false
	err := c.chats.ReadTx(ctx, chatID, func(tx storage.Tx) error {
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
