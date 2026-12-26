package extensions

import (
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/storage"
)

// A reply's stored values belong to that version of the reply. extension_change
// keeps what each write by a reply replaced, so the values go back when another
// version is selected or the reply is deleted, and return with it. A value the
// user changed since is left alone. Under a later reply's write the current
// value stays too, but that write then goes back to what is left below it.
//
// version is the chat's name for one text of a row; a row that is gone has "".

type change struct {
	id, ord                 int64
	rowID, version          string
	extUID, namespace, name string
	before, after           *string // nil = no record
	applied                 bool
}

const changeColumns = `rowid, ord, row_id, version, ext_uid, namespace, entry, before_json, after_json, applied`

func queryChanges(ctx context.Context, tx storage.Tx, where string, args ...any) ([]change, error) {
	rows, err := tx.Query(ctx,
		`SELECT `+changeColumns+` FROM extension_change `+where+` ORDER BY ord ASC, rowid ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []change
	for rows.Next() {
		var c change
		if err := rows.Scan(&c.id, &c.ord, &c.rowID, &c.version, &c.extUID, &c.namespace, &c.name,
			&c.before, &c.after, &c.applied); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func valueTx(ctx context.Context, tx storage.Tx, extUID, namespace, entry string) (*string, error) {
	rec, exists, err := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
	if err != nil || !exists {
		return nil, err
	}
	return &rec.ValueJSON, nil
}

func sameValue(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// recordChangeTx notes one write by the given version of a row's reply.
func recordChangeTx(ctx context.Context, tx storage.Tx, rowID, version, extUID, namespace, entry string,
	before, after *string) error {
	// Undone writes of the same version are from an earlier run of this reply.
	if _, err := tx.Exec(ctx, `DELETE FROM extension_change WHERE row_id = ? AND version = ? AND applied = 0`,
		rowID, version); err != nil {
		return err
	}
	_, err := tx.Exec(ctx,
		`INSERT INTO extension_change (ord, row_id, version, ext_uid, namespace, entry, before_json, after_json, applied)
		 VALUES ((SELECT COALESCE(MAX(ord), 0) + 1 FROM extension_change), ?, ?, ?, ?, ?, ?, ?, 1)`,
		rowID, version, extUID, namespace, entry, before, after)
	return err
}

// SyncRowsTx makes the store match the versions now showing in the given rows:
// writes of other versions are undone, newest first, then writes of the showing
// version are applied again, oldest first.
func (m *Manager) SyncRowsTx(ctx context.Context, tx storage.Tx, showing map[string]string) error {
	if len(showing) == 0 {
		return nil
	}
	all, err := queryChanges(ctx, tx, "")
	if err != nil {
		return err
	}
	var undo, redo []change
	for _, c := range all {
		version, ok := showing[c.rowID]
		switch {
		case !ok:
		case c.applied && c.version != version:
			undo = append(undo, c)
		case !c.applied && c.version == version:
			redo = append(redo, c)
		}
	}
	slices.Reverse(undo)
	for _, c := range undo {
		if err := m.moveValueTx(ctx, tx, c, c.after, c.before, false); err != nil {
			return err
		}
	}
	for _, c := range redo {
		if err := m.moveValueTx(ctx, tx, c, c.before, c.after, true); err != nil {
			return err
		}
	}
	return nil
}

// rebaseLaterTx makes the writes on top of c start from the other side of c, so
// undoing them later does not bring c's side back. buried is false when no
// showing reply wrote the entry after c.
func rebaseLaterTx(ctx context.Context, tx storage.Tx, c change, from, to *string) (buried bool, err error) {
	later, err := queryChanges(ctx, tx,
		`WHERE ord > ? AND row_id <> ? AND ext_uid = ? AND namespace = ? AND entry = ?`,
		c.ord, c.rowID, c.extUID, c.namespace, c.name)
	if err != nil {
		return false, err
	}
	next := slices.IndexFunc(later, func(l change) bool { return l.applied })
	// The other versions of these replies started from the same value, also when
	// none of them shows now. Only the first write of a version did.
	seen := map[[2]string]bool{}
	for _, l := range later {
		key := [2]string{l.rowID, l.version}
		if seen[key] || (next >= 0 && l.ord > later[next].ord && l.rowID != later[next].rowID) {
			continue
		}
		seen[key] = true
		if !sameValue(l.before, from) {
			continue
		}
		if _, err := tx.Exec(ctx, `UPDATE extension_change SET before_json = ? WHERE rowid = ?`, to, l.id); err != nil {
			return false, err
		}
	}
	return next >= 0, nil
}

// moveValueTx sets a value from one side of a change to the other, and only when
// it still holds the side it is leaving and no later reply wrote it.
func (m *Manager) moveValueTx(ctx context.Context, tx storage.Tx, c change, from, to *string, applied bool) error {
	if _, err := tx.Exec(ctx, `UPDATE extension_change SET applied = ? WHERE rowid = ?`, applied, c.id); err != nil {
		return err
	}
	if sameValue(from, to) {
		return nil
	}
	if buried, err := rebaseLaterTx(ctx, tx, c, from, to); err != nil || buried {
		return err
	}
	current, err := valueTx(ctx, tx, c.extUID, c.namespace, c.name)
	if err != nil || !sameValue(current, from) {
		return err
	}
	if to == nil {
		_, err = tx.Exec(ctx, `DELETE FROM extension_store WHERE ext_uid = ? AND namespace = ? AND entry = ?`,
			c.extUID, c.namespace, c.name)
		return err
	}
	now := m.nowMs()
	_, err = tx.Exec(ctx,
		`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 1)
		 ON CONFLICT (ext_uid, namespace, entry) DO UPDATE SET
		   value_json = excluded.value_json, bytes = excluded.bytes,
		   updated_at = excluded.updated_at, revision = revision + 1`,
		c.extUID, c.namespace, c.name, *to, len(*to), now, now)
	return err
}

// ForgetTx undoes and drops the writes of one version of a row's reply, for a
// run that writes that version anew.
func (m *Manager) ForgetTx(ctx context.Context, tx storage.Tx, rowID, version string) error {
	if err := m.SyncRowsTx(ctx, tx, map[string]string{rowID: ""}); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM extension_change WHERE row_id = ? AND version = ?`, rowID, version)
	return err
}

