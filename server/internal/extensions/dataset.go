package extensions

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// A message that changed stored values keeps all values as they are after it,
// per version of its text: the reply that wrote them, or the newest message when
// the user did. extension_store holds the values of the newest message that has
// any. Selecting a version, deleting, and branching load that message's values
// again. row_id "" keeps the values from before the first change.
//
// version is the chat's name for one text of a row.

type dataKey struct{ extUID, namespace, entry string }

func (k dataKey) MarshalText() ([]byte, error) {
	return json.Marshal([]string{k.extUID, k.namespace, k.entry})
}

func (k *dataKey) UnmarshalText(raw []byte) error {
	var parts [3]string
	err := json.Unmarshal(raw, &parts)
	k.extUID, k.namespace, k.entry = parts[0], parts[1], parts[2]
	return err
}

type dataset map[dataKey]json.RawMessage

func (m *Manager) storedDatasetTx(ctx context.Context, tx storage.Tx) (dataset, error) {
	records, err := m.ListRecords(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := make(dataset, len(records))
	for _, rec := range records {
		out[dataKey{rec.ExtUID, rec.Namespace, rec.Entry}] = json.RawMessage(rec.ValueJSON)
	}
	return out, nil
}

// keepTx keeps the store's values with one version of a row. An existing set is
// replaced only when replace is set.
func (m *Manager) keepTx(ctx context.Context, tx storage.Tx, rowID, version string, replace bool) error {
	values, err := m.storedDatasetTx(ctx, tx)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(values)
	if err != nil {
		return apperr.Internal(err)
	}
	conflict := `NOTHING`
	if replace {
		conflict = `UPDATE SET values_json = excluded.values_json, showing = 1`
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO extension_dataset (row_id, version, values_json, showing) VALUES (?, ?, ?, 1)
		 ON CONFLICT DO `+conflict, rowID, version, string(raw))
	return err
}

// loadTx puts the values as of one row into the store, or the newest ones when
// rowID is "". Only entries that differ are written.
func (m *Manager) loadTx(ctx context.Context, tx storage.Tx, rowID string) error {
	var raw string
	err := tx.QueryRow(ctx, `
		SELECT d.values_json FROM extension_dataset d LEFT JOIN chat_row r ON r.id = d.row_id
		WHERE d.showing = 1 AND (d.row_id = '' OR (r.id IS NOT NULL AND
			(? = '' OR (r.position, r.id) <= (SELECT position, id FROM chat_row WHERE id = ?))))
		ORDER BY d.row_id = '', r.position DESC, r.id DESC LIMIT 1`, rowID, rowID).Scan(&raw)
	if errors.Is(err, storage.ErrNoRows) {
		return nil // nothing changed yet
	}
	if err != nil {
		return err
	}
	var want dataset
	if err := json.Unmarshal([]byte(raw), &want); err != nil {
		return apperr.Internal(err)
	}
	have, err := m.storedDatasetTx(ctx, tx)
	if err != nil {
		return err
	}
	for key := range have {
		if _, ok := want[key]; ok {
			continue
		}
		if _, err := tx.Exec(ctx, `DELETE FROM extension_store WHERE ext_uid = ? AND namespace = ? AND entry = ?`,
			key.extUID, key.namespace, key.entry); err != nil {
			return err
		}
	}
	now := m.nowMs()
	for key, value := range want {
		if string(have[key]) == string(value) {
			continue
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 1)
			 ON CONFLICT (ext_uid, namespace, entry) DO UPDATE SET
			   value_json = excluded.value_json, bytes = excluded.bytes,
			   updated_at = excluded.updated_at, revision = revision + 1`,
			key.extUID, key.namespace, key.entry, string(value), len(value), now, now); err != nil {
			return err
		}
	}
	return nil
}

// changeTx runs one change on the values as of the message it belongs to and
// keeps the result with that message. Without a message it changes the starting
// values.
func (m *Manager) changeTx(ctx context.Context, tx storage.Tx, rowID, version string, change func() error) error {
	if rowID != "" {
		if err := m.keepTx(ctx, tx, "", "", false); err != nil {
			return err
		}
		if err := m.loadTx(ctx, tx, rowID); err != nil {
			return err
		}
	}
	if err := change(); err != nil {
		return err
	}
	if err := m.keepTx(ctx, tx, rowID, version, true); err != nil || rowID == "" {
		return err
	}
	return m.loadTx(ctx, tx, "")
}

