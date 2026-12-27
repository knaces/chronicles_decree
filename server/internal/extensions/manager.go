package extensions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// ChangeNotifier is the optional post-commit callback for extension mutations.
// It receives the chat id and scroll invalidation change after the chat write
// transaction has committed.
type ChangeNotifier func(chatID string, change scroll.Change)

// Manager is the sole SQL writer of extension_store. All mutations run inside
// the caller's chat transaction; schema validation, revision CAS, and caps are
// checked before SQL writes.
type Manager struct {
	mu       sync.RWMutex
	clock    func() time.Time
	caps     Caps
	hooks    StoreHooks
	notifier ChangeNotifier
}

// SetNotifier installs the optional post-commit change callback. nil (the
// default) disables notification. Set before use; mutations read the callback
// under the manager mutex.
func (m *Manager) SetNotifier(fn ChangeNotifier) {
	m.mu.Lock()
	m.notifier = fn
	m.mu.Unlock()
}

func (m *Manager) notifyChange(chatID string, change scroll.Change) {
	m.mu.RLock()
	fn := m.notifier
	m.mu.RUnlock()
	if fn != nil {
		fn(chatID, change)
	}
}

// SetCaps replaces the manager caps (tests and future tuning). Zero/negative
// caps fall back to DefaultCaps.
func (m *Manager) SetCaps(caps Caps) {
	caps = normalizeCaps(caps)
	m.mu.Lock()
	m.caps = caps
	m.mu.Unlock()
}

// Caps returns the manager's current caps.
func (m *Manager) Caps() Caps {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.caps
}

func (m *Manager) capsSnapshot() Caps {
	return m.Caps()
}

// ValidateDefinition validates one card extension definition envelope using
// this manager's caps.
func (m *Manager) ValidateDefinition(raw json.RawMessage) (Definition, error) {
	return ValidateDefinitionWithCaps(raw, m.Caps())
}

// ValidateDefinitions validates card extension definitions using this
// manager's caps (envelope, duplicates, init and chat-wide init caps).
func (m *Manager) ValidateDefinitions(raws []json.RawMessage) ([]Definition, error) {
	return ValidateDefinitionsWithCaps(raws, m.Caps())
}

// ValidDefinitions validates raw definitions with this manager's caps, skips
// malformed/over-cap entries, and keeps the first valid definition per ext_uid.
func (m *Manager) ValidDefinitions(raws []json.RawMessage) []Definition {
	return validDefinitionsWithCaps(raws, m.Caps())
}

func (m *Manager) nowMs() int64 {
	m.mu.RLock()
	clock := m.clock
	m.mu.RUnlock()
	if clock == nil {
		clock = time.Now
	}
	return clock().UnixMilli()
}

type storedRecord struct {
	Record
	bytes int64
}

func scanStoredRecord(row storage.Row) (storedRecord, error) {
	var (
		out      storedRecord
		value    string
		byteSize int64
	)
	if err := row.Scan(&out.ExtUID, &out.Namespace, &out.Entry, &value, &byteSize,
		&out.CreatedAt, &out.UpdatedAt, &out.Revision); err != nil {
		return storedRecord{}, err
	}
	out.ValueJSON = value
	out.bytes = byteSize
	return out, nil
}

func normalizeRecordKey(extUID, namespace, entry string) (string, string, string, error) {
	extUID = strings.TrimSpace(extUID)
	namespace = strings.TrimSpace(namespace)
	entry = strings.TrimSpace(entry)
	if extUID == "" {
		return "", "", "", apperr.Validation("invalid extension record", "ext_uid is required")
	}
	if namespace == "" {
		return "", "", "", apperr.Validation("invalid extension record", "namespace is required")
	}
	if entry == "" {
		return "", "", "", apperr.Validation("invalid extension record", "entry is required")
	}
	return extUID, namespace, entry, nil
}

func readStoredRecordTx(ctx context.Context, tx storage.Tx, extUID, namespace, entry string) (storedRecord, bool, error) {
	rec, err := scanStoredRecord(tx.QueryRow(ctx,
		`SELECT ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision
		 FROM extension_store WHERE ext_uid = ? AND namespace = ? AND entry = ?`,
		extUID, namespace, entry))
	if errors.Is(err, storage.ErrNoRows) {
		return storedRecord{}, false, nil
	}
	if err != nil {
		return storedRecord{}, false, err
	}
	return rec, true, nil
}

