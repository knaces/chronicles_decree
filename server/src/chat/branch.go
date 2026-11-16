// Chat branching: copy a chat through one turn into a new named chat.
// Internal only — sharing bundles are a separate, optional layer.
package chat

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/storage"
)

// BranchSessionOpts is the branch request.
type BranchSessionOpts struct {
	// TurnID is the last turn included in the branch (required).
	TurnID int64
	// Name titles the new chat (defaults to "<source> · branch").
	Name string
}

// BranchSession copies a chat's story through one turn into a new chat:
// settings (scenario/connection/toggles/party/image/history/state), the
// turn rows, party roster, chat lorebook, and images anchored at or
// before the branch turn. The source chat is never modified.
func (m *Manager) BranchSession(ctx context.Context, srcChatID int64, opts BranchSessionOpts) (SessionInfo, error) {
	if opts.TurnID < 1 {
		return SessionInfo{}, fmt.Errorf("%w: turn_id is required", apperr.ErrValidation)
	}
	unlock := m.lockChat(srcChatID)
	defer unlock()

	if _, err := m.store.GetUniverseSettings(ctx, srcChatID); err != nil {
		return SessionInfo{}, err
	}
	settings, err := m.store.GetUniverseSettings(ctx, srcChatID)
	if err != nil {
		return SessionInfo{}, err
	}
	turns, err := m.store.ListChatTurns(ctx, srcChatID)
	if err != nil {
		return SessionInfo{}, err
	}
	var target *storage.ChatTurn
	for i := range turns {
		if turns[i].ID == opts.TurnID {
			target = &turns[i]
			break
		}
	}
	if target == nil {
		return SessionInfo{}, fmt.Errorf("%w: turn %d not found", apperr.ErrValidation, opts.TurnID)
	}
	selected := make([]storage.ChatTurn, 0, len(turns))
	for _, turn := range turns {
		if turn.Position <= target.Position {
			selected = append(selected, turn)
		}
	}
	if len(selected) == 0 {
		return SessionInfo{}, fmt.Errorf("%w: nothing to branch before turn %d", apperr.ErrValidation, opts.TurnID)
	}

	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = defaultBranchName(settings)
	}
	if len([]rune(name)) > 120 {
		return SessionInfo{}, fmt.Errorf("%w: chat name is too long", apperr.ErrValidation)
	}

	now := m.now().Unix()
	dstChatID, err := m.store.CreateChat(ctx)
	if err != nil {
		return SessionInfo{}, err
	}
	cleanup := func() {
		_ = m.store.DeleteChat(context.Background(), dstChatID)
		_ = m.media.DeleteChat("images", dstChatID)
	}

	// Copy settings, restamping identity/provenance.
	copied := make(map[string]string, len(settings)+5)
	for key, value := range settings {
		copied[key] = value
	}
	copied[chatsettings.Name] = name
	copied[chatsettings.BranchOf] = strconv.FormatInt(srcChatID, 10)
	copied[chatsettings.BranchTurn] = strconv.FormatInt(opts.TurnID, 10)
	copied[SettingCreated] = strconv.FormatInt(now, 10)
	copied[storage.SettingLastActivity] = strconv.FormatInt(now, 10)
	if err := m.store.SetUniverseSettings(ctx, dstChatID, copied); err != nil {
		cleanup()
		return SessionInfo{}, err
	}

	// Insert turns with metadata cleared so ids can be remapped after the
	// insert assigns new ones.
	sourceMetas := make([]storage.TurnMeta, len(selected))
	stripped := make([]storage.ChatTurn, len(selected))
	for i, turn := range selected {
		sourceMetas[i] = turn.Meta
		turn.Meta = storage.TurnMeta{}
		stripped[i] = turn
	}
	inserted, err := m.store.InsertChatTurns(ctx, dstChatID, stripped)
	if err != nil {
		cleanup()
		return SessionInfo{}, err
	}
	idMap := make(map[int64]int64, len(selected))
	for i := range selected {
		idMap[selected[i].ID] = inserted[i].ID
	}
	for i, turn := range inserted {
		meta := remapTurnMeta(sourceMetas[i], idMap)
		if err := m.store.SetChatTurnMeta(ctx, dstChatID, turn.ID, meta); err != nil {
			cleanup()
			return SessionInfo{}, err
		}
	}

	// Party roster (ids are chat-local and persona ids profile-global).
	party, err := m.store.ListPartyMembers(ctx, srcChatID)
	if err != nil {
		cleanup()
		return SessionInfo{}, err
	}
	for _, member := range party {
		if err := m.store.PutPartyMember(ctx, dstChatID, member); err != nil {
			cleanup()
			return SessionInfo{}, err
		}
	}

	// Chat lorebook book.
	if m.lorebooks != nil {
		srcTarget := lorebookmgr.Target{Type: lorebookmgr.TypeChat, ID: strconv.FormatInt(srcChatID, 10)}
		book, err := m.lorebooks.Book(ctx, srcTarget)
		switch {
		case err == nil && len(book.Entries) > 0:
			dstTarget := lorebookmgr.Target{Type: lorebookmgr.TypeChat, ID: strconv.FormatInt(dstChatID, 10)}
			if _, err := m.lorebooks.PutBook(ctx, dstTarget, book.Entries); err != nil {
				cleanup()
				return SessionInfo{}, err
			}
		case err != nil && !errors.Is(err, storage.ErrNotFound):
			cleanup()
			return SessionInfo{}, err
		}
	}

	// Images anchored in the copied turns (or positioned before the
	// branch point) come along with their asset files.
	if err := m.copyBranchImages(ctx, srcChatID, dstChatID, target.Position, idMap); err != nil {
		cleanup()
		return SessionInfo{}, err
	}

	if m.scroll != nil {
		if err := m.scroll.Open(dstChatID); err != nil {
			cleanup()
			return SessionInfo{}, fmt.Errorf("chat: link branch scroll engine: %w", err)
		}
	}
	return m.SessionInfo(ctx, dstChatID)
}