// CarryTx gives a row's changed text (an edit or a continuation) the writes of
// the text it grew from. The old text keeps its own for when it is selected.
func (m *Manager) CarryTx(ctx context.Context, tx storage.Tx, rowID, from, to string) error {
	if from == to {
		return nil
	}
	if _, err := tx.Exec(ctx, `DELETE FROM extension_change WHERE row_id = ? AND version = ?`, rowID, to); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO extension_change (ord, row_id, version, ext_uid, namespace, entry, before_json, after_json, applied)
		 SELECT ord, row_id, ?, ext_uid, namespace, entry, before_json, after_json, applied
		 FROM extension_change WHERE row_id = ? AND version = ?`, to, rowID, from); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE extension_change SET applied = 0 WHERE row_id = ? AND version = ?`, rowID, from)
	return err
}

// AdoptTx moves the writes of replaced replies to the row that now offers their
// texts as variants.
func (m *Manager) AdoptTx(ctx context.Context, tx storage.Tx, rowID string, versions []string) error {
	if len(versions) == 0 {
		return nil
	}
	args := []any{rowID}
	for _, v := range versions {
		args = append(args, v)
	}
	_, err := tx.Exec(ctx,
		`UPDATE extension_change SET row_id = ?
		 WHERE applied = 0 AND version IN (?`+strings.Repeat(", ?", len(versions)-1)+`)
		   AND NOT EXISTS (SELECT 1 FROM chat_row WHERE chat_row.id = extension_change.row_id)`, args...)
	return err
}

func cloneChangesTx(ctx context.Context, srcTx, dstTx storage.Tx) error {
	all, err := queryChanges(ctx, srcTx, "")
	if err != nil {
		return err
	}
	for i, c := range all {
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO extension_change (ord, row_id, version, ext_uid, namespace, entry, before_json, after_json, applied)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			i+1, c.rowID, c.version, c.extUID, c.namespace, c.name, c.before, c.after, c.applied); err != nil {
			return err
		}
	}
	return nil
}
