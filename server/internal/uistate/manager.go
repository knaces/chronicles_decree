package uistate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// storedRow is a loaded row plus created_at (internal; not part of the DTO).
type storedRow struct {
	Row
	CreatedAt int64
}

// scanRow reads the standard row projection:
// namespace, key, scope, value_json, schema_version, bytes, updated_at,
// revision.
func scanRow(s storage.Row) (Row, error) {
	var (
		row   Row
		value string
	)
	if err := s.Scan(
		&row.Namespace, &row.Key, &row.Scope, &value,
		&row.SchemaVersion, &row.Bytes, &row.UpdatedAt, &row.Revision,
	); err != nil {
		return Row{}, err
	}
	row.Value = json.RawMessage(value)
	return row, nil
}

// Read returns the selected rows plus the limits. It never creates rows.
func (m *Manager) Read(ctx context.Context, ui string, req ReadRequest) (ReadResult, error) {
	if err := validateUI(ui); err != nil {
		return ReadResult{}, err
	}
	if len(req.Select) == 0 {
		return ReadResult{}, apperr.Validation("invalid ui-state read", "select must not be empty")
	}

	scopes := make([]string, 0, len(req.Scopes))
	seenScopes := make(map[string]struct{}, len(req.Scopes))
	for _, scope := range req.Scopes {
		if _, ok := seenScopes[scope]; ok {
			continue
		}
		if !ValidateScope(scope) {
			return ReadResult{}, apperr.Validation("invalid ui-state read", fmt.Sprintf("invalid scope %q", scope))
		}
		seenScopes[scope] = struct{}{}
		scopes = append(scopes, scope)
	}
	if len(scopes) == 0 {
		scopes = []string{DefaultScope}
	}
	if len(scopes) > MaxScopesPerRead {
		return ReadResult{}, apperr.Validation("invalid ui-state read",
			fmt.Sprintf("%d scopes exceeds max %d", len(scopes), MaxScopesPerRead))
	}

	selectKeys := make(map[string][]string, len(req.Select))
	for namespace, keys := range req.Select {
		if !ValidateNamespace(namespace) {
			return ReadResult{}, apperr.Validation("invalid ui-state read", fmt.Sprintf("invalid namespace %q", namespace))
		}
		clean := make([]string, 0, len(keys))
		seenKeys := make(map[string]struct{}, len(keys))
		for _, key := range keys {
			if !ValidateKey(key) {
				return ReadResult{}, apperr.Validation("invalid ui-state read", fmt.Sprintf("invalid key %q", key))
			}
			if _, ok := seenKeys[key]; ok {
				continue
			}
			seenKeys[key] = struct{}{}
			clean = append(clean, key)
		}
		selectKeys[namespace] = clean
	}

	namespaces := make([]string, 0, len(selectKeys))
	for namespace := range selectKeys {
		namespaces = append(namespaces, namespace)
	}
	sort.Strings(namespaces)

	result := ReadResult{UI: ui, Limits: m.limits, Rows: []Row{}}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		for _, namespace := range namespaces {
			keys := selectKeys[namespace]
			args := make([]any, 0, 2+len(scopes)+len(keys))
			args = append(args, ui, namespace)
			query := `SELECT namespace, key, scope, value_json, schema_version, bytes, updated_at, revision
				FROM ui_state WHERE ui = ? AND namespace = ? AND scope IN (` + placeholders(len(scopes)) + `)`
			for _, scope := range scopes {
				args = append(args, scope)
			}
			if len(keys) > 0 {
				query += ` AND key IN (` + placeholders(len(keys)) + `)`
				for _, key := range keys {
					args = append(args, key)
				}
			}
			rows, err := tx.Query(ctx, query, args...)
			if err != nil {
				return err
			}
			for rows.Next() {
				row, err := scanRow(rows)
				if err != nil {
					_ = rows.Close()
					return err
				}
				result.Rows = append(result.Rows, row)
			}
			if err := rows.Err(); err != nil {
				_ = rows.Close()
				return err
			}
			if err := rows.Close(); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return ReadResult{}, internalIfUnknown(err)
	}
	sort.Slice(result.Rows, func(i, j int) bool {
		a, b := result.Rows[i], result.Rows[j]
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		if a.Key != b.Key {
			return a.Key < b.Key
		}
		return a.Scope < b.Scope
	})
	return result, nil
}

