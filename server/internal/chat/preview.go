package chat

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Preview is what a chat list shows of a chat without opening it. It is a
// projection of the chat database kept on the registry row.
type Preview struct {
	UniverseID string   `json:"universe_id,omitempty"`
	Scenario   string   `json:"scenario,omitempty"`
	Cast       []string `json:"cast,omitempty"`
	LastAuthor string   `json:"last_author,omitempty"`
	LastText   string   `json:"last_text,omitempty"`
	// Turns leaves out an opening greeting, which the chat shows as turn 0.
	Turns int `json:"turns,omitempty"`
}

// previewTextRunes is enough of the last message for two lines in a list.
const previewTextRunes = 240

// noteActivity records that a chat's messages, party or settings changed. Only
// messages move the chat up in the list; a failed write leaves the old place.
func (m *Manager) noteActivity(change scroll.Change) {
	if change.ChatID == "" {
		return
	}
	var stmt string
	args := []any{change.ChatID}
	switch change.Kind {
	case scroll.ChangeAppended, scroll.ChangeEdited, scroll.ChangeDeleted, scroll.ChangeReordered:
		stmt, args = `UPDATE chat SET active_at = ?, preview_at = 0 WHERE id = ?`, []any{m.nowMs(), change.ChatID}
	case scroll.ChangeParty, scroll.ChangeSettings, scroll.ChangeScenario:
		stmt = `UPDATE chat SET preview_at = 0 WHERE id = ?`
	default:
		return
	}
	_ = m.profileDB.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(), stmt, args...)
		return err
	})
}

// refreshPreview reads a chat's preview and stores it. A chat that cannot be
// read keeps its old one, so one damaged chat never hides the list.
func (m *Manager) refreshPreview(ctx context.Context, c *Chat) {
	sess, err := AcquireExisting(ctx, m.store, c.ID)
	if err != nil {
		return
	}
	var next Preview
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		next, err = m.readPreviewTx(ctx, tx)
		return err
	})
	sess.Release()
	if err != nil {
		return
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return
	}
	c.Preview = next
	// A change since this read left another active_at or preview_at: read again then.
	_ = m.profileDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE chat SET preview_at = ?, preview_json = ? WHERE id = ? AND active_at = ? AND preview_at = ?`,
			m.nowMs(), string(raw), c.ID, c.ActiveAt, c.previewAt)
		return err
	})
}

func (m *Manager) readPreviewTx(ctx context.Context, tx storage.Tx) (Preview, error) {
	var out Preview
	var settings string
	err := tx.QueryRow(ctx, `SELECT data_json FROM chat_settings WHERE id = 1`).Scan(&settings)
	if err != nil && !errors.Is(err, storage.ErrNoRows) {
		return Preview{}, err
	}
	var values struct {
		UniverseID string `json:"universe_id"`
		Scenario   string `json:"scenario"`
	}
	if settings != "" {
		if err := json.Unmarshal([]byte(settings), &values); err != nil {
			return Preview{}, err
		}
	}
	out.UniverseID, out.Scenario = values.UniverseID, values.Scenario
	rows, err := tx.Query(ctx, `SELECT name FROM party_member WHERE is_user = 0 AND enabled = 1 AND name <> '' ORDER BY position, member_id`)
	if err != nil {
		return Preview{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return Preview{}, err
		}
		out.Cast = append(out.Cast, name)
	}
	if err := rows.Err(); err != nil {
		return Preview{}, err
	}
	err = tx.QueryRow(ctx, `SELECT COUNT(*) - COALESCE((
			SELECT origin = 'greeting' FROM chat_row WHERE role = 'user' OR origin = 'greeting' ORDER BY position, id LIMIT 1), 0)
		FROM chat_row WHERE role = 'user' OR origin = 'greeting'`).Scan(&out.Turns)
	if err != nil {
		return Preview{}, err
	}
	var text, meta string
	err = tx.QueryRow(ctx,
		`SELECT text, meta_json FROM chat_row WHERE role <> 'system' AND text <> '' ORDER BY position DESC, id DESC LIMIT 1`).
		Scan(&text, &meta)
	if errors.Is(err, storage.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return Preview{}, err
	}
	var author struct {
		Author string `json:"author"`
	}
	if err := json.Unmarshal([]byte(meta), &author); err != nil {
		return Preview{}, err
	}
	out.LastAuthor = author.Author
	line := []rune(strings.Join(strings.Fields(text), " "))
	if len(line) > previewTextRunes {
		line = append(line[:previewTextRunes], '…')
	}
	out.LastText = string(line)
	return out, nil
}
