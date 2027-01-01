// Package promptbook owns user-defined promptbook entries in the
// promptbook_entry table. It is the sole writer of that table; cards never
// embed promptbook references.
package promptbook

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/storage"
)

const kindName = "promptbook"

// Entry is a stored promptbook supplement.
type Entry struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	DisplayName string   `json:"display_name"`
	Placement   string   `json:"placement"`
	Text        string   `json:"text"`
	Scope       []string `json:"scope"`
	CreatedBy   string   `json:"created_by"`
	Version     string   `json:"version"`
	Tags        []string `json:"tags"`
	// Note is the creator's notes: for people, never in a prompt.
	Note        string `json:"note"`
	Fingerprint string `json:"fingerprint"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	Revision    int64  `json:"revision"`
}

// Input is the create/update/import/export surface for a promptbook entry.
type Input struct {
	Name      string   `json:"name"`
	Placement string   `json:"placement"`
	Text      string   `json:"text"`
	Scope     []string `json:"scope,omitempty"`
	CreatedBy string   `json:"created_by,omitempty"`
	Version   string   `json:"version,omitempty"`
	Tags      []string `json:"tags,omitempty"`
	Note      string   `json:"note,omitempty"`
}

// PreparedEntry is a normalized and validated promptbook import input.
type PreparedEntry struct {
	Input       Input
	Fingerprint string
}

// Hooks are optional semantic validators wired at integration.
type Hooks struct {
	// NormalizeScope validates/canonicalizes the prompt surface set.
	NormalizeScope func([]string) ([]string, error)
	// ValidatePlacement validates the placement vocabulary.
	ValidatePlacement func(string) error
}

func (h Hooks) normalizeScope(raw []string) ([]string, error) {
	if h.NormalizeScope != nil {
		out, err := h.NormalizeScope(raw)
		if out == nil {
			out = []string{}
		}
		return out, err
	}
	out := make([]string, len(raw))
	copy(out, raw)
	return out, nil
}

func (h Hooks) validatePlacement(placement string) error {
	if h.ValidatePlacement != nil {
		return h.ValidatePlacement(placement)
	}
	if strings.TrimSpace(placement) == "" {
		return apperr.Validation("placement is required", "placement")
	}
	return nil
}

// Manager owns promptbook entries in the profile promptbook_entry table.
type Manager struct {
	db         *storage.DB
	clock      func() time.Time
	hooks      Hooks
	notify     func(kind, id string)
	deleteRefs library.DeleteReferencePreparer
}

// New creates a promptbook manager over db.
func New(db *storage.DB, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{db: db, clock: clock, hooks: hooks}
}

// SetNotifier installs a post-commit change callback (kind, id).
func (m *Manager) SetNotifier(fn func(kind, id string)) { m.notify = fn }

// SetDeleteReferencePreparer installs the inbound reference guard invoked by
// Delete before the profile write transaction and checked inside it.
func (m *Manager) SetDeleteReferencePreparer(fn library.DeleteReferencePreparer) {
	m.deleteRefs = fn
}

// PublishChange emits a post-commit library change notification.
func (m *Manager) PublishChange(id string) {
	if m.notify != nil && id != "" {
		m.notify(kindName, id)
	}
}

// ResetTx deletes every promptbook entry owned by the manager inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	_, err := tx.Exec(ctx, `DELETE FROM promptbook_entry`)
	return err
}

type entryFingerprint struct {
	Name      string   `json:"name"`
	Placement string   `json:"placement"`
	Text      string   `json:"text"`
	Scope     []string `json:"scope"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
	Tags      []string `json:"tags"`
	Note      string   `json:"note,omitempty"`
}

func fingerprintEntry(in Input) (string, error) {
	return identity.Fingerprint(entryFingerprint{
		Name: in.Name, Placement: in.Placement, Text: in.Text, Scope: in.Scope,
		CreatedBy: in.CreatedBy, Version: in.Version, Tags: in.Tags, Note: in.Note,
	})
}

