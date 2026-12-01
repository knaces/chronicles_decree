// Out-of-turn party generation: party members react to the current tail
// without a new user prompt or a new main reply.
package chat

import (
	"context"
)

// GenerateParty runs the party phase only. The tail is committed first, so
// the reactions read the scene as history. Completed reactions are committed
// immediately, so no transient group is created. member 0 uses the trigger
// selection; a positive id generates that member alone.
func (m *Manager) GenerateParty(ctx context.Context, chatID, member int64, emit func(ReplyEvent) error) error {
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
	// No current-turn token: out-of-turn reactions are ordinary committed
	// rows after the tail and derive into the current snapshot when it is
	// rebuilt. latestReply keeps keyword triggers working.
	return m.runPartyPhases(ctx, chatID, "", tail.Position, tail.ID, tail.Text, false, member, emit)
}
