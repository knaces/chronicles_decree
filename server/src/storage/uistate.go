// Per-UI state repo (ui_state table in profile.db). One row is one JSON
// document addressed by (ui id, namespace, key, scope). Patches run as
// json_patch in SQL so a document is never decoded and re-encoded by Go.
//
// Scope strings are opaque here: "ui" rows belong to the UI id itself and
// "chat:<id>" rows follow the chat file. The uistate package owns the
// grammar, limits, and revision semantics.
package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// UIStateRow is one full state row.
type UIStateRow struct {
	UIID          string
	Namespace     string
	Key           string
	Scope         string
	Revision      int64
	SchemaVersion int64
	UpdatedAt     int64
	Bytes         int64
	Value         json.RawMessage
}

// UIStateIndexRow is the metadata-only projection used by index reads.
type UIStateIndexRow struct {
	UIID          string
	Namespace     string
	Key           string
	Scope         string
	Revision      int64
	SchemaVersion int64
	UpdatedAt     int64
	Bytes         int64
}

// UIStateUsage counts the rows and bytes owned by one UI id.
type UIStateUsage struct {
	Rows  int64
	Bytes int64
}

// UIStateLimits caps writes per UI id and across the profile. A zero cap is
// not checked, so callers that do not budget pay no extra queries.
type UIStateLimits struct {
	RowsPerUI       int64
	BytesPerUI      int64
	BytesPerProfile int64
}

// UIStateWrite is one value or patch write. Exactly one of HasValue/HasPatch
// must be set. Revision 0 means "row must not exist"; Revision > 0 must match
// the stored revision. Overwrite skips the token check.
type UIStateWrite struct {
	UIID          string
	Namespace     string
	Key           string
	Scope         string
	Value         json.RawMessage
	Patch         json.RawMessage
	HasValue      bool
	HasPatch      bool
	Revision      int64
	SchemaVersion int64
	Overwrite     bool
	Limits        UIStateLimits
}

// UI state write errors. Missing rows and missing namespaces use ErrNotFound.
var (
	ErrUIStateConflict  = errors.New("storage: ui state revision conflict")
	ErrUIStateLimit     = errors.New("storage: ui state limit exceeded")
	ErrUIStateTooLarge  = errors.New("storage: ui state value too large")
	ErrUIStateNotObject = errors.New("storage: ui state document is not a JSON object")
	ErrRelabelConflict  = errors.New("storage: ui state relabel conflict")
)

// UIStateConflictError carries the row that won the race (nil when the row is
// absent and the caller claimed to know it).
type UIStateConflictError struct {
	Current *UIStateRow
}

func (e *UIStateConflictError) Error() string {
	if e == nil || e.Current == nil {
		return "storage: ui state revision conflict (row absent)"
	}
	return fmt.Sprintf("storage: ui state revision conflict (current revision %d)", e.Current.Revision)
}

// Is reports the sentinel so callers compare with errors.Is.
func (e *UIStateConflictError) Is(target error) bool { return target == ErrUIStateConflict }

// UIStateLimitError names the cap that was crossed.
type UIStateLimitError struct {
	Limit   string
	Cap     int64
	Current int64
}

func (e *UIStateLimitError) Error() string {
	return fmt.Sprintf("storage: ui state %s limit exceeded: %d > %d", e.Limit, e.Current, e.Cap)
}

// Is reports the sentinel so callers compare with errors.Is.
func (e *UIStateLimitError) Is(target error) bool { return target == ErrUIStateLimit }

// UIStateTooLargeError reports one document over the per-UI byte cap.
type UIStateTooLargeError struct {
	Bytes int64
	Cap   int64
}

func (e *UIStateTooLargeError) Error() string {
	return fmt.Sprintf("storage: ui state value is %d bytes (cap %d)", e.Bytes, e.Cap)
}

// Is reports the sentinel so callers compare with errors.Is.
func (e *UIStateTooLargeError) Is(target error) bool { return target == ErrUIStateTooLarge }

const (
	uiStateColumns      = `ui_id, namespace, key, scope, revision, schema_version, updated_at, bytes, value`
	uiStateIndexColumns = `ui_id, namespace, key, scope, revision, schema_version, updated_at, bytes`
)

// rowScanner is satisfied by *sql.Row and *sql.Rows.
type rowScanner interface {
	Scan(dest ...any) error
}