func prepareInput(in Input, hooks Hooks) (Input, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return Input{}, apperr.Validation("promptbook name is required", "name")
	}
	if err := identity.ValidateDisplay(identity.DisplayName(in.Name)); err != nil {
		return Input{}, err
	}
	in.Text = strings.TrimSpace(in.Text)
	if in.Text == "" {
		return Input{}, apperr.Validation("promptbook text is required", "text")
	}
	in.Placement = strings.TrimSpace(in.Placement)
	if err := hooks.validatePlacement(in.Placement); err != nil {
		return Input{}, err
	}
	scope, err := hooks.normalizeScope(in.Scope)
	if err != nil {
		return Input{}, err
	}
	in.Scope = scope
	in.CreatedBy = strings.TrimSpace(in.CreatedBy)
	version, err := identity.NormalizeVersion(in.Version)
	if err != nil {
		return Input{}, err
	}
	in.Version = version
	in.Tags = library.CleanTags(in.Tags)
	in.Note = strings.TrimSpace(in.Note)
	return in, nil
}

func (m *Manager) prepareFields(in Input) (Input, error) {
	return prepareInput(in, m.hooks)
}

// ValidateSeedID validates one shipped promptbook seed id with the canonical
// entry-id rules (non-empty slug up to 64 ASCII letters, digits, _ or -).
func ValidateSeedID(id string) error {
	return validateEntryID(strings.TrimSpace(id))
}

// PrepareSeedInput validates one shipped promptbook seed entry with the same
// canonical semantics as stored entries: slug id, non-blank name/text,
// instruction|post placement, promptscope surfaces, and dotted version.
func PrepareSeedInput(id string, in Input) (Input, error) {
	trimmedID := strings.TrimSpace(id)
	if err := validateEntryID(trimmedID); err != nil {
		return Input{}, err
	}
	hooks := Hooks{
		NormalizeScope: promptscope.NormalizeScope,
		ValidatePlacement: func(placement string) error {
			if placement != "instruction" && placement != "post" {
				return apperr.Validation("invalid promptbook placement", "placement must be instruction or post")
			}
			return nil
		},
	}
	return prepareInput(in, hooks)
}

// PrepareImport validates and canonicalizes a promptbook input for
// import/export; an existing date code is kept and plain names are stamped
// with today's code.
func (m *Manager) PrepareImport(in Input) (PreparedEntry, error) {
	raw := strings.TrimSpace(in.Name)
	if raw == "" {
		return PreparedEntry{}, apperr.Validation("promptbook name is required", "name")
	}
	canonical, display := identity.EnsureCanonical(m.clock(), raw)
	if err := identity.ValidateDisplay(display); err != nil {
		return PreparedEntry{}, err
	}
	prepared, err := m.prepareFields(in)
	if err != nil {
		return PreparedEntry{}, err
	}
	prepared.Name = canonical
	fp, err := fingerprintEntry(prepared)
	if err != nil {
		return PreparedEntry{}, err
	}
	return PreparedEntry{Input: prepared, Fingerprint: fp}, nil
}

// FingerprintAs is the fingerprint of a prepared entry under another name, used
// to compare an import with a stored entry or an earlier file.
func FingerprintAs(prepared PreparedEntry, name string) (string, error) {
	in := prepared.Input
	in.Name = name
	return fingerprintEntry(in)
}

