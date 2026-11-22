package lorebookmgr

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/notify"
)

// MigrateLegacyNames canonicalizes user lorebook book names: a plain name gets
// today's identity code, and its entries plus every chat attachment
// (`lorebook.refs`) move with it. Already-prefixed books are left alone.
func (m *Manager) MigrateLegacyNames(ctx context.Context) error {
	recs, err := m.store.ListLorebookBooks(ctx, string(TypeUser))
	if err != nil {
		return err
	}
	code := identity.Prefix(m.nowTime())
	taken := make(map[string]bool, len(recs))
	for _, rec := range recs {
		taken[rec.Name] = true
	}
	renamed := make(map[string]string)
	for _, rec := range recs {
		if identity.HasPrefix(rec.Name) {
			continue
		}
		display := strings.TrimSpace(rec.Name)
		if display == "" {
			continue
		}
		canonical, allocErr := identity.Allocate(code, display, func(candidate string) bool {
			return taken[candidate]
		})
		if allocErr != nil {
			return allocErr
		}
		if err := m.store.RenameLorebookBook(ctx, string(TypeUser), rec.Name, canonical); err != nil {
			return err
		}
		delete(taken, rec.Name)
		taken[canonical] = true
		renamed[rec.Name] = canonical
	}
	if len(renamed) == 0 {
		return nil
	}
	if err := m.renameChatRefs(ctx, renamed); err != nil {
		return err
	}
	m.Emit(notify.Change{Kind: notify.KindLorebook})
	return nil
}

// renameChatRefs rewrites every chat's attached user-book list.
func (m *Manager) renameChatRefs(ctx context.Context, renamed map[string]string) error {
	ids, err := m.store.ChatIDs(ctx)
	if err != nil {
		return err
	}
	for _, id := range ids {
		settings, err := m.store.GetUniverseSettings(ctx, id)
		if err != nil {
			return err
		}
		raw := strings.TrimSpace(settings[chatsettings.LorebookRefs])
		if raw == "" {
			continue
		}
		var names []string
		if err := json.Unmarshal([]byte(raw), &names); err != nil {
			continue
		}
		changed := false
		for i, name := range names {
			if next, ok := renamed[name]; ok {
				names[i] = next
				changed = true
			}
		}
		if !changed {
			continue
		}
		encoded, err := json.Marshal(names)
		if err != nil {
			return err
		}
		if err := m.store.SetUniverseSetting(ctx, id, chatsettings.LorebookRefs, string(encoded)); err != nil {
			return err
		}
	}
	return nil
}
