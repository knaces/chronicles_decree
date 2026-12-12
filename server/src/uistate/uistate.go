// Package uistate owns per-UI state documents: the address grammar, profile
// limits, revision tokens, and error mapping over the storage ui_state table.
// A UI id names one built web UI; its state rows are namespaced, keyed, and
// scoped ("ui" or "chat:<id>").
package uistate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/themeid"
)

// Limits caps one UI id and the whole profile. A zero cap is not enforced.
type Limits struct {
	RowsPerUI       int64 `json:"rowsPerUI"`
	BytesPerUI      int64 `json:"bytesPerUI"`
	BytesPerProfile int64 `json:"bytesPerProfile"`
}

// DefaultLimits is the shipped budget: 64k rows and 8 MiB per UI id, 64 MiB
// per profile.
var DefaultLimits = Limits{RowsPerUI: 65536, BytesPerUI: 8 << 20, BytesPerProfile: 64 << 20}

// Row is one state document. The caller already knows the UI id.
type Row struct {
	Namespace     string          `json:"namespace"`
	Key           string          `json:"key"`
	Scope         string          `json:"scope"`
	Revision      int64           `json:"revision"`
	SchemaVersion int64           `json:"schemaVersion"`
	UpdatedAt     int64           `json:"updatedAt"`
	Bytes         int64           `json:"bytes"`
	Value         json.RawMessage `json:"value"`
}

// ReadRequest selects one or more namespaces. Select maps a namespace to its
// keys; an empty list selects every key of that namespace.
type ReadRequest struct {
	Scopes []string            `json:"scopes"`
	Select map[string][]string `json:"select"`
}

// ReadResult carries the profile limits once plus the selected rows.
type ReadResult struct {
	Limits Limits `json:"limits"`
	Rows   []Row  `json:"rows"`
}

// IndexRow is one row's metadata, without its value. The caller already knows
// the UI id.
type IndexRow struct {
	Namespace     string `json:"namespace"`
	Key           string `json:"key"`
	Scope         string `json:"scope"`
	Revision      int64  `json:"revision"`
	SchemaVersion int64  `json:"schemaVersion"`
	UpdatedAt     int64  `json:"updatedAt"`
	Bytes         int64  `json:"bytes"`
}

// Usage counts the rows and bytes one UI id currently occupies.
type Usage struct {
	Rows  int64 `json:"rows"`
	Bytes int64 `json:"bytes"`
}

// IndexResult is the metadata view: rows without values plus the usage
// counters one UI id currently occupies.
type IndexResult struct {
	Limits Limits     `json:"limits"`
	Rows   []IndexRow `json:"rows"`
	Usage  Usage      `json:"usage"`
}

// PutRequest is one value or patch write. Exactly one of Value/Patch (nil
// means absent) is required. Revision 0 creates; a positive revision must
// match. Overwrite skips the token.
type PutRequest struct {
	Namespace     string          `json:"namespace"`
	Key           string          `json:"key"`
	Scope         string          `json:"scope"`
	Value         json.RawMessage `json:"value,omitempty"`
	Patch         json.RawMessage `json:"patch,omitempty"`
	Revision      int64           `json:"revision"`
	SchemaVersion int64           `json:"schemaVersion"`
	Overwrite     bool            `json:"overwrite"`
}

// Manager-facing errors.
var (
	ErrMissing         = errors.New("ui state: not found")
	ErrConflict        = errors.New("ui state: revision conflict")
	ErrLimit           = errors.New("ui state: limit exceeded")
	ErrTooLarge        = errors.New("ui state: value too large")
	ErrValidation      = errors.New("ui state: invalid request")
	ErrRelabelConflict = errors.New("ui state: relabel conflict")
)

// ConflictError reports the row that won the race (nil when it is absent).
type ConflictError struct {
	Current *Row
}

func (e *ConflictError) Error() string {
	if e == nil || e.Current == nil {
		return "ui state: revision conflict (row absent)"
	}
	return fmt.Sprintf("ui state: revision conflict (current revision %d)", e.Current.Revision)
}

// Is reports the sentinel so callers compare with errors.Is.
func (e *ConflictError) Is(target error) bool { return target == ErrConflict }

// LimitError names the cap that was crossed.
type LimitError struct {
	Limit   string
	Cap     int64
	Current int64
}

func (e *LimitError) Error() string {
	return fmt.Sprintf("ui state: %s limit exceeded: %d > %d", e.Limit, e.Current, e.Cap)
}