func scanUIStateRow(scanner rowScanner) (UIStateRow, error) {
	var row UIStateRow
	var value string
	if err := scanner.Scan(&row.UIID, &row.Namespace, &row.Key, &row.Scope,
		&row.Revision, &row.SchemaVersion, &row.UpdatedAt, &row.Bytes, &value); err != nil {
		return UIStateRow{}, err
	}
	row.Value = json.RawMessage(value)
	return row, nil
}

// GetUIState returns one row; missing -> ErrNotFound.
func (m *Manager) GetUIState(ctx context.Context, uiID, namespace, key, scope string) (UIStateRow, error) {
	row, err := scanUIStateRow(m.core.QueryRowContext(ctx,
		`SELECT `+uiStateColumns+` FROM ui_state
		  WHERE ui_id = ? AND namespace = ? AND key = ? AND scope = ?`,
		uiID, namespace, key, scope))
	if errors.Is(err, sql.ErrNoRows) {
		return UIStateRow{}, fmt.Errorf("storage: ui state %s/%s/%s/%s: %w",
			uiID, namespace, key, scope, ErrNotFound)
	}
	if err != nil {
		return UIStateRow{}, fmt.Errorf("storage: get ui state: %w", err)
	}
	return row, nil
}

// ReadUIState returns the selected rows of one UI id in namespace/key/scope
// order. selectKeys maps a namespace to its key list; an empty list selects
// every key of that namespace. An empty select reads nothing.
func (m *Manager) ReadUIState(ctx context.Context, uiID string, scopes []string, selectKeys map[string][]string) ([]UIStateRow, error) {
	if len(selectKeys) == 0 || len(scopes) == 0 {
		return []UIStateRow{}, nil
	}
	var where strings.Builder
	args := make([]any, 0, 1+len(selectKeys)*(1+len(scopes)))
	args = append(args, uiID)
	for namespace, keys := range selectKeys {
		if where.Len() > 0 {
			where.WriteString(" OR ")
		}
		where.WriteString("(namespace = ? AND ")
		args = append(args, namespace)
		if len(keys) > 0 {
			where.WriteString("key IN (" + uiStatePlaceholders(len(keys)) + ") AND ")
			for _, key := range keys {
				args = append(args, key)
			}
		}
		where.WriteString("scope IN (" + uiStatePlaceholders(len(scopes)) + "))")
		for _, scope := range scopes {
			args = append(args, scope)
		}
	}
	rows, err := m.core.QueryContext(ctx,
		`SELECT `+uiStateColumns+` FROM ui_state
		  WHERE ui_id = ? AND (`+where.String()+`)
		  ORDER BY namespace, key, scope`, args...)
	if err != nil {
		return nil, fmt.Errorf("storage: read ui state: %w", err)
	}
	defer func() { _ = rows.Close() }()

	out := []UIStateRow{}
	for rows.Next() {
		row, err := scanUIStateRow(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan ui state: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: read ui state: %w", err)
	}
	return out, nil
}

// IndexUIState lists row metadata without values. Empty filters match
// everything.
func (m *Manager) IndexUIState(ctx context.Context, uiID, scope, namespace string) ([]UIStateIndexRow, error) {
	query := `SELECT ` + uiStateIndexColumns + ` FROM ui_state WHERE ui_id = ?`
	args := []any{uiID}
	if scope != "" {
		query += ` AND scope = ?`
		args = append(args, scope)
	}
	if namespace != "" {
		query += ` AND namespace = ?`
		args = append(args, namespace)
	}
	query += ` ORDER BY namespace, key, scope`
	rows, err := m.core.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("storage: index ui state: %w", err)
	}
	defer func() { _ = rows.Close() }()

	out := []UIStateIndexRow{}
	for rows.Next() {
		var row UIStateIndexRow
		if err := rows.Scan(&row.UIID, &row.Namespace, &row.Key, &row.Scope,
			&row.Revision, &row.SchemaVersion, &row.UpdatedAt, &row.Bytes); err != nil {
			return nil, fmt.Errorf("storage: scan ui state index: %w", err)
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: index ui state: %w", err)
	}
	return out, nil
}

// UIStateUsage counts rows and bytes owned by one UI id.
func (m *Manager) UIStateUsage(ctx context.Context, uiID string) (UIStateUsage, error) {
	var usage UIStateUsage
	if err := m.core.QueryRowContext(ctx,
		`SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM ui_state WHERE ui_id = ?`, uiID,
	).Scan(&usage.Rows, &usage.Bytes); err != nil {
		return UIStateUsage{}, fmt.Errorf("storage: ui state usage: %w", err)
	}
	return usage, nil
}

// UIStateUISummary is one UI id's row and byte totals in a profile.
type UIStateUISummary struct {
	UIID  string
	Rows  int64
	Bytes int64
}

// ListUIStateUsage returns one summary per UI id, ordered by ui_id. It backs
// the dbtool verification mode; the empty table returns an empty slice.
func (m *Manager) ListUIStateUsage(ctx context.Context) ([]UIStateUISummary, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	rows, err := m.core.QueryContext(ctx,
		`SELECT ui_id, COUNT(*), COALESCE(SUM(bytes), 0)
		   FROM ui_state GROUP BY ui_id ORDER BY ui_id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list ui state usage: %w", err)
	}
	defer func() { _ = rows.Close() }()

	out := []UIStateUISummary{}
	for rows.Next() {
		var summary UIStateUISummary
		if err := rows.Scan(&summary.UIID, &summary.Rows, &summary.Bytes); err != nil {
			return nil, fmt.Errorf("storage: scan ui state usage: %w", err)
		}
		out = append(out, summary)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list ui state usage: %w", err)
	}
	return out, nil
}

// PutUIState writes one value or patch inside one profile transaction. The
// revision token, the size cap, and the usage caps are checked after the
// mutation and before commit, so a rejected write changes nothing.
func (m *Manager) PutUIState(ctx context.Context, w UIStateWrite) (UIStateRow, bool, error) {
	if w.HasValue == w.HasPatch {
		return UIStateRow{}, false, fmt.Errorf(
			"storage: ui state write %s/%s/%s/%s needs exactly one of value or patch",
			w.UIID, w.Namespace, w.Key, w.Scope)
	}
	if w.Revision < 0 {
		return UIStateRow{}, false, fmt.Errorf("storage: ui state revision %d is negative", w.Revision)
	}
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return UIStateRow{}, false, fmt.Errorf("storage: ui state write: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	current, err := scanUIStateRow(tx.QueryRowContext(ctx,
		`SELECT `+uiStateColumns+` FROM ui_state
		  WHERE ui_id = ? AND namespace = ? AND key = ? AND scope = ?`,
		w.UIID, w.Namespace, w.Key, w.Scope))
	exists := true
	switch {
	case errors.Is(err, sql.ErrNoRows):
		exists = false
	case err != nil:
		return UIStateRow{}, false, fmt.Errorf("storage: ui state write: %w", err)
	}
	if !w.Overwrite {
		switch {
		case w.Revision == 0 && exists:
			return UIStateRow{}, false, &UIStateConflictError{Current: &current}
		case w.Revision > 0 && !exists:
			return UIStateRow{}, false, &UIStateConflictError{}
		case w.Revision > 0 && current.Revision != w.Revision:
			return UIStateRow{}, false, &UIStateConflictError{Current: &current}
		}
	}

	now := time.Now().Unix()
	revision := int64(1)
	if exists {
		revision = current.Revision + 1
	}
	if w.HasValue {
		schemaVersion := w.SchemaVersion
		if schemaVersion <= 0 {
			schemaVersion = 1
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO ui_state (ui_id, namespace, key, scope, revision, schema_version, updated_at, bytes, value)
			 VALUES (?, ?, ?, ?, ?, ?, ?, length(CAST(? AS BLOB)), ?)
			 ON CONFLICT (ui_id, namespace, key, scope) DO UPDATE SET
			     revision = excluded.revision,
			     schema_version = excluded.schema_version,
			     updated_at = excluded.updated_at,
			     bytes = excluded.bytes,
			     value = excluded.value`,
			w.UIID, w.Namespace, w.Key, w.Scope, revision, schemaVersion, now,
			string(w.Value), string(w.Value),
		); err != nil {
			return UIStateRow{}, false, fmt.Errorf("storage: write ui state: %w", err)
		}
	} else {
		if !exists {
			return UIStateRow{}, false, fmt.Errorf("storage: ui state %s/%s/%s/%s: %w",
				w.UIID, w.Namespace, w.Key, w.Scope, ErrNotFound)
		}
		schemaVersion := w.SchemaVersion
		if schemaVersion <= 0 {
			schemaVersion = current.SchemaVersion
		}
		var currentType, patchType string
		if err := tx.QueryRowContext(ctx,
			`SELECT json_type(value), json_type(?) FROM ui_state
			  WHERE ui_id = ? AND namespace = ? AND key = ? AND scope = ?`,
			string(w.Patch), w.UIID, w.Namespace, w.Key, w.Scope,
		).Scan(&currentType, &patchType); err != nil {
			return UIStateRow{}, false, fmt.Errorf("storage: ui state patch types: %w", err)
		}
		if currentType != "object" || patchType != "object" {
			return UIStateRow{}, false, fmt.Errorf(
				"storage: ui state %s/%s/%s/%s: value is %s, patch is %s: %w",
				w.UIID, w.Namespace, w.Key, w.Scope, currentType, patchType, ErrUIStateNotObject)
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE ui_state
			    SET value = json_patch(value, ?),
			        revision = ?,
			        schema_version = ?,
			        updated_at = ?,
			        bytes = length(CAST(json_patch(value, ?) AS BLOB))
			  WHERE ui_id = ? AND namespace = ? AND key = ? AND scope = ?`,
			string(w.Patch), revision, schemaVersion, now, string(w.Patch),
			w.UIID, w.Namespace, w.Key, w.Scope,
		); err != nil {
			return UIStateRow{}, false, fmt.Errorf("storage: patch ui state: %w", err)
		}
	}

	var writtenBytes int64
	if err := tx.QueryRowContext(ctx,
		`SELECT bytes FROM ui_state
		  WHERE ui_id = ? AND namespace = ? AND key = ? AND scope = ?`,
		w.UIID, w.Namespace, w.Key, w.Scope).Scan(&writtenBytes); err != nil {
		return UIStateRow{}, false, fmt.Errorf("storage: ui state bytes: %w", err)
	}
	if w.Limits.BytesPerUI > 0 && writtenBytes > w.Limits.BytesPerUI {
		return UIStateRow{}, false, &UIStateTooLargeError{Bytes: writtenBytes, Cap: w.Limits.BytesPerUI}
	}
	if w.Limits.RowsPerUI > 0 || w.Limits.BytesPerUI > 0 {
		var usage UIStateUsage
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM ui_state WHERE ui_id = ?`, w.UIID,
		).Scan(&usage.Rows, &usage.Bytes); err != nil {
			return UIStateRow{}, false, fmt.Errorf("storage: ui state usage: %w", err)
		}
		if w.Limits.RowsPerUI > 0 && usage.Rows > w.Limits.RowsPerUI {
			return UIStateRow{}, false, &UIStateLimitError{
				Limit: "rowsPerUI", Cap: w.Limits.RowsPerUI, Current: usage.Rows}
		}
		if w.Limits.BytesPerUI > 0 && usage.Bytes > w.Limits.BytesPerUI {
			return UIStateRow{}, false, &UIStateLimitError{
				Limit: "bytesPerUI", Cap: w.Limits.BytesPerUI, Current: usage.Bytes}
		}
	}
	if w.Limits.BytesPerProfile > 0 {
		var profileBytes int64
		if err := tx.QueryRowContext(ctx,
			`SELECT COALESCE(SUM(bytes), 0) FROM ui_state`).Scan(&profileBytes); err != nil {
			return UIStateRow{}, false, fmt.Errorf("storage: ui state profile bytes: %w", err)
		}
		if profileBytes > w.Limits.BytesPerProfile {
			return UIStateRow{}, false, &UIStateLimitError{
				Limit: "bytesPerProfile", Cap: w.Limits.BytesPerProfile, Current: profileBytes}
		}
	}
	if err := tx.Commit(); err != nil {
		return UIStateRow{}, false, fmt.Errorf("storage: ui state write: %w", err)
	}
	row, err := m.GetUIState(ctx, w.UIID, w.Namespace, w.Key, w.Scope)
	if err != nil {
		return UIStateRow{}, false, err
	}
	return row, !exists, nil
}