// Create inserts a new entry; the name is a display name stamped with today's
// code and duplicate names allocate the next free slot.
func (m *Manager) Create(ctx context.Context, in Input) (Entry, error) {
	var out Entry
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.CreateTx(ctx, tx, in)
		return err
	})
	if err != nil {
		return Entry{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// CreateTx inserts a new entry inside tx without notifying.
func (m *Manager) CreateTx(ctx context.Context, tx storage.Tx, in Input) (Entry, error) {
	display := strings.TrimSpace(in.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Entry{}, err
	}
	code := identity.Prefix(m.clock())
	taken := func(candidate string) bool {
		_, err := m.getByNameTx(ctx, tx, candidate)
		return err == nil
	}
	canonical, err := identity.Allocate(code, display, taken)
	if err != nil {
		return Entry{}, err
	}
	prepared, err := m.prepareFields(in)
	if err != nil {
		return Entry{}, err
	}
	prepared.Name = canonical
	fp, err := fingerprintEntry(prepared)
	if err != nil {
		return Entry{}, err
	}
	return m.insertTx(ctx, tx, "", prepared, fp)
}

// CreateNamedTx inserts an already prepared entry inside tx.
func (m *Manager) CreateNamedTx(ctx context.Context, tx storage.Tx, prepared PreparedEntry) (Entry, error) {
	fp, err := fingerprintEntry(prepared.Input)
	if err != nil {
		return Entry{}, err
	}
	return m.insertTx(ctx, tx, "", prepared.Input, fp)
}

const maxEntryIDLen = 64

func validateEntryID(id string) error {
	if id == "" {
		return apperr.Validation("promptbook entry id is required", "id")
	}
	if len(id) > maxEntryIDLen {
		return apperr.Validation("promptbook entry id is too long", id)
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' {
			continue
		}
		return apperr.Validation("invalid promptbook entry id", id)
	}
	return nil
}

// CreateWithIDTx inserts a new entry with an explicit stable id inside tx
// without notifying. The id is trimmed and must be a non-empty slug of up to
// 64 ASCII letters, digits, underscores, or hyphens. An existing row with the
// same id or name conflicts.
func (m *Manager) CreateWithIDTx(ctx context.Context, tx storage.Tx, id string, in Input) (Entry, error) {
	trimmed := strings.TrimSpace(id)
	if err := validateEntryID(trimmed); err != nil {
		return Entry{}, err
	}
	raw := strings.TrimSpace(in.Name)
	if raw == "" {
		return Entry{}, apperr.Validation("promptbook name is required", "name")
	}
	canonical, display := identity.EnsureCanonical(m.clock(), raw)
	if err := identity.ValidateDisplay(display); err != nil {
		return Entry{}, err
	}
	prepared, err := m.prepareFields(in)
	if err != nil {
		return Entry{}, err
	}
	prepared.Name = canonical
	fp, err := fingerprintEntry(prepared)
	if err != nil {
		return Entry{}, err
	}
	if existing, err := m.GetTx(ctx, tx, trimmed); err == nil {
		return Entry{}, apperr.Conflict("promptbook entry id already exists", existing)
	} else if !apperr.Is(err, apperr.CodeNotFound) {
		return Entry{}, err
	}
	return m.insertTx(ctx, tx, trimmed, prepared, fp)
}

func (m *Manager) insertTx(ctx context.Context, tx storage.Tx, explicitID string, in Input, fp string) (Entry, error) {
	if existing, err := m.getByNameTx(ctx, tx, in.Name); err == nil {
		return Entry{}, apperr.Conflict(fmt.Sprintf("promptbook entry %q already exists", in.Name), existing)
	} else if !apperr.Is(err, apperr.CodeNotFound) {
		return Entry{}, err
	}
	now := m.clock().UnixMilli()
	entryID := explicitID
	if entryID == "" {
		entryID = library.NewID()
	}
	entry := Entry{
		ID: entryID, Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		Placement: in.Placement, Text: in.Text,
		Scope: in.Scope, CreatedBy: in.CreatedBy, Version: in.Version, Tags: in.Tags, Note: in.Note,
		Fingerprint: fp, CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	if entry.Scope == nil {
		entry.Scope = []string{}
	}
	if entry.Tags == nil {
		entry.Tags = []string{}
	}
	scopeJSON, tagsJSON, err := marshalEntryParts(entry)
	if err != nil {
		return Entry{}, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO promptbook_entry
		(id, name, display_name, placement, text, scope_json, created_by, version, tags_json, note, fingerprint, created_at, updated_at, revision)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.Name, entry.DisplayName, entry.Placement, entry.Text, scopeJSON, entry.CreatedBy, entry.Version,
		tagsJSON, entry.Note, entry.Fingerprint, entry.CreatedAt, entry.UpdatedAt, entry.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getByNameTx(ctx, tx, entry.Name); gerr == nil {
				return Entry{}, apperr.Conflict(fmt.Sprintf("promptbook entry %q already exists", entry.Name), current)
			}
			if explicitID != "" {
				if current, gerr := m.GetTx(ctx, tx, entry.ID); gerr == nil {
					return Entry{}, apperr.Conflict("promptbook entry id already exists", current)
				}
			}
			return Entry{}, apperr.Conflict(fmt.Sprintf("promptbook entry %q already exists", entry.Name), nil)
		}
		return Entry{}, err
	}
	return entry, nil
}

// Get returns one entry by id.
func (m *Manager) Get(ctx context.Context, id string) (Entry, error) {
	var out Entry
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.GetTx(ctx, tx, id)
		return err
	})
	return out, err
}

// GetTx returns one entry by id inside tx.
func (m *Manager) GetTx(ctx context.Context, tx storage.Tx, id string) (Entry, error) {
	row := tx.QueryRow(ctx, entryColumns+` FROM promptbook_entry WHERE id = ?`, strings.TrimSpace(id))
	entry, err := scanEntry(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Entry{}, apperr.NotFound("promptbook entry not found")
	}
	return entry, err
}