// Is reports the sentinel so callers compare with errors.Is.
func (e *LimitError) Is(target error) bool { return target == ErrLimit }

// TooLargeError reports one document over the per-UI byte cap.
type TooLargeError struct {
	Bytes int64
	Cap   int64
}

func (e *TooLargeError) Error() string {
	return fmt.Sprintf("ui state: value is %d bytes (cap %d)", e.Bytes, e.Cap)
}

// Is reports the sentinel so callers compare with errors.Is.
func (e *TooLargeError) Is(target error) bool { return target == ErrTooLarge }

// Manager wraps the storage repo with the grammar and limits.
type Manager struct {
	store  *storage.Manager
	limits Limits
}

// New wraps a storage manager with the shipped limits.
func New(store *storage.Manager) *Manager {
	return &Manager{store: store, limits: DefaultLimits}
}

// Limits reports the enforced profile limits.
func (m *Manager) Limits() Limits { return m.limits }

// Namespace and key grammars: one compiled pattern each, no other rules.
// A key is a DB composite-key component: case-sensitive and byte-exact, not a
// filename; ui_id and namespace stay lowercase (path/folder identifiers).
var (
	namespacePattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)
	keyPattern       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	scopeChatPattern = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
)

// ValidateUIID reports a well-formed, non-reserved UI id.
func ValidateUIID(id string) bool { return themeid.Valid(id) && !themeid.Reserved(id) }

// ValidateNamespace reports a well-formed state namespace.
func ValidateNamespace(namespace string) bool { return namespacePattern.MatchString(namespace) }

// ValidateKey reports a well-formed state key.
func ValidateKey(key string) bool { return keyPattern.MatchString(key) }

// ValidateScope reports "ui" or a "<kind>:<id>" entity scope such as
// "chat:7".
func ValidateScope(scope string) bool {
	return scope == "ui" || scopeChatPattern.MatchString(scope)
}

// maxScopesPerRead bounds one read fan-out.
const maxScopesPerRead = 8

// Get returns one state document.
func (m *Manager) Get(ctx context.Context, uiID, namespace, key, scope string) (Row, error) {
	if err := validateAddress(uiID, namespace, key, scope); err != nil {
		return Row{}, err
	}
	rec, err := m.store.GetUIState(ctx, uiID, namespace, key, scope)
	if err != nil {
		return Row{}, mapStorageError(err)
	}
	return fromStorageRow(rec), nil
}

// Read returns the selected rows plus the profile limits.
func (m *Manager) Read(ctx context.Context, uiID string, req ReadRequest) (ReadResult, error) {
	if !ValidateUIID(uiID) {
		return ReadResult{}, fmt.Errorf("%w: invalid ui id %q", ErrValidation, uiID)
	}
	scopes := make([]string, 0, len(req.Scopes))
	seenScopes := make(map[string]bool, len(req.Scopes))
	for _, scope := range req.Scopes {
		if seenScopes[scope] {
			continue
		}
		seenScopes[scope] = true
		scopes = append(scopes, scope)
	}
	if len(scopes) == 0 {
		return ReadResult{}, fmt.Errorf("%w: at least one scope is required", ErrValidation)
	}
	if len(scopes) > maxScopesPerRead {
		return ReadResult{}, fmt.Errorf("%w: %d scopes (max %d)",
			ErrValidation, len(scopes), maxScopesPerRead)
	}
	for _, scope := range scopes {
		if !ValidateScope(scope) {
			return ReadResult{}, fmt.Errorf("%w: invalid scope %q", ErrValidation, scope)
		}
	}
	selectKeys := make(map[string][]string, len(req.Select))
	for namespace, keys := range req.Select {
		if !ValidateNamespace(namespace) {
			return ReadResult{}, fmt.Errorf("%w: invalid namespace %q", ErrValidation, namespace)
		}
		clean := make([]string, 0, len(keys))
		seenKeys := make(map[string]bool, len(keys))
		for _, key := range keys {
			if !ValidateKey(key) {
				return ReadResult{}, fmt.Errorf("%w: invalid key %q", ErrValidation, key)
			}
			if seenKeys[key] {
				continue
			}
			seenKeys[key] = true
			clean = append(clean, key)
		}
		selectKeys[namespace] = clean
	}
	recs, err := m.store.ReadUIState(ctx, uiID, scopes, selectKeys)
	if err != nil {
		return ReadResult{}, mapStorageError(err)
	}
	rows := make([]Row, 0, len(recs))
	for _, rec := range recs {
		rows = append(rows, fromStorageRow(rec))
	}
	return ReadResult{Limits: m.limits, Rows: rows}, nil
}

