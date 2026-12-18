package space

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// Entity reference kinds guarded by the centralized inbound reference scan.
const (
	refKindUniverse   = "universe"
	refKindCharacter  = "character"
	refKindLorebook   = "lorebook"
	refKindPromptbook = "promptbook"
)

// entityReferenceScanner is the single inbound reference owner for library
// entity deletes. It scans profile defaults (promptbook/lorebook attachment
// lists, party user persona), universe cast character links, and every
// registered chat's creation snapshots (universe_id, promptbook.refs,
// lorebook.refs) plus party roster character ids. Chat sessions are acquired
// in sorted order before the owning entity delete transaction starts to keep
// the chat-session -> profile-write lock order; profile transactions and held
// chat sessions are then read inside the delete transaction.
type entityReferenceScanner struct {
	chats     *chat.Manager
	party     *party.Manager
	profile   *config.ProfileConfig
	universes *universe.Manager
}

func newEntityReferenceScanner(chats *chat.Manager, partyMgr *party.Manager, profile *config.ProfileConfig, universes *universe.Manager) *entityReferenceScanner {
	return &entityReferenceScanner{chats: chats, party: partyMgr, profile: profile, universes: universes}
}

func (s *entityReferenceScanner) deletePreparer(kind string) library.DeleteReferencePreparer {
	return func(ctx context.Context, id string) (library.ReferenceCheck, func(), error) {
		return s.prepare(ctx, kind, id)
	}
}

func (s *entityReferenceScanner) prepare(ctx context.Context, kind, id string) (library.ReferenceCheck, func(), error) {
	if s == nil || s.chats == nil {
		return nil, nil, apperr.Internal(errors.New("space: entity reference scanner requires a chat manager"))
	}
	target := strings.TrimSpace(id)
	if target == "" {
		return nil, nil, nil
	}
	chats, err := s.chats.List(ctx)
	if err != nil {
		return nil, nil, err
	}
	ids := make([]string, 0, len(chats))
	for _, item := range chats {
		ids = append(ids, item.ID)
	}
	sessions, err := s.chats.AcquireExistingSessions(ctx, ids)
	if err != nil {
		return nil, nil, err
	}
	release := func() {
		for _, sess := range sessions {
			if sess != nil {
				sess.Release()
			}
		}
	}
	check := func(ctx context.Context, tx storage.Tx) error {
		return s.checkTx(ctx, tx, kind, target, sessions)
	}
	return check, release, nil
}

func (s *entityReferenceScanner) checkTx(ctx context.Context, tx storage.Tx, kind, target string, sessions map[string]*chat.Session) error {
	refs := []string{}
	if s.profile != nil {
		snap, err := s.profile.LoadTx(ctx, tx)
		if err != nil {
			return err
		}
		switch kind {
		case refKindCharacter:
			if id, ok := profileStringValue(snap.Values, "party.user_character_id"); ok && id == target {
				refs = append(refs, "profile:party.user_character_id")
			}
		case refKindPromptbook:
			if profileListContains(snap.Values, "prompting.promptbook", target) {
				refs = append(refs, "profile:prompting.promptbook")
			}
		case refKindLorebook:
			if profileListContains(snap.Values, "prompting.lorebook", target) {
				refs = append(refs, "profile:prompting.lorebook")
			}
		}
	}
	if kind == refKindCharacter && s.universes != nil {
		cards, err := s.universes.ListTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, card := range cards {
			for _, row := range card.Data.Cast {
				if strings.TrimSpace(row.CharacterID) == target {
					refs = append(refs, fmt.Sprintf("universe:%s(cast:%s)", card.ID, row.Key))
				}
			}
		}
	}
	chats, err := s.chats.ListTx(ctx, tx)
	if err != nil {
		return err
	}
	for _, item := range chats {
		sess, held := sessions[item.ID]
		if !held {
			// A chat appeared after session acquisition; abort the delete so a
			// fresh guard can include it rather than risk a dangling reference.
			return apperr.Conflict("entity references changed", nil)
		}
		if sess == nil || sess.DB == nil {
			continue
		}
		chatRefs := []string{}
		err := sess.DB.Read(ctx, func(chatTx storage.Tx) error {
			values, err := chat.SettingsValuesTx(ctx, chatTx)
			if err != nil {
				return err
			}
			chatID := item.ID
			switch kind {
			case refKindUniverse:
				if id, ok := profileStringValue(values, chat.SettingUniverseID); ok && id == target {
					chatRefs = append(chatRefs, fmt.Sprintf("chat:%s(universe_id)", chatID))
				}
			case refKindPromptbook:
				if raw, ok := values[chat.SettingPromptbookRefs]; ok && refListContains(raw, target) {
					chatRefs = append(chatRefs, fmt.Sprintf("chat:%s(promptbook.refs)", chatID))
				}
			case refKindLorebook:
				if raw, ok := values[chat.SettingLorebookRefs]; ok && refListContains(raw, target) {
					chatRefs = append(chatRefs, fmt.Sprintf("chat:%s(lorebook.refs)", chatID))
				}
			case refKindCharacter:
				if s.party == nil {
					return nil
				}
				ids, err := s.party.CharacterRefsTx(ctx, chatTx)
				if err != nil {
					return err
				}
				for _, id := range ids {
					if id == target {
						chatRefs = append(chatRefs, fmt.Sprintf("chat:%s(party.character_id)", chatID))
						break
					}
				}
			}
			return nil
		})
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			return err
		}
		refs = append(refs, chatRefs...)
	}
	if len(refs) == 0 {
		return nil
	}
	sort.Strings(refs)
	return apperr.New(apperr.CodeConflict,
		fmt.Sprintf("%s is referenced by %s", kind, strings.Join(refs, ", ")),
		map[string]any{"references": refs})
}

func refListContains(raw any, target string) bool {
	switch list := raw.(type) {
	case []string:
		for _, item := range list {
			if strings.TrimSpace(item) == target {
				return true
			}
		}
	case []any:
		for _, item := range list {
			if text, ok := item.(string); ok && strings.TrimSpace(text) == target {
				return true
			}
		}
	}
	return false
}

func profileListContains(values map[string]any, path, target string) bool {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return false
	}
	return refListContains(raw, target)
}

func profileStringValue(values map[string]any, path string) (string, bool) {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return "", false
	}
	text, ok := raw.(string)
	if !ok {
		return "", false
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return "", false
	}
	return trimmed, true
}