// GetByName returns one entry by name.
func (m *Manager) GetByName(ctx context.Context, name string) (Entry, error) {
	var out Entry
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.getByNameTx(ctx, tx, name)
		return err
	})
	return out, err
}

// GetByNameTx returns one entry by name inside tx.
func (m *Manager) GetByNameTx(ctx context.Context, tx storage.Tx, name string) (Entry, error) {
	return m.getByNameTx(ctx, tx, name)
}

func (m *Manager) getByNameTx(ctx context.Context, tx storage.Tx, name string) (Entry, error) {
	row := tx.QueryRow(ctx, entryColumns+` FROM promptbook_entry WHERE name = ?`, strings.TrimSpace(name))
	entry, err := scanEntry(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Entry{}, apperr.NotFound("promptbook entry not found")
	}
	return entry, err
}

// List returns all entries sorted by canonical name.
func (m *Manager) List(ctx context.Context) ([]Entry, error) {
	var out []Entry
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ListTx(ctx, tx)
		return err
	})
	return out, err
}

// ListTx returns all entries sorted by name inside tx.
func (m *Manager) ListTx(ctx context.Context, tx storage.Tx) ([]Entry, error) {
	rows, err := tx.Query(ctx, entryColumns+` FROM promptbook_entry ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Entry{}
	for rows.Next() {
		entry, err := scanEntry(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// Update replaces an entry by id with CAS on expectedRevision.
func (m *Manager) Update(ctx context.Context, id string, expectedRevision int64, in Input) (Entry, error) {
	var out Entry
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.UpdateTx(ctx, tx, id, expectedRevision, in)
		return err
	})
	if err != nil {
		return Entry{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// UpdateTx replaces an entry inside tx.
func (m *Manager) UpdateTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, in Input) (Entry, error) {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return Entry{}, err
	}
	if current.Revision != expectedRevision {
		return Entry{}, apperr.Conflict("promptbook revision conflict", current)
	}
	display, err := identity.UpdateDisplay(current.Name, in.Name)
	if err != nil {
		return Entry{}, err
	}
	code := identity.KeepCode(identity.CodeOf(current.Name), m.clock())
	canonical := identity.Canonical(code, display)
	prepared, err := m.prepareFields(in)
	if err != nil {
		return Entry{}, err
	}
	prepared.Name = canonical
	return m.updateRowTx(ctx, tx, current, prepared, expectedRevision)
}

// ReplaceTx overwrites an entry during import.
func (m *Manager) ReplaceTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, prepared PreparedEntry) (Entry, error) {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return Entry{}, err
	}
	if current.Revision != expectedRevision {
		return Entry{}, apperr.Conflict("promptbook revision conflict", current)
	}
	in := prepared.Input
	display := strings.TrimSpace(identity.DisplayName(in.Name))
	if err := identity.ValidateDisplay(display); err != nil {
		return Entry{}, err
	}
	code := identity.KeepCode(identity.CodeOf(current.Name), m.clock())
	in.Name = identity.Canonical(code, display)
	return m.updateRowTx(ctx, tx, current, in, expectedRevision)
}

func (m *Manager) updateRowTx(ctx context.Context, tx storage.Tx, current Entry, in Input, expectedRevision int64) (Entry, error) {
	if in.Name != current.Name {
		if other, err := m.getByNameTx(ctx, tx, in.Name); err == nil && other.ID != current.ID {
			return Entry{}, apperr.Conflict(fmt.Sprintf("promptbook entry %q already exists", in.Name), other)
		} else if err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return Entry{}, err
		}
	}
	fp, err := fingerprintEntry(in)
	if err != nil {
		return Entry{}, err
	}
	now := m.clock().UnixMilli()
	updated := Entry{
		ID: current.ID, Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		Placement: in.Placement, Text: in.Text,
		Scope: in.Scope, CreatedBy: in.CreatedBy, Version: in.Version, Tags: in.Tags, Note: in.Note,
		Fingerprint: fp, CreatedAt: current.CreatedAt, UpdatedAt: now, Revision: current.Revision + 1,
	}
	if updated.Scope == nil {
		updated.Scope = []string{}
	}
	if updated.Tags == nil {
		updated.Tags = []string{}
	}
	scopeJSON, tagsJSON, err := marshalEntryParts(updated)
	if err != nil {
		return Entry{}, err
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE promptbook_entry SET name = ?, display_name = ?, placement = ?, text = ?, scope_json = ?,
		created_by = ?, version = ?, tags_json = ?, note = ?, fingerprint = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		updated.Name, updated.DisplayName, updated.Placement, updated.Text, scopeJSON, updated.CreatedBy, updated.Version,
		tagsJSON, updated.Note, updated.Fingerprint, updated.UpdatedAt, updated.Revision, updated.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return Entry{}, apperr.Conflict(fmt.Sprintf("promptbook entry %q already exists", updated.Name), nil)
		}
		return Entry{}, err
	}
	if !matched {
		fresh, gerr := m.GetTx(ctx, tx, current.ID)
		if gerr != nil {
			return Entry{}, gerr
		}
		return Entry{}, apperr.Conflict("promptbook revision conflict", fresh)
	}
	return updated, nil
}

// Delete removes an entry by id with CAS on expectedRevision after the
// inbound reference guard passes.
func (m *Manager) Delete(ctx context.Context, id string, expectedRevision int64) error {
	check, release, err := library.PrepareDeleteReferenceCheck(ctx, m.deleteRefs, id)
	if err != nil {
		return err
	}
	if release != nil {
		defer release()
	}
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		return m.deleteTx(ctx, tx, id, expectedRevision, check)
	})
	if err != nil {
		return err
	}
	m.PublishChange(strings.TrimSpace(id))
	return nil
}

// DeleteTx removes an entry inside tx without notifying or running the inbound
// reference guard.
func (m *Manager) DeleteTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64) error {
	return m.deleteTx(ctx, tx, id, expectedRevision, nil)
}

func (m *Manager) deleteTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, check library.ReferenceCheck) error {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return err
	}
	if current.Revision != expectedRevision {
		return apperr.Conflict("promptbook revision conflict", current)
	}
	if check != nil {
		if err := check(ctx, tx); err != nil {
			return err
		}
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM promptbook_entry WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := m.GetTx(ctx, tx, current.ID)
		if gerr != nil {
			return gerr
		}
		return apperr.Conflict("promptbook revision conflict", fresh)
	}
	return nil
}

// Resolve returns entries for the requested ids in requested order, skipping
// missing ids (dangling references are tolerated).
func (m *Manager) Resolve(ctx context.Context, ids []string) ([]Entry, error) {
	out := make([]Entry, 0, len(ids))
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		for _, id := range ids {
			entry, err := m.GetTx(ctx, tx, id)
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			if err != nil {
				return err
			}
			out = append(out, entry)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

const entryColumns = `SELECT id, name, display_name, placement, text, scope_json, created_by, version, tags_json, note, fingerprint, created_at, updated_at, revision`

func scanEntry(row storage.Row) (Entry, error) {
	var (
		entry     Entry
		scopeJSON string
		tagsJSON  string
	)
	if err := row.Scan(&entry.ID, &entry.Name, &entry.DisplayName, &entry.Placement, &entry.Text, &scopeJSON,
		&entry.CreatedBy, &entry.Version, &tagsJSON, &entry.Note, &entry.Fingerprint,
		&entry.CreatedAt, &entry.UpdatedAt, &entry.Revision); err != nil {
		return Entry{}, err
	}
	if strings.TrimSpace(scopeJSON) != "" {
		if err := json.Unmarshal([]byte(scopeJSON), &entry.Scope); err != nil {
			return Entry{}, apperr.Internal(fmt.Errorf("promptbook scope: %w", err))
		}
	}
	if entry.Scope == nil {
		entry.Scope = []string{}
	}
	if strings.TrimSpace(tagsJSON) != "" {
		if err := json.Unmarshal([]byte(tagsJSON), &entry.Tags); err != nil {
			return Entry{}, apperr.Internal(fmt.Errorf("promptbook tags: %w", err))
		}
	}
	if entry.Tags == nil {
		entry.Tags = []string{}
	}
	return entry, nil
}

func marshalEntryParts(entry Entry) (string, string, error) {
	scopeJSON, err := json.Marshal(entry.Scope)
	if err != nil {
		return "", "", apperr.Validation("invalid promptbook scope", err.Error())
	}
	tagsJSON, err := json.Marshal(entry.Tags)
	if err != nil {
		return "", "", apperr.Internal(err)
	}
	return string(scopeJSON), string(tagsJSON), nil
}