// Index lists row metadata for one UI id, optionally narrowed to a scope
// and/or namespace, plus current usage.
func (m *Manager) Index(ctx context.Context, uiID, scope, namespace string) (IndexResult, error) {
	if !ValidateUIID(uiID) {
		return IndexResult{}, fmt.Errorf("%w: invalid ui id %q", ErrValidation, uiID)
	}
	if scope != "" && !ValidateScope(scope) {
		return IndexResult{}, fmt.Errorf("%w: invalid scope %q", ErrValidation, scope)
	}
	if namespace != "" && !ValidateNamespace(namespace) {
		return IndexResult{}, fmt.Errorf("%w: invalid namespace %q", ErrValidation, namespace)
	}
	rows, err := m.store.IndexUIState(ctx, uiID, scope, namespace)
	if err != nil {
		return IndexResult{}, mapStorageError(err)
	}
	usage, err := m.store.UIStateUsage(ctx, uiID)
	if err != nil {
		return IndexResult{}, mapStorageError(err)
	}
	out := make([]IndexRow, 0, len(rows))
	for _, rec := range rows {
		out = append(out, fromStorageIndexRow(rec))
	}
	return IndexResult{
		Limits: m.limits,
		Rows:   out,
		Usage:  Usage{Rows: usage.Rows, Bytes: usage.Bytes},
	}, nil
}

// Put creates or updates one state document and reports whether the row was
// created.
func (m *Manager) Put(ctx context.Context, uiID string, req PutRequest) (Row, bool, error) {
	if err := validateAddress(uiID, req.Namespace, req.Key, req.Scope); err != nil {
		return Row{}, false, err
	}
	// Zero keeps its documented meaning: revision 0 creates (or expects an
	// absent row), schemaVersion 0 takes the storage default.
	if req.Revision < 0 {
		return Row{}, false, fmt.Errorf("%w: revision must not be negative", ErrValidation)
	}
	if req.SchemaVersion < 0 {
		return Row{}, false, fmt.Errorf("%w: schemaVersion must not be negative", ErrValidation)
	}
	hasValue := req.Value != nil
	hasPatch := req.Patch != nil
	if hasValue == hasPatch {
		return Row{}, false, fmt.Errorf("%w: exactly one of value or patch is required", ErrValidation)
	}
	if hasValue {
		if !json.Valid(req.Value) {
			return Row{}, false, fmt.Errorf("%w: value is not valid JSON", ErrValidation)
		}
		if m.limits.BytesPerUI > 0 && int64(len(req.Value)) > m.limits.BytesPerUI {
			return Row{}, false, &TooLargeError{Bytes: int64(len(req.Value)), Cap: m.limits.BytesPerUI}
		}
	} else {
		var probe map[string]json.RawMessage
		if err := json.Unmarshal(req.Patch, &probe); err != nil || probe == nil {
			return Row{}, false, fmt.Errorf("%w: patch is not a JSON object", ErrValidation)
		}
	}
	rec, created, err := m.store.PutUIState(ctx, storage.UIStateWrite{
		UIID:          uiID,
		Namespace:     req.Namespace,
		Key:           req.Key,
		Scope:         req.Scope,
		Value:         req.Value,
		Patch:         req.Patch,
		HasValue:      hasValue,
		HasPatch:      hasPatch,
		Revision:      req.Revision,
		SchemaVersion: req.SchemaVersion,
		Overwrite:     req.Overwrite,
		Limits: storage.UIStateLimits{
			RowsPerUI:       m.limits.RowsPerUI,
			BytesPerUI:      m.limits.BytesPerUI,
			BytesPerProfile: m.limits.BytesPerProfile,
		},
	})
	if err != nil {
		return Row{}, false, mapStorageError(err)
	}
	return fromStorageRow(rec), created, nil
}

// Delete removes one state document; a missing row is not an error.
func (m *Manager) Delete(ctx context.Context, uiID, namespace, key, scope string) error {
	if err := validateAddress(uiID, namespace, key, scope); err != nil {
		return err
	}
	return mapStorageError(m.store.DeleteUIStateRow(ctx, uiID, namespace, key, scope))
}