// Preference is one profile-wide row of a UI's preferences.
type Preference struct {
	UI            string          `json:"ui"`
	Namespace     string          `json:"namespace"`
	Key           string          `json:"key"`
	SchemaVersion int64           `json:"schema_version"`
	Value         json.RawMessage `json:"value"`
}

// Preferences returns what the user chose in every UI: the profile-wide rows of
// the namespaces a UI names "<name>.prefs". Layouts, windows and drafts belong
// to other namespaces.
func (m *Manager) Preferences(ctx context.Context) ([]Preference, error) {
	out := []Preference{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT ui, namespace, key, schema_version, value_json FROM ui_state
			WHERE scope = ? AND namespace LIKE '%.prefs' ORDER BY ui, namespace, key`, DefaultScope)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var row Preference
			var value string
			if err := rows.Scan(&row.UI, &row.Namespace, &row.Key, &row.SchemaVersion, &value); err != nil {
				return err
			}
			row.Value = json.RawMessage(value)
			out = append(out, row)
		}
		return rows.Err()
	})
	return out, internalIfUnknown(err)
}

// Get returns one row; a missing row is apperr.NotFound.
func (m *Manager) Get(ctx context.Context, ui, namespace, key, scope string) (Row, error) {
	scope = normalizeScope(scope)
	if err := validateAddress(ui, namespace, key, scope); err != nil {
		return Row{}, err
	}
	var row Row
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		row, err = scanRow(tx.QueryRow(ctx,
			`SELECT namespace, key, scope, value_json, schema_version, bytes, updated_at, revision
			 FROM ui_state WHERE ui = ? AND namespace = ? AND key = ? AND scope = ?`,
			ui, namespace, key, scope))
		return err
	})
	if errors.Is(err, storage.ErrNoRows) {
		return Row{}, apperr.NotFound("ui-state row not found")
	}
	if err != nil {
		return Row{}, internalIfUnknown(err)
	}
	return row, nil
}

// Put creates or updates one row in a single write transaction together with
// its feed event.
func (m *Manager) Put(ctx context.Context, ui, namespace, key string, req PutRequest) (Row, error) {
	scope := normalizeScope(req.Scope)
	if err := validateAddress(ui, namespace, key, scope); err != nil {
		return Row{}, err
	}
	if req.Revision < 0 {
		return Row{}, apperr.Validation("invalid ui-state write", "revision must not be negative")
	}
	if req.SchemaVersion < 0 {
		return Row{}, apperr.Validation("invalid ui-state write", "schema_version must not be negative")
	}
	hasValue := req.Value != nil
	hasPatch := req.Patch != nil
	if hasValue == hasPatch {
		return Row{}, apperr.Validation("invalid ui-state write", "exactly one of value or patch is required")
	}

	var preparedValue []byte
	var patchObj map[string]any
	if hasValue {
		compact, err := compactJSON(*req.Value)
		if err != nil {
			return Row{}, apperr.Validation("invalid ui-state write", "value is not valid JSON")
		}
		preparedValue = compact
	} else {
		obj, err := decodeJSONObject(*req.Patch)
		if err != nil {
			return Row{}, apperr.Validation("invalid ui-state write", "patch must be a JSON object")
		}
		patchObj = obj
	}

	now := m.nowMilli()
	var (
		result   Row
		eventSeq int64
	)
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		current, exists, err := loadRowTx(ctx, tx, ui, namespace, key, scope)
		if err != nil {
			return err
		}

		var targetObj map[string]any
		if hasPatch {
			if !exists {
				return apperr.Validation("invalid ui-state write", "patch requires an existing row")
			}
			targetObj, err = decodeStoredObject(current.Value)
			if err != nil {
				return apperr.Validation("invalid ui-state write", "patch target is not a JSON object")
			}
		}

		if !req.Overwrite {
			if req.Revision == 0 {
				if exists {
					cur := current.Row
					return conflictErr(&cur)
				}
			} else if !exists || current.Revision != req.Revision {
				var cur *Row
				if exists {
					r := current.Row
					cur = &r
				}
				return conflictErr(cur)
			}
		}

		var newBytes []byte
		if hasValue {
			newBytes = preparedValue
		} else {
			merged := mergePatch(targetObj, patchObj)
			newBytes, err = json.Marshal(merged)
			if err != nil {
				return apperr.Internal(err)
			}
		}

		if int64(len(newBytes)) > m.limits.RowBytes {
			return apperr.New(apperr.CodeUIStateTooLarge, "ui-state row exceeds byte cap",
				map[string]any{"bytes": int64(len(newBytes)), "cap": m.limits.RowBytes})
		}

		var uiRows, uiBytes, profileBytes int64
		if err := tx.QueryRow(ctx,
			`SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM ui_state WHERE ui = ?`, ui,
		).Scan(&uiRows, &uiBytes); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx,
			`SELECT COALESCE(SUM(bytes), 0) FROM ui_state`,
		).Scan(&profileBytes); err != nil {
			return err
		}
		var oldBytes int64
		if exists {
			oldBytes = current.Bytes
		}
		projectedRows := uiRows
		if !exists {
			projectedRows++
		}
		projectedUIBytes := uiBytes - oldBytes + int64(len(newBytes))
		projectedProfileBytes := profileBytes - oldBytes + int64(len(newBytes))
		if m.limits.RowsPerUI > 0 && projectedRows > m.limits.RowsPerUI {
			return limitErr("rows_per_ui", m.limits.RowsPerUI, projectedRows)
		}
		if m.limits.BytesPerUI > 0 && projectedUIBytes > m.limits.BytesPerUI {
			return limitErr("bytes_per_ui", m.limits.BytesPerUI, projectedUIBytes)
		}
		if m.limits.BytesPerProfile > 0 && projectedProfileBytes > m.limits.BytesPerProfile {
			return limitErr("bytes_per_profile", m.limits.BytesPerProfile, projectedProfileBytes)
		}

		newRevision := int64(1)
		if exists {
			newRevision = current.Revision + 1
		}
		// The Go-side pre-read compare is friendly, but the enforcement is
		// the SQL predicate below: an update against a live row only lands
		// when the stored revision still equals the expected one, so a stale
		// CAS cannot overwrite a concurrently advanced revision.
		casGuarded := !req.Overwrite && req.Revision != 0
		query := `INSERT INTO ui_state (ui, namespace, key, scope, value_json, schema_version, bytes, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(ui, namespace, key, scope) DO UPDATE SET
			   value_json = excluded.value_json,
			   schema_version = excluded.schema_version,
			   bytes = excluded.bytes,
			   updated_at = excluded.updated_at,
			   revision = excluded.revision`
		args := []any{
			ui, namespace, key, scope, string(newBytes), req.SchemaVersion, int64(len(newBytes)),
			now, now, newRevision,
		}
		if casGuarded {
			query += ` WHERE ui_state.revision = ?`
			args = append(args, req.Revision)
		}
		res, err := tx.Exec(ctx, query, args...)
		if err != nil {
			return err
		}
		if casGuarded {
			affected, aerr := res.RowsAffected()
			if aerr != nil {
				return aerr
			}
			if affected == 0 {
				// A row exists but its revision moved past the expected one
				// between the pre-read and this statement; the friendly
				// pre-read comparison would not have caught it, so the
				// conflict carries the last observed row.
				var cur *Row
				if exists {
					r := current.Row
					cur = &r
				}
				return conflictErr(cur)
			}
		}

		seq, err := m.appendEventTx(ctx, tx, "put", ui, namespace, key, scope, newRevision, now)
		if err != nil {
			return err
		}
		eventSeq = seq
		result = Row{
			Namespace:     namespace,
			Key:           key,
			Scope:         scope,
			Revision:      newRevision,
			SchemaVersion: req.SchemaVersion,
			UpdatedAt:     now,
			Bytes:         int64(len(newBytes)),
			Value:         json.RawMessage(append([]byte(nil), newBytes...)),
		}
		return nil
	})
	if err != nil {
		return Row{}, internalIfUnknown(err)
	}
	m.publish(eventSeq)
	return result, nil
}

// Delete removes one row; a missing row is apperr.NotFound.
func (m *Manager) Delete(ctx context.Context, ui, namespace, key, scope string) error {
	scope = normalizeScope(scope)
	if err := validateAddress(ui, namespace, key, scope); err != nil {
		return err
	}
	now := m.nowMilli()
	var eventSeq int64
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		current, exists, err := loadRowTx(ctx, tx, ui, namespace, key, scope)
		if err != nil {
			return err
		}
		if !exists {
			return apperr.NotFound("ui-state row not found")
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM ui_state WHERE ui = ? AND namespace = ? AND key = ? AND scope = ?`,
			ui, namespace, key, scope,
		); err != nil {
			return err
		}
		seq, err := m.appendEventTx(ctx, tx, "delete", ui, namespace, key, scope, current.Revision, now)
		if err != nil {
			return err
		}
		eventSeq = seq
		return nil
	})
	if err != nil {
		return internalIfUnknown(err)
	}
	m.publish(eventSeq)
	return nil
}