// DeleteUIStateRow removes one row; a missing row is not an error.
func (m *Manager) DeleteUIStateRow(ctx context.Context, uiID, namespace, key, scope string) error {
	if _, err := m.core.ExecContext(ctx,
		`DELETE FROM ui_state WHERE ui_id = ? AND namespace = ? AND key = ? AND scope = ?`,
		uiID, namespace, key, scope); err != nil {
		return fmt.Errorf("storage: delete ui state row: %w", err)
	}
	return nil
}

// DeleteUIStateNamespace removes every key of one namespace in one scope.
func (m *Manager) DeleteUIStateNamespace(ctx context.Context, uiID, namespace, scope string) (int64, error) {
	res, err := m.core.ExecContext(ctx,
		`DELETE FROM ui_state WHERE ui_id = ? AND namespace = ? AND scope = ?`,
		uiID, namespace, scope)
	if err != nil {
		return 0, fmt.Errorf("storage: delete ui state namespace: %w", err)
	}
	return res.RowsAffected()
}

// DeleteUIStateUI removes every row owned by one UI id.
func (m *Manager) DeleteUIStateUI(ctx context.Context, uiID string) (int64, error) {
	res, err := m.core.ExecContext(ctx, `DELETE FROM ui_state WHERE ui_id = ?`, uiID)
	if err != nil {
		return 0, fmt.Errorf("storage: delete ui state ui: %w", err)
	}
	return res.RowsAffected()
}