// DeleteNamespace removes every key of one namespace in one scope.
func (m *Manager) DeleteNamespace(ctx context.Context, uiID, namespace, scope string) (int64, error) {
	if !ValidateUIID(uiID) {
		return 0, fmt.Errorf("%w: invalid ui id %q", ErrValidation, uiID)
	}
	if !ValidateNamespace(namespace) {
		return 0, fmt.Errorf("%w: invalid namespace %q", ErrValidation, namespace)
	}
	if !ValidateScope(scope) {
		return 0, fmt.Errorf("%w: invalid scope %q", ErrValidation, scope)
	}
	rows, err := m.store.DeleteUIStateNamespace(ctx, uiID, namespace, scope)
	return rows, mapStorageError(err)
}

// DeleteUI removes every row owned by one UI id.
func (m *Manager) DeleteUI(ctx context.Context, uiID string) (int64, error) {
	if !ValidateUIID(uiID) {
		return 0, fmt.Errorf("%w: invalid ui id %q", ErrValidation, uiID)
	}
	rows, err := m.store.DeleteUIStateUI(ctx, uiID)
	return rows, mapStorageError(err)
}

// DeleteScope removes every row of one scope across all UI ids.
func (m *Manager) DeleteScope(ctx context.Context, scope string) (int64, error) {
	if !ValidateScope(scope) {
		return 0, fmt.Errorf("%w: invalid scope %q", ErrValidation, scope)
	}
	rows, err := m.store.DeleteUIStateScope(ctx, scope)
	return rows, mapStorageError(err)
}

// Relabel moves every row from one UI id to another. A collision without
// overwrite returns ErrRelabelConflict.
func (m *Manager) Relabel(ctx context.Context, from, to string, overwrite bool) (int64, error) {
	if !ValidateUIID(from) {
		return 0, fmt.Errorf("%w: invalid ui id %q", ErrValidation, from)
	}
	if !ValidateUIID(to) {
		return 0, fmt.Errorf("%w: invalid ui id %q", ErrValidation, to)
	}
	rows, err := m.store.RelabelUIState(ctx, from, to, overwrite)
	return rows, mapStorageError(err)
}

func validateAddress(uiID, namespace, key, scope string) error {
	if !ValidateUIID(uiID) {
		return fmt.Errorf("%w: invalid ui id %q", ErrValidation, uiID)
	}
	if !ValidateNamespace(namespace) {
		return fmt.Errorf("%w: invalid namespace %q", ErrValidation, namespace)
	}
	if !ValidateKey(key) {
		return fmt.Errorf("%w: invalid key %q", ErrValidation, key)
	}
	if !ValidateScope(scope) {
		return fmt.Errorf("%w: invalid scope %q", ErrValidation, scope)
	}
	return nil
}

func fromStorageRow(rec storage.UIStateRow) Row {
	return Row{
		Namespace:     rec.Namespace,
		Key:           rec.Key,
		Scope:         rec.Scope,
		Revision:      rec.Revision,
		SchemaVersion: rec.SchemaVersion,
		UpdatedAt:     rec.UpdatedAt,
		Bytes:         rec.Bytes,
		Value:         rec.Value,
	}
}

// fromStorageIndexRow drops the UI id: the caller already scoped the query.
func fromStorageIndexRow(rec storage.UIStateIndexRow) IndexRow {
	return IndexRow{
		Namespace:     rec.Namespace,
		Key:           rec.Key,
		Scope:         rec.Scope,
		Revision:      rec.Revision,
		SchemaVersion: rec.SchemaVersion,
		UpdatedAt:     rec.UpdatedAt,
		Bytes:         rec.Bytes,
	}
}

// mapStorageError translates repo errors into the manager's sentinels and
// typed details.
func mapStorageError(err error) error {
	if err == nil {
		return nil
	}
	var conflict *storage.UIStateConflictError
	if errors.As(err, &conflict) {
		out := &ConflictError{}
		if conflict.Current != nil {
			current := fromStorageRow(*conflict.Current)
			out.Current = &current
		}
		return out
	}
	var limit *storage.UIStateLimitError
	if errors.As(err, &limit) {
		return &LimitError{Limit: limit.Limit, Cap: limit.Cap, Current: limit.Current}
	}
	var tooLarge *storage.UIStateTooLargeError
	if errors.As(err, &tooLarge) {
		return &TooLargeError{Bytes: tooLarge.Bytes, Cap: tooLarge.Cap}
	}
	switch {
	case errors.Is(err, storage.ErrUIStateNotObject):
		return fmt.Errorf("%w: %w", ErrValidation, err)
	case errors.Is(err, storage.ErrRelabelConflict):
		return fmt.Errorf("%w: %w", ErrRelabelConflict, err)
	case errors.Is(err, storage.ErrNotFound):
		return fmt.Errorf("%w: %w", ErrMissing, err)
	}
	return err
}
