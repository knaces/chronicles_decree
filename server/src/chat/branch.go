// Chat branching: copy a chat through one turn into a new named chat.
// Internal only — sharing bundles are a separate, optional layer.
package chat

import (
	"context"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/media"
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
// settings (scenario/connection/toggles/party/image/history), the turn rows,
// party roster, starred lorebook references, the chat lorebook, and images
// anchored at or before the branch turn. Everything in the destination chat
// DB lands in one transaction; media files are compensating. The source chat
// is never modified.
func (m *Manager) BranchSession(ctx context.Context, srcChatID int64, opts BranchSessionOpts) (SessionInfo, error) {
	if opts.TurnID < 1 {
		return SessionInfo{}, fmt.Errorf("%w: turn_id is required", apperr.ErrValidation)
	}
	unlock := m.lockChat(srcChatID)
	defer unlock()

	settings, err := m.store.GetUniverseSettings(ctx, srcChatID)
	if err != nil {
		return SessionInfo{}, err
	}
	party, err := m.store.ListPartyMembers(ctx, srcChatID)
	if err != nil {
		return SessionInfo{}, err
	}
	favorites, err := m.store.ListChatFavorites(ctx, srcChatID)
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
	selectedIDs := make(map[int64]bool, len(turns))
	for _, turn := range turns {
		// Cutoff is the (position, id) edge: a same-position higher-id row after
		// the target never copies (R-1 tie-break).
		if turnEdgeAfter(turn, *target) {
			continue
		}
		selected = append(selected, turn)
		selectedIDs[turn.ID] = true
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

	images, err := m.store.ListImages(ctx, srcChatID, nil)
	if err != nil {
		return SessionInfo{}, err
	}
	// Images anchored in the copied turns (or positioned before the branch
	// point) come along with their asset files.
	branchImages := make([]storage.ImageRecord, 0, len(images))
	for _, image := range images {
		include := false
		if image.AnchorTurnID != nil {
			include = selectedIDs[*image.AnchorTurnID]
		} else {
			include = image.Position <= target.Position
		}
		if include && image.Path != "" {
			branchImages = append(branchImages, image)
		}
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

	// Settings are restamped with the branch identity/provenance.
	copied := make(map[string]string, len(settings)+5)
	for key, value := range settings {
		copied[key] = value
	}
	copied[chatsettings.Name] = name
	copied[chatsettings.BranchOf] = strconv.FormatInt(srcChatID, 10)
	copied[chatsettings.BranchTurn] = strconv.FormatInt(opts.TurnID, 10)
	copied[SettingCreated] = strconv.FormatInt(now, 10)
	copied[storage.SettingLastActivity] = strconv.FormatInt(now, 10)

	copyAsset := func(id int64, src storage.ImageRecord) (string, error) {
		ext := media.ExtensionForMIMEOr(src.MIME, filepath.Ext(src.Path))
		rel, err := m.media.Copy(src.Path, "images", dstChatID, strconv.FormatInt(id, 10), ext)
		if err != nil {
			// A missing source asset must not fail the whole branch.
			return "", nil
		}
		return rel, nil
	}
	if _, err := m.store.CloneChatBranch(ctx, srcChatID, dstChatID, storage.BranchClone{
		Settings:  copied,
		Party:     party,
		Favorites: favorites,
		Turns:     selected,
		Images:    branchImages,
	}, copyAsset); err != nil {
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