// addStartingTx gives every kept set the starting values of a card the chat
// switched to, where the entry is absent.
func (m *Manager) addStartingTx(ctx context.Context, tx storage.Tx, added dataset) error {
	type kept struct{ rowID, version, raw string }
	rows, err := tx.Query(ctx, `SELECT row_id, version, values_json FROM extension_dataset`)
	if err != nil {
		return err
	}
	var all []kept
	for rows.Next() {
		var k kept
		if err := rows.Scan(&k.rowID, &k.version, &k.raw); err != nil {
			_ = rows.Close()
			return err
		}
		all = append(all, k)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for _, k := range all {
		var values dataset
		if err := json.Unmarshal([]byte(k.raw), &values); err != nil {
			return apperr.Internal(err)
		}
		for key, value := range added {
			if _, ok := values[key]; !ok {
				values[key] = value
			}
		}
		raw, err := json.Marshal(values)
		if err != nil {
			return apperr.Internal(err)
		}
		if _, err := tx.Exec(ctx, `UPDATE extension_dataset SET values_json = ? WHERE row_id = ? AND version = ?`,
			string(raw), k.rowID, k.version); err != nil {
			return err
		}
	}
	return nil
}

// SyncRowsTx loads the values that count after the given rows changed the
// version they show; "" is a row that is gone.
func (m *Manager) SyncRowsTx(ctx context.Context, tx storage.Tx, showing map[string]string) error {
	if len(showing) == 0 {
		return nil
	}
	for rowID, version := range showing {
		if _, err := tx.Exec(ctx, `UPDATE extension_dataset SET showing = (version = ?) WHERE row_id = ?`,
			version, rowID); err != nil {
			return err
		}
	}
	return m.loadTx(ctx, tx, "")
}

// ForgetTx drops the values of one version of a row, for a run that writes that
// version anew.
func (m *Manager) ForgetTx(ctx context.Context, tx storage.Tx, rowID, version string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM extension_dataset WHERE row_id = ? AND version = ?`, rowID, version); err != nil {
		return err
	}
	return m.loadTx(ctx, tx, "")
}

// CarryTx gives a row's changed text (an edit or a continuation) the values of
// the text it grew from. The old text keeps its own for when it is selected.
func (m *Manager) CarryTx(ctx context.Context, tx storage.Tx, rowID, from, to string) error {
	if from == to {
		return nil
	}
	if _, err := tx.Exec(ctx, `DELETE FROM extension_dataset WHERE row_id = ? AND version = ?`, rowID, to); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO extension_dataset (row_id, version, values_json, showing)
		 SELECT row_id, ?, values_json, showing FROM extension_dataset WHERE row_id = ? AND version = ?`,
		to, rowID, from); err != nil {
		return err
	}
	return m.SyncRowsTx(ctx, tx, map[string]string{rowID: to})
}

// AdoptTx moves the values of a replaced reply to the row that now offers its
// texts as variants. The text alone does not name the reply: two speakers can
// say the same words.
func (m *Manager) AdoptTx(ctx context.Context, tx storage.Tx, fromRowID, rowID string, versions []string) error {
	if len(versions) == 0 {
		return nil
	}
	args := []any{rowID, fromRowID}
	for _, v := range versions {
		args = append(args, v)
	}
	_, err := tx.Exec(ctx,
		`UPDATE OR REPLACE extension_dataset SET row_id = ?
		 WHERE row_id = ? AND version IN (?`+strings.Repeat(", ?", len(versions)-1)+`)`, args...)
	return err
}

func cloneDatasetsTx(ctx context.Context, srcTx, dstTx storage.Tx) error {
	rows, err := srcTx.Query(ctx, `SELECT row_id, version, values_json, showing FROM extension_dataset`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			rowID, version, raw string
			showing             bool
		)
		if err := rows.Scan(&rowID, &version, &raw, &showing); err != nil {
			return err
		}
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO extension_dataset (row_id, version, values_json, showing) VALUES (?, ?, ?, ?)`,
			rowID, version, raw, showing); err != nil {
			return err
		}
	}
	return rows.Err()
}
