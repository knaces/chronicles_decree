package chat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"

	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// A reply's expression is the name of the feeling it shows
// (internal/expression). It belongs to one text: Row.Expressions maps
// textKey(text) to the name for every variant, and Row.Meta.Expression is the
// one of the selected text.

func textKey(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:8])
}

// keepExpressions returns the entries of prior that belong to a text of r.
func keepExpressions(prior map[string]string, r Row) map[string]string {
	var out map[string]string
	for _, text := range append([]string{r.Text}, r.Variants...) {
		if name := prior[textKey(text)]; name != "" {
			if out == nil {
				out = map[string]string{}
			}
			out[textKey(text)] = name
		}
	}
	return out
}

// priorExpressions collects the expressions of a turn's rows. Texts name their
// expression, so rows need no key.
func priorExpressions(turnRows []Row) map[string]string {
	out := map[string]string{}
	for _, r := range turnRows {
		for key, name := range r.Expressions {
			out[key] = name
		}
	}
	return out
}

// SetRowExpression stores the expression of a row's selected text; "" clears
// it. It changes no text, so no prompt or search data changes.
func (m *Manager) SetRowExpression(ctx context.Context, chatID, rowID, name string) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	changed := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		row, err := m.getRowTx(ctx, tx, rowID)
		if err != nil || row.Meta.Expression == name {
			return err
		}
		changed = true
		row.Expressions = keepExpressions(row.Expressions, row)
		if row.Expressions == nil {
			row.Expressions = map[string]string{}
		}
		row.Expressions[textKey(row.Text)] = name
		if name == "" {
			delete(row.Expressions, textKey(row.Text))
		}
		raw, err := encodeRowMeta(row)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx,
			`UPDATE chat_row SET meta_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`, raw, m.nowMs(), row.ID)
		return err
	})
	if err != nil || !changed {
		return err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeExpression, RefID: rowID})
	return nil
}
