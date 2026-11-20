// Out-of-turn party generation: party members react to the current tail
// without a new user prompt or a new main reply.
package chat

import (
	"context"
	"time"

	"chronicles-decree/server/src/storage"
)

// GenerateParty runs the party phase only. The tail is committed first, so
// the reactions read the scene as history and the resulting drafts form one
// transient group that auto-commits like a normal reply group. member 0 uses
// the trigger selection; a positive id generates that member alone.
func (m *Manager) GenerateParty(ctx context.Context, chatID, member int64, emit func(ReplyEvent) error) error {
	if err := m.CommitAllDraftGroups(ctx, chatID, true); err != nil {
		return err
	}
	tail, err := m.tailTurn(ctx, chatID)
	if err != nil {
		return err
	}
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return err
	}
	if !settings.Enabled {
		return nil
	}
	groupID := newGroupID(chatID)
	if err := m.CreateTurnGroup(ctx, chatID, groupID, tail.ID, "generating"); err != nil {
		return err
	}
	// mainKey is empty: there is no main draft to reply to. latestReply keeps
	// keyword triggers working; the tail stays in history, so it is not
	// injected into the prompt again.
	if err := m.runPartyPhases(ctx, chatID, groupID, "", tail.Position, tail.ID, tail.Text, false, member, emit); err != nil {
		return err
	}
	_ = m.store.UpdateTurnGroup(ctx, chatID, storage.TurnGroupRecord{
		GroupID: groupID, AnchorTurnID: tail.ID, State: "transient",
		CreatedAt: tail.TS, UpdatedAt: time.Now().Unix(),
	})
	m.armGroupTimer(chatID, groupID)
	return nil
}
