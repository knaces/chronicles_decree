package party

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// RenameInput gives a member another name in this chat. Tell puts a line about
// it into the story, which prompts hold too, and earlier replies keep the old
// name; without it the name is corrected everywhere.
type RenameInput struct {
	ExpectedRevision int64
	Name             string
	Tell             bool
}

// Rename gives one member another name with revision CAS on the roster.
func (m *Manager) Rename(ctx context.Context, chatID, memberID string, in RenameInput) (Party, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return Party{}, apperr.Validation("invalid party member update", "name is required")
	}
	if memberID == UserMemberID {
		return Party{}, apperr.Validation("invalid party member update", "the user is named by the persona")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Party{}, err
	}
	var (
		out    Party
		oldest string
	)
	rename := func(tx storage.Tx) error {
		lp, err := m.loadPartyTx(ctx, tx)
		if err != nil {
			return err
		}
		if lp.State.Revision != in.ExpectedRevision {
			return apperr.Conflict("party revision conflict", lp.Party)
		}
		cur, err := m.getMemberRowTx(ctx, tx, memberID)
		if err != nil {
			return err
		}
		from, err := m.resolvePromptName(ctx, cur.Member.Name, cur.Member.CharacterID)
		if err != nil {
			return err
		}
		if err := m.setNamesTx(ctx, tx, map[string]string{memberID: name}); err != nil {
			return err
		}
		if from != "" && from != name && m.hooks.MemberRenamed != nil {
			if oldest, err = m.hooks.MemberRenamed(ctx, tx, memberID, from, name, in.Tell); err != nil {
				return err
			}
		}
		lp, err = m.loadPartyTx(ctx, tx)
		out = lp.Party
		return err
	}
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		// An opener that keeps its text says the old name before the line.
		if in.Tell || m.hooks.RefreshGreeting == nil {
			return rename(tx)
		}
		return m.hooks.RefreshGreeting(ctx, tx, func() error { return rename(tx) })
	})
	sess.Release()
	if err != nil {
		return Party{}, err
	}
	if m.hooks.RenameDone != nil {
		m.hooks.RenameDone(chatID, oldest)
	}
	m.publishParty(chatID)
	return out, nil
}

// setNamesTx writes names by member id; members that left are skipped.
func (m *Manager) setNamesTx(ctx context.Context, tx storage.Tx, names map[string]string) error {
	now := m.nowMs()
	for id, name := range names {
		if _, err := tx.Exec(ctx,
			`UPDATE party_member SET name = ?, updated_at = ?, revision = revision + 1 WHERE member_id = ? AND is_user = 0`,
			name, now, id); err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, `UPDATE party_state SET updated_at = ?, revision = revision + 1 WHERE id = 1`, now)
	return err
}

// NamesBackTx takes back renames whose lines left the story, inside the chat's
// transaction; NamesCameBack announces it.
func (m *Manager) NamesBackTx(ctx context.Context, tx storage.Tx, names map[string]string) error {
	return m.setNamesTx(ctx, tx, names)
}

// NamesCameBack announces the names NamesBackTx wrote.
func (m *Manager) NamesCameBack(chatID string) { m.publishParty(chatID) }
