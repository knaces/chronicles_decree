package chat

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// ReplyValues follows the values each message stored (tracked card data). Every
// method runs in the transaction that changed the rows. A version names one
// text of a row; a deleted row shows "".
type ReplyValues interface {
	SyncRowsTx(ctx context.Context, tx storage.Tx, showing map[string]string) error
	CarryTx(ctx context.Context, tx storage.Tx, rowID, from, to string) error
	ForgetTx(ctx context.Context, tx storage.Tx, rowID, version string) error
	AdoptTx(ctx context.Context, tx storage.Tx, fromRowID, rowID string, versions []string) error
}

// RowVersionTx names the text a row shows now, "" when the row is gone.
func (m *Manager) RowVersionTx(ctx context.Context, tx storage.Tx, rowID string) (string, error) {
	row, err := m.getRowTx(ctx, tx, rowID)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return textKey(row.Text), nil
}

// NewestValueRowTx names the message a change made by the user belongs to: the
// chat's last row. It is "" while the chat holds only its opener, where a change
// is a starting value.
func (m *Manager) NewestValueRowTx(ctx context.Context, tx storage.Tx) (string, error) {
	var id, origin string
	err := tx.QueryRow(ctx, `SELECT id, origin FROM chat_row ORDER BY position DESC, id DESC LIMIT 1`).Scan(&id, &origin)
	if errors.Is(err, storage.ErrNoRows) || (err == nil && origin == "greeting") {
		return "", nil
	}
	return id, err
}

func (m *Manager) rowsGoneTx(ctx context.Context, tx storage.Tx, ids []string) error {
	if m.hooks.ReplyValues == nil || len(ids) == 0 {
		return nil
	}
	showing := make(map[string]string, len(ids))
	for _, id := range ids {
		showing[id] = ""
	}
	return m.hooks.ReplyValues.SyncRowsTx(ctx, tx, showing)
}

func (m *Manager) rowAddedTx(ctx context.Context, tx storage.Tx, r Row) error {
	if m.hooks.ReplyValues == nil {
		return nil
	}
	return m.hooks.ReplyValues.SyncRowsTx(ctx, tx, map[string]string{r.ID: textKey(r.Text)})
}

// adoptValuesTx gives r the values that its earlier variants stored in the
// replaced row they come from. The selected text is left out: the new run stores
// its own values, also when it repeats an earlier text.
func (m *Manager) adoptValuesTx(ctx context.Context, tx storage.Tx, fromRowID string, r Row) error {
	if m.hooks.ReplyValues == nil || fromRowID == "" {
		return nil
	}
	var others []string
	for i, text := range r.Variants {
		if i != r.VariantIndex {
			others = append(others, textKey(text))
		}
	}
	return m.hooks.ReplyValues.AdoptTx(ctx, tx, fromRowID, r.ID, others)
}

// rowTextChangedTx follows a row's new text. sameReply says it is the old text
// changed rather than another variant.
func (m *Manager) rowTextChangedTx(ctx context.Context, tx storage.Tx, rowID, from, to string, sameReply bool) error {
	switch {
	case m.hooks.ReplyValues == nil:
		return nil
	case sameReply:
		return m.hooks.ReplyValues.CarryTx(ctx, tx, rowID, textKey(from), textKey(to))
	default:
		return m.hooks.ReplyValues.SyncRowsTx(ctx, tx, map[string]string{rowID: textKey(to)})
	}
}