// ListRecords returns every extension record ordered by (ext_uid, namespace,
// entry). It is read-only and includes records whose definition is missing.
func (m *Manager) ListRecords(ctx context.Context, tx storage.Tx) ([]Record, error) {
	rows, err := tx.Query(ctx,
		`SELECT ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision
		 FROM extension_store ORDER BY ext_uid ASC, namespace ASC, entry ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Record{}
	for rows.Next() {
		rec, err := scanStoredRecord(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec.Record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// Get returns one stored record; a missing record is apperr.NotFound.
func (m *Manager) Get(ctx context.Context, tx storage.Tx, extUID, namespace, entry string) (Record, error) {
	extUID, namespace, entry, err := normalizeRecordKey(extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	rec, exists, err := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	if !exists {
		return Record{}, apperr.NotFound("extension record not found")
	}
	return rec.Record, nil
}

func extUsageTx(ctx context.Context, tx storage.Tx, extUID string) (rows, bytes int64, err error) {
	err = tx.QueryRow(ctx,
		`SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM extension_store WHERE ext_uid = ?`,
		extUID).Scan(&rows, &bytes)
	return rows, bytes, err
}

func chatUsageTx(ctx context.Context, tx storage.Tx) (rows, bytes int64, err error) {
	err = tx.QueryRow(ctx,
		`SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM extension_store`).Scan(&rows, &bytes)
	return rows, bytes, err
}

func (m *Manager) checkCapsTx(ctx context.Context, tx storage.Tx, extUID string, newBytes int64,
	current storedRecord, exists bool) error {
	caps := m.capsSnapshot()
	if err := checkRowCap(caps, newBytes); err != nil {
		return err
	}
	extRows, extBytes, err := extUsageTx(ctx, tx, extUID)
	if err != nil {
		return err
	}
	chatRows, chatBytes, err := chatUsageTx(ctx, tx)
	if err != nil {
		return err
	}
	return checkStoreCaps(caps, newBytes, exists, current.bytes, extRows, extBytes, chatRows, chatBytes)
}

// Set writes one extension record inside the caller's write transaction.
//
// expectedRevision > 0 requires the current revision to match (missing record
// is NotFound); expectedRevision == 0 creates only (existing row conflicts with
// current); expectedRevision < 0 is the command upsert path (writes current+1,
// or 1 when absent). Schema-invalid values, malformed JSON, unknown active
// definitions/namespaces, and cap violations write nothing.
func (m *Manager) Set(ctx context.Context, tx storage.Tx, defs []Definition, extUID, namespace, entry string,
	value json.RawMessage, expectedRevision int64) (Record, error) {
	extUID, namespace, entry, err := normalizeRecordKey(extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	def, ok := definitionByUID(defs, extUID)
	if !ok {
		return Record{}, apperr.NotFound("extension definition not found")
	}
	ns, ok := def.namespace(namespace)
	if !ok {
		return Record{}, apperr.NotFound("extension namespace not found")
	}
	decoded, err := library.DecodeStrictJSONValue(value)
	if err != nil {
		return Record{}, apperr.Validation("invalid extension value", library.ErrorText(err))
	}
	ns.clamp(decoded)
	if err := validateValue(ns.schema, decoded, "invalid extension value", "value"); err != nil {
		return Record{}, err
	}
	canonicalBytes, err := json.Marshal(decoded)
	if err != nil {
		return Record{}, apperr.Internal(fmt.Errorf("extensions: canonicalize value: %w", err))
	}
	canonical := string(canonicalBytes)

	current, exists, err := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	switch {
	case expectedRevision > 0:
		if !exists {
			return Record{}, apperr.NotFound("extension record not found")
		}
		if current.Revision != expectedRevision {
			return Record{}, apperr.Conflict("extension record revision conflict", current.Record)
		}
	case expectedRevision == 0:
		if exists {
			return Record{}, apperr.Conflict("extension record revision conflict", current.Record)
		}
	}
	if err := m.checkCapsTx(ctx, tx, extUID, int64(len(canonicalBytes)), current, exists); err != nil {
		return Record{}, err
	}
	now := m.nowMs()
	if !exists {
		_, err := tx.Exec(ctx,
			`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
			extUID, namespace, entry, canonical, len(canonicalBytes), now, now)
		if err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				fresh, found, ferr := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
				if ferr != nil {
					return Record{}, ferr
				}
				if found {
					return Record{}, apperr.Conflict("extension record revision conflict", fresh.Record)
				}
				return Record{}, apperr.Conflict("extension record revision conflict", nil)
			}
			return Record{}, err
		}
		return Record{
			ExtUID: extUID, Namespace: namespace, Entry: entry,
			ValueJSON: canonical, Revision: 1, CreatedAt: now, UpdatedAt: now,
		}, nil
	}

	matched, err := storage.ExecCAS(ctx, tx,
		`UPDATE extension_store SET value_json = ?, bytes = ?, updated_at = ?, revision = revision + 1
		 WHERE ext_uid = ? AND namespace = ? AND entry = ? AND revision = ?`,
		canonical, len(canonicalBytes), now, extUID, namespace, entry, current.Revision)
	if err != nil {
		return Record{}, err
	}
	if !matched {
		fresh, found, ferr := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
		if ferr != nil {
			return Record{}, ferr
		}
		if found {
			return Record{}, apperr.Conflict("extension record revision conflict", fresh.Record)
		}
		return Record{}, apperr.NotFound("extension record not found")
	}
	return Record{
		ExtUID: extUID, Namespace: namespace, Entry: entry,
		ValueJSON: canonical, Revision: current.Revision + 1,
		CreatedAt: current.CreatedAt, UpdatedAt: now,
	}, nil
}