// copyBranchImages copies image rows + assets for a branch.
func (m *Manager) copyBranchImages(ctx context.Context, srcChatID, dstChatID int64, branchPosition float64, idMap map[int64]int64) error {
	images, err := m.store.ListImages(ctx, srcChatID, nil)
	if err != nil {
		return err
	}
	for _, image := range images {
		include := false
		var anchor *int64
		if image.AnchorTurnID != nil {
			if mapped, ok := idMap[*image.AnchorTurnID]; ok {
				anchor = &mapped
				include = true
			}
		} else if image.Position <= branchPosition {
			include = true
		}
		if !include || image.Path == "" {
			continue
		}
		rec := image
		rec.ID = 0
		rec.AnchorTurnID = anchor
		rec.Path = ""
		newID, err := m.store.CreateImage(ctx, dstChatID, rec)
		if err != nil {
			return err
		}
		ext := extensionForMIME(image.MIME)
		if ext == "" {
			ext = filepath.Ext(image.Path)
		}
		rel, err := m.media.Copy(image.Path, "images", dstChatID, strconv.FormatInt(newID, 10), ext)
		if err != nil {
			// A missing source asset must not fail the whole branch.
			_ = m.store.DeleteImage(ctx, dstChatID, newID)
			continue
		}
		rec.ID = newID
		rec.Path = rel
		if err := m.store.UpdateImage(ctx, dstChatID, rec); err != nil {
			return err
		}
	}
	return nil
}

// remapTurnMeta rewrites turn ids through the branch map and drops draft
// keys (no drafts are copied).
func remapTurnMeta(meta storage.TurnMeta, idMap map[int64]int64) storage.TurnMeta {
	if meta.ReplyToTurnID != 0 {
		if mapped, ok := idMap[meta.ReplyToTurnID]; ok {
			meta.ReplyToTurnID = mapped
		} else {
			meta.ReplyToTurnID = 0
		}
	}
	for i, id := range meta.ReplyToTurnIDs {
		if mapped, ok := idMap[id]; ok {
			meta.ReplyToTurnIDs[i] = mapped
		} else {
			meta.ReplyToTurnIDs[i] = 0
		}
	}
	if meta.AnchorTurnID != 0 {
		if mapped, ok := idMap[meta.AnchorTurnID]; ok {
			meta.AnchorTurnID = mapped
		} else {
			meta.AnchorTurnID = 0
		}
	}
	meta.ReplyToDraftKeys = nil
	return meta
}

// defaultBranchName derives a title from the source chat.
func defaultBranchName(settings map[string]string) string {
	base := strings.TrimSpace(settings[chatsettings.Name])
	if base == "" {
		base = strings.TrimSpace(settings[chatsettings.Scenario])
	}
	if base == "" {
		base = strings.TrimSpace(settings[chatsettings.Universe])
	}
	if base == "" {
		base = "chat"
	}
	return base + " · branch"
}