// DeleteNamespace removes every row of one namespace in one scope and appends
// one delete event per removed row ordered by key.
func (m *Manager) DeleteNamespace(ctx context.Context, ui, namespace, scope string) (int64, error) {
	scope = normalizeScope(scope)
	if err := validateUI(ui); err != nil {
		return 0, err
	}
	if !ValidateNamespace(namespace) {
		return 0, apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid namespace %q", namespace))
	}
	if !ValidateScope(scope) {
		return 0, apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid scope %q", scope))
	}

	type deletedRow struct {
		key      string
		revision int64
	}
	now := m.nowMilli()
	var (
		count    int64
		lastSeq  int64
		removed  []deletedRow
		writeErr error
	)
	writeErr = m.db.Write(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx,
			`SELECT key, revision FROM ui_state WHERE ui = ? AND namespace = ? AND scope = ? ORDER BY key ASC`,
			ui, namespace, scope,
		)
		if err != nil {
			return err
		}
		for rows.Next() {
			var dr deletedRow
			if err := rows.Scan(&dr.key, &dr.revision); err != nil {
				_ = rows.Close()
				return err
			}
			removed = append(removed, dr)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if len(removed) == 0 {
			return nil
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM ui_state WHERE ui = ? AND namespace = ? AND scope = ?`,
			ui, namespace, scope,
		); err != nil {
			return err
		}
		for _, dr := range removed {
			seq, err := m.appendEventTx(ctx, tx, "delete", ui, namespace, dr.key, scope, dr.revision, now)
			if err != nil {
				return err
			}
			lastSeq = seq
		}
		count = int64(len(removed))
		return nil
	})
	if writeErr != nil {
		return 0, internalIfUnknown(writeErr)
	}
	if count > 0 {
		m.publish(lastSeq)
	}
	return count, nil
}

// DeleteScopeTx removes every row with one scope across all UI ids inside the
// supplied transaction and always appends one scope_removed event even when
// zero rows existed. It does not publish; callers publish after their
// transaction commits.
func (m *Manager) DeleteScopeTx(ctx context.Context, tx storage.Tx, scope string) (int64, error) {
	scope = normalizeScope(scope)
	if !ValidateScope(scope) {
		return 0, apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid scope %q", scope))
	}
	res, err := tx.Exec(ctx, `DELETE FROM ui_state WHERE scope = ?`, scope)
	if err != nil {
		return 0, internalIfUnknown(err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, internalIfUnknown(err)
	}
	if _, err := m.appendEventTx(ctx, tx, "scope_removed", "", "", "", scope, 0, m.nowMilli()); err != nil {
		return 0, internalIfUnknown(err)
	}
	return n, nil
}

// DeleteScope removes every row with one scope across all UI ids and always
// appends one scope_removed event even when zero rows existed.
func (m *Manager) DeleteScope(ctx context.Context, scope string) (int64, error) {
	var (
		count    int64
		eventSeq int64
	)
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		n, err := m.DeleteScopeTx(ctx, tx, scope)
		if err != nil {
			return err
		}
		count = n
		nextSeq, err := feedNextSeqTx(ctx, tx)
		if err != nil {
			return err
		}
		eventSeq = nextSeq - 1
		return nil
	})
	if err != nil {
		return 0, internalIfUnknown(err)
	}
	m.publish(eventSeq)
	return count, nil
}

// ResetTx clears all UI-state rows and feed events inside an existing
// transaction and appends one reset event at the next sequence, leaving the
// feed coherent. Callers publish notify after their transaction commits
// (PublishChanged or an equivalent bus publish).
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	nextSeq, err := feedNextSeqTx(ctx, tx)
	if err != nil {
		return apperr.Internal(err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM ui_state`); err != nil {
		return apperr.Internal(err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM ui_state_event`); err != nil {
		return apperr.Internal(err)
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO ui_state_event (seq, op, ui, namespace, key, scope, revision, created_at)
		 VALUES (?, 'reset', '', '', '', '', 0, ?)`,
		nextSeq, m.nowMilli(),
	); err != nil {
		return apperr.Internal(err)
	}
	if err := setFeedNextSeqTx(ctx, tx, nextSeq+1); err != nil {
		return apperr.Internal(err)
	}
	return nil
}

func loadRowTx(ctx context.Context, tx storage.Tx, ui, namespace, key, scope string) (storedRow, bool, error) {
	var (
		row   storedRow
		value string
	)
	err := tx.QueryRow(ctx,
		`SELECT namespace, key, scope, value_json, schema_version, bytes, created_at, updated_at, revision
		 FROM ui_state WHERE ui = ? AND namespace = ? AND key = ? AND scope = ?`,
		ui, namespace, key, scope,
	).Scan(
		&row.Namespace, &row.Key, &row.Scope, &value,
		&row.SchemaVersion, &row.Bytes, &row.CreatedAt, &row.UpdatedAt, &row.Revision,
	)
	if errors.Is(err, storage.ErrNoRows) {
		return storedRow{}, false, nil
	}
	if err != nil {
		return storedRow{}, false, err
	}
	row.Value = json.RawMessage(value)
	return row, true, nil
}

func validateUI(ui string) error {
	if !ValidateUI(ui) {
		return apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid ui %q", ui))
	}
	return nil
}

func validateAddress(ui, namespace, key, scope string) error {
	if err := validateUI(ui); err != nil {
		return err
	}
	if !ValidateNamespace(namespace) {
		return apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid namespace %q", namespace))
	}
	if !ValidateKey(key) {
		return apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid key %q", key))
	}
	if !ValidateScope(scope) {
		return apperr.Validation("invalid ui-state address", fmt.Sprintf("invalid scope %q", scope))
	}
	return nil
}

func conflictErr(current *Row) error {
	var cur any
	if current != nil {
		cur = *current
	}
	return apperr.New(apperr.CodeUIStateConflict, "ui-state revision conflict",
		map[string]any{"current": cur})
}

func limitErr(limit string, cap, current int64) error {
	return apperr.New(apperr.CodeUIStateTooLarge, "ui-state limit exceeded",
		map[string]any{"limit": limit, "cap": cap, "current": current})
}

// internalIfUnknown passes typed app errors through and wraps unexpected
// failures as internal.
func internalIfUnknown(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := apperr.From(err); ok {
		return err
	}
	return apperr.Internal(err)
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// compactJSON validates raw JSON and returns its compact encoding.
func compactJSON(raw []byte) ([]byte, error) {
	if !json.Valid(raw) {
		return nil, errors.New("invalid json")
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func decodeJSONValue(raw []byte) (any, error) {
	if !json.Valid(raw) {
		return nil, errors.New("invalid json")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

func decodeJSONObject(raw []byte) (map[string]any, error) {
	v, err := decodeJSONValue(raw)
	if err != nil {
		return nil, err
	}
	obj, ok := v.(map[string]any)
	if !ok || obj == nil {
		return nil, errors.New("not a JSON object")
	}
	return obj, nil
}

func decodeStoredObject(raw json.RawMessage) (map[string]any, error) {
	return decodeJSONObject(raw)
}

// mergePatch applies RFC 7396 JSON Merge Patch: objects recurse, null deletes
// a key, arrays and scalars replace.
func mergePatch(target, patch any) any {
	patchObj, ok := patch.(map[string]any)
	if !ok {
		return patch
	}
	targetObj, ok := target.(map[string]any)
	if !ok || targetObj == nil {
		targetObj = map[string]any{}
	}
	for key, patchVal := range patchObj {
		if patchVal == nil {
			delete(targetObj, key)
			continue
		}
		targetObj[key] = mergePatch(targetObj[key], patchVal)
	}
	return targetObj
}