// DeleteUIStateScope removes every row of one scope (for example a deleted
// chat) across all UI ids.
func (m *Manager) DeleteUIStateScope(ctx context.Context, scope string) (int64, error) {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return 0, fmt.Errorf("storage: delete ui state scope: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := deleteUIStateScopeTx(ctx, tx, scope)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: delete ui state scope: %w", err)
	}
	return rows, nil
}

// deleteUIStateScopeTx is the transaction body used by DeleteChat so the
// scope rows go before the chat file does.
func deleteUIStateScopeTx(ctx context.Context, tx writeTx, scope string) (int64, error) {
	res, err := tx.ExecContext(ctx, `DELETE FROM ui_state WHERE scope = ?`, scope)
	if err != nil {
		return 0, fmt.Errorf("storage: delete ui state scope %q: %w", scope, err)
	}
	return res.RowsAffected()
}

// deleteChatUIState removes the chat scope in its own profile transaction.
func (m *Manager) deleteChatUIState(ctx context.Context, id int64) error {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return fmt.Errorf("storage: delete chat %d ui state: %w", id, err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := deleteUIStateScopeTx(ctx, tx, "chat:"+strconv.FormatInt(id, 10)); err != nil {
		return fmt.Errorf("storage: delete chat %d ui state: %w", id, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: delete chat %d ui state: %w", id, err)
	}
	return nil
}

// RelabelUIState moves every row from one UI id to another. Without
// overwrite any address collision aborts with ErrRelabelConflict; with
// overwrite the target's rows are deleted first.
func (m *Manager) RelabelUIState(ctx context.Context, from, to string, overwrite bool) (int64, error) {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return 0, fmt.Errorf("storage: relabel ui state: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := relabelUIStateTx(ctx, tx, from, to, overwrite)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: relabel ui state: %w", err)
	}
	return rows, nil
}

func relabelUIStateTx(ctx context.Context, tx writeTx, from, to string, overwrite bool) (int64, error) {
	if from == to {
		return 0, nil
	}
	if overwrite {
		if _, err := tx.ExecContext(ctx, `DELETE FROM ui_state WHERE ui_id = ?`, to); err != nil {
			return 0, fmt.Errorf("storage: relabel ui state clear target: %w", err)
		}
	} else {
		var collisions int64
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM ui_state src
			   JOIN ui_state dst
			     ON dst.namespace = src.namespace
			    AND dst.key = src.key
			    AND dst.scope = src.scope
			  WHERE src.ui_id = ? AND dst.ui_id = ?`, from, to,
		).Scan(&collisions); err != nil {
			return 0, fmt.Errorf("storage: relabel ui state collisions: %w", err)
		}
		if collisions > 0 {
			return 0, fmt.Errorf("storage: relabel ui state %q -> %q: %d colliding rows: %w",
				from, to, collisions, ErrRelabelConflict)
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE ui_state SET ui_id = ? WHERE ui_id = ?`, to, from)
	if err != nil {
		return 0, fmt.Errorf("storage: relabel ui state: %w", err)
	}
	return res.RowsAffected()
}

func uiStatePlaceholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}