// Delete removes one record inside the caller's write transaction. A positive
// expectedRevision requires an exact match; zero or negative deletes the latest
// revision unconditionally. It returns the deleted record; a missing record is
// NotFound and a revision mismatch is Conflict with the current record.
func (m *Manager) Delete(ctx context.Context, tx storage.Tx, extUID, namespace, entry string, expectedRevision int64) (Record, error) {
	extUID, namespace, entry, err := normalizeRecordKey(extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	current, exists, err := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	if !exists {
		return Record{}, apperr.NotFound("extension record not found")
	}
	if expectedRevision > 0 && current.Revision != expectedRevision {
		return Record{}, apperr.Conflict("extension record revision conflict", current.Record)
	}
	matched, err := storage.ExecCAS(ctx, tx,
		`DELETE FROM extension_store WHERE ext_uid = ? AND namespace = ? AND entry = ? AND revision = ?`,
		extUID, namespace, entry, current.Revision)
	if err != nil {
		return Record{}, err
	}
	if !matched {
		fresh, found, ferr := readStoredRecordTx(ctx, tx, extUID, namespace, entry)
		if ferr != nil {
			return Record{}, ferr
		}
		if found {
			return Record{}, apperr.Conflict("extension record revision conflict", fresh.Record)
		}
		return Record{}, apperr.NotFound("extension record not found")
	}
	return current.Record, nil
}

type plannedInit struct {
	extUID, namespace, entry, valueJSON string
	rowBytes                            int64
}

// InitTx inserts definition init records in card order (namespaces and entries
// sorted) only when the key is absent. It validates schema/caps before writing
// any row and is idempotent when re-run.
func (m *Manager) InitTx(ctx context.Context, tx storage.Tx, defs []Definition) error {
	if len(defs) == 0 {
		return nil
	}
	caps := m.capsSnapshot()
	rows, err := tx.Query(ctx, `SELECT ext_uid, namespace, entry, bytes FROM extension_store`)
	if err != nil {
		return err
	}
	existing := map[string]bool{}
	extRows := map[string]int64{}
	extBytes := map[string]int64{}
	var chatRows, chatBytes int64
	for rows.Next() {
		var extUID, namespace, entry string
		var byteSize int64
		if err := rows.Scan(&extUID, &namespace, &entry, &byteSize); err != nil {
			_ = rows.Close()
			return err
		}
		key := extUID + "\x00" + namespace + "\x00" + entry
		existing[key] = true
		extRows[extUID]++
		extBytes[extUID] += byteSize
		chatRows++
		chatBytes += byteSize
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}

	plannedKeys := map[string]bool{}
	var planned []plannedInit
	for _, def := range defs {
		if len(def.Init) == 0 {
			continue
		}
		nsNames := make([]string, 0, len(def.Init))
		for name := range def.Init {
			nsNames = append(nsNames, name)
		}
		sort.Strings(nsNames)
		for _, nsName := range nsNames {
			entries := def.Init[nsName]
			entryNames := make([]string, 0, len(entries))
			for entry := range entries {
				entryNames = append(entryNames, entry)
			}
			sort.Strings(entryNames)
			ns, ok := def.namespace(nsName)
			if !ok {
				return apperr.Validation("invalid extension definition",
					fmt.Sprintf("extension.init: namespace %q is not declared", nsName))
			}
			for _, entry := range entryNames {
				entryKey := strings.TrimSpace(entry)
				if entryKey == "" {
					return apperr.Validation("invalid extension definition",
						"extension.init: entry id must not be empty")
				}
				key := def.ExtUID + "\x00" + nsName + "\x00" + entryKey
				if existing[key] || plannedKeys[key] {
					continue
				}
				decoded, err := library.DecodeStrictJSONValue(entries[entry])
				if err != nil {
					return apperr.Validation("invalid extension definition", library.ErrorText(err))
				}
				if err := validateValue(ns.schema, decoded, "invalid extension definition", "extension.init."+nsName+"."+entryKey); err != nil {
					return err
				}
				canonicalBytes, err := json.Marshal(ns.withDefaults(decoded))
				if err != nil {
					return apperr.Internal(fmt.Errorf("extensions: canonicalize init value: %w", err))
				}
				rowBytes := int64(len(canonicalBytes))
				if err := checkStoreCaps(caps, rowBytes, false, 0,
					extRows[def.ExtUID], extBytes[def.ExtUID], chatRows, chatBytes); err != nil {
					return err
				}
				extRows[def.ExtUID]++
				extBytes[def.ExtUID] += rowBytes
				chatRows++
				chatBytes += rowBytes
				plannedKeys[key] = true
				planned = append(planned, plannedInit{
					extUID: def.ExtUID, namespace: nsName, entry: entryKey,
					valueJSON: string(canonicalBytes), rowBytes: rowBytes,
				})
			}
		}
	}
	if len(planned) == 0 {
		return nil
	}
	now := m.nowMs()
	added := make(dataset, len(planned))
	for _, item := range planned {
		if _, err := tx.Exec(ctx,
			`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
			item.extUID, item.namespace, item.entry, item.valueJSON, item.rowBytes, now, now); err != nil {
			return err
		}
		added[dataKey{item.extUID, item.namespace, item.entry}] = json.RawMessage(item.valueJSON)
	}
	return m.addStartingTx(ctx, tx, added)
}

// Clone copies every source extension record into the destination transaction
// with identical value, bytes, revision, and timestamps. The source is
// untouched and no init records are generated.
func (m *Manager) Clone(ctx context.Context, srcTx, dstTx storage.Tx) error {
	rows, err := srcTx.Query(ctx,
		`SELECT ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision
		 FROM extension_store ORDER BY ext_uid ASC, namespace ASC, entry ASC`)
	if err != nil {
		return err
	}
	var records []storedRecord
	for rows.Next() {
		rec, err := scanStoredRecord(rows)
		if err != nil {
			_ = rows.Close()
			return err
		}
		records = append(records, rec)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, rec := range records {
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			rec.ExtUID, rec.Namespace, rec.Entry, rec.ValueJSON, rec.bytes,
			rec.CreatedAt, rec.UpdatedAt, rec.Revision); err != nil {
			return err
		}
	}
	return cloneDatasetsTx(ctx, srcTx, dstTx)
}

// ImportTx writes exported records into a new chat. Like Clone it keeps records
// whose definition is missing here; values must be JSON and fit the caps.
func (m *Manager) ImportTx(ctx context.Context, tx storage.Tx, records []Record) error {
	now := m.nowMs()
	for _, rec := range records {
		extUID, namespace, entry, err := normalizeRecordKey(rec.ExtUID, rec.Namespace, rec.Entry)
		if err != nil {
			return err
		}
		decoded, err := library.DecodeStrictJSONValue([]byte(rec.ValueJSON))
		if err != nil {
			return apperr.Validation("invalid extension value", library.ErrorText(err))
		}
		value, err := json.Marshal(decoded)
		if err != nil {
			return apperr.Internal(fmt.Errorf("extensions: canonicalize value: %w", err))
		}
		if err := m.checkCapsTx(ctx, tx, extUID, int64(len(value)), storedRecord{}, false); err != nil {
			return err
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO extension_store (ext_uid, namespace, entry, value_json, bytes, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
			extUID, namespace, entry, string(value), len(value), now, now)
		if errors.Is(err, storage.ErrConstraint) {
			return apperr.Validation("invalid extension record", "duplicate record "+extUID+"/"+namespace+"/"+entry)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// ReadSnapshot builds the scroll extension snapshot: ordered valid definitions
// and current records ordered by (ext_uid, namespace, entry). Records under
// missing definitions are preserved for raw display but never render because
// the scroll contributor iterates definitions only. Image fields are left out
// of the records, not of Values: a card that wants them in a prompt names them.
func (m *Manager) ReadSnapshot(ctx context.Context, tx storage.Tx, defs []Definition) (*scroll.ExtensionSnapshot, error) {
	records, err := m.ListRecords(ctx, tx)
	if err != nil {
		return nil, err
	}
	snap := &scroll.ExtensionSnapshot{
		Definitions: make([]scroll.ExtensionDefinition, 0, len(defs)),
		Records:     make([]scroll.ExtensionRecord, 0, len(records)),
		Values:      func(character string) (map[string]any, error) { return recordValues(defs, records, character) },
	}
	for _, def := range defs {
		snap.Definitions = append(snap.Definitions, def.toScrollDefinition())
	}
	for _, rec := range records {
		value, err := withoutPictures(defs, rec)
		if err != nil {
			return nil, err
		}
		if value == "" {
			continue
		}
		snap.Records = append(snap.Records, scroll.ExtensionRecord{
			ExtUID: rec.ExtUID, Namespace: rec.Namespace, Entry: rec.Entry,
			ValueJSON: value, Revision: rec.Revision, UpdatedAt: rec.UpdatedAt,
		})
	}
	return snap, nil
}
