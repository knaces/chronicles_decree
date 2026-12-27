package character

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

const kindName = "character"

// Manager owns character sheets in the profile character_sheet table.
type Manager struct {
	db         *storage.DB
	clock      func() time.Time
	hooks      Hooks
	notify     func(kind, id string)
	assets     func(ctx context.Context, tx storage.Tx, kind, id string) error
	deleteRefs library.DeleteReferencePreparer
}

// New creates a character manager over db.
func New(db *storage.DB, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{db: db, clock: clock, hooks: hooks}
}

// SetNotifier installs a post-commit change callback (kind, id).
func (m *Manager) SetNotifier(fn func(kind, id string)) { m.notify = fn }

// SetAssetCleaner installs an optional asset cleanup hook invoked inside the
// delete transaction with the transaction and owning entity ids.
func (m *Manager) SetAssetCleaner(fn func(ctx context.Context, tx storage.Tx, kind, id string) error) {
	m.assets = fn
}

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

// ResetTx deletes every character sheet owned by the manager inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	_, err := tx.Exec(ctx, `DELETE FROM character_sheet`)
	return err
}

func (m *Manager) now() time.Time { return m.clock() }

type sheetFingerprint struct {
	Name      string    `json:"name"`
	CreatedBy string    `json:"created_by"`
	Version   string    `json:"version"`
	Tags      []string  `json:"tags"`
	Persona   bool      `json:"persona"`
	Data      SheetData `json:"data"`
}

func fingerprintSheet(in SheetInput) (string, error) {
	return identity.Fingerprint(sheetFingerprint{
		Name: in.Name, CreatedBy: in.CreatedBy, Version: in.Version,
		Tags: in.Tags, Persona: in.Persona, Data: in.Data,
	})
}

// prepareFields normalizes metadata and validates data/hooks. Name is untouched.
func (m *Manager) prepareFields(in SheetInput) (SheetInput, error) {
	if strings.TrimSpace(in.CreatedDate) != "" {
		if _, err := identity.ParseDate(in.CreatedDate); err != nil {
			return SheetInput{}, err
		}
	}
	in.CreatedBy = strings.TrimSpace(in.CreatedBy)
	version, err := identity.NormalizeVersion(in.Version)
	if err != nil {
		return SheetInput{}, err
	}
	in.Version = version
	in.Tags = library.CleanTags(in.Tags)
	if err := m.validateData(&in.Data); err != nil {
		return SheetInput{}, err
	}
	return in, nil
}

func (m *Manager) validateData(data *SheetData) error {
	description, err := NormalizeEntry("description", data.Description)
	if err != nil {
		return err
	}
	data.Description = description
	notes, err := NormalizeEntry("notes", data.Notes)
	if err != nil {
		return err
	}
	data.Notes = notes
	seen := map[string]bool{}
	for i := range data.Entries {
		entry := &data.Entries[i]
		entry.Key = strings.TrimSpace(entry.Key)
		if entry.Key == "" {
			return apperr.Validation("lore entry key is required", fmt.Sprintf("data.entries[%d].key", i))
		}
		if seen[entry.Key] {
			return apperr.Validation("duplicate lore entry key", entry.Key)
		}
		seen[entry.Key] = true
		spec, err := m.hooks.normalizeLoreSpec(entry.Key, entry.Spec)
		if err != nil {
			return err
		}
		entry.Spec = spec
	}
	names := map[string]bool{}
	if err := m.hooks.Instructions(data.Instructions, "instructions", names); err != nil {
		return err
	}
	if err := m.hooks.Instructions(data.PostInstructions, "post_instructions", names); err != nil {
		return err
	}
	if err := m.hooks.Regex(data.Regex); err != nil {
		return err
	}
	return m.hooks.Extensions(data.Extensions)
}

// PrepareImport validates and canonicalizes a sheet input for import/export.
func (m *Manager) PrepareImport(in SheetInput) (PreparedSheet, error) {
	raw := strings.TrimSpace(in.Name)
	if raw == "" {
		return PreparedSheet{}, apperr.Validation("character name is required", "name")
	}
	canonical, display, err := identity.EnsureCanonicalOn(m.now(), raw, in.CreatedDate)
	if err != nil {
		return PreparedSheet{}, err
	}
	if err := identity.ValidateIncoming(raw, display); err != nil {
		return PreparedSheet{}, err
	}
	prepared, err := m.prepareFields(in)
	if err != nil {
		return PreparedSheet{}, err
	}
	prepared.Name = canonical
	fp, err := fingerprintSheet(prepared)
	if err != nil {
		return PreparedSheet{}, err
	}
	return PreparedSheet{Input: prepared, Display: display, Fingerprint: fp}, nil
}

// PrepareBundled validates a sheet stored inside another card. It keeps the
// display name, and a creation date only when one was given, so the content
// does not depend on the day it was saved.
func (m *Manager) PrepareBundled(in SheetInput) (SheetInput, error) {
	plain := !identity.HasPrefix(strings.TrimSpace(in.Name)) && strings.TrimSpace(in.CreatedDate) == ""
	prepared, err := m.PrepareImport(in)
	if err != nil {
		return SheetInput{}, err
	}
	out := prepared.Input
	if !plain {
		out.CreatedDate = identity.CreatedDate(out.Name)
	}
	if !identity.HasPrefix(prepared.Display) {
		out.Name = prepared.Display
	}
	return out, nil
}

// FingerprintAs is the fingerprint of prepared content under another canonical
// name, used to compare a re-import with a stored sheet.
func (m *Manager) FingerprintAs(prepared PreparedSheet, name string) (string, error) {
	in := prepared.Input
	in.Name = name
	return fingerprintSheet(in)
}

func (m *Manager) createInput(in SheetInput, canonical string) (SheetInput, string, error) {
	prepared, err := m.prepareFields(in)
	if err != nil {
		return SheetInput{}, "", err
	}
	prepared.Name = canonical
	fp, err := fingerprintSheet(prepared)
	if err != nil {
		return SheetInput{}, "", err
	}
	return prepared, fp, nil
}

// Create inserts a new sheet; the name is a display name stamped with today's code.
func (m *Manager) Create(ctx context.Context, in SheetInput) (Sheet, error) {
	var out Sheet
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.CreateTx(ctx, tx, in)
		return err
	})
	if err != nil {
		return Sheet{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// CreateTx inserts a new sheet inside tx without notifying.
func (m *Manager) CreateTx(ctx context.Context, tx storage.Tx, in SheetInput) (Sheet, error) {
	display := strings.TrimSpace(in.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Sheet{}, err
	}
	code := identity.Prefix(m.now())
	if strings.TrimSpace(in.CreatedDate) != "" {
		var err error
		code, err = identity.CodeForDate(in.CreatedDate)
		if err != nil {
			return Sheet{}, err
		}
	}
	taken := func(candidate string) bool {
		_, err := m.getByNameTx(ctx, tx, candidate)
		return err == nil
	}
	canonical, err := identity.Allocate(code, display, taken)
	if err != nil {
		return Sheet{}, err
	}
	prepared, fp, err := m.createInput(in, canonical)
	if err != nil {
		return Sheet{}, err
	}
	return m.insertTx(ctx, tx, prepared, fp)
}

// CreateNamedTx inserts a sheet under an already valid normalized input.
func (m *Manager) CreateNamedTx(ctx context.Context, tx storage.Tx, prepared PreparedSheet) (Sheet, error) {
	fp, err := fingerprintSheet(prepared.Input)
	if err != nil {
		return Sheet{}, err
	}
	return m.insertTx(ctx, tx, prepared.Input, fp)
}

func (m *Manager) insertTx(ctx context.Context, tx storage.Tx, in SheetInput, fp string) (Sheet, error) {
	now := m.now().UnixMilli()
	sheet := Sheet{
		ID: library.NewID(), Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		CreatedDate: identity.CreatedDate(in.Name),
		CreatedBy:   in.CreatedBy, Version: in.Version, Tags: in.Tags, Persona: in.Persona,
		Data: in.Data, Fingerprint: fp, CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	tagsJSON, dataJSON, err := marshalSheetParts(sheet)
	if err != nil {
		return Sheet{}, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO character_sheet
		(id, name, display_name, created_by, version, tags_json, persona, data_json, fingerprint, created_at, updated_at, revision)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		sheet.ID, sheet.Name, sheet.DisplayName, sheet.CreatedBy, sheet.Version, tagsJSON, boolInt(sheet.Persona),
		dataJSON, sheet.Fingerprint, sheet.CreatedAt, sheet.UpdatedAt, sheet.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getByNameTx(ctx, tx, sheet.Name); gerr == nil {
				return Sheet{}, apperr.Conflict(fmt.Sprintf("character %q already exists", sheet.Name), current)
			}
			return Sheet{}, apperr.Conflict(fmt.Sprintf("character %q already exists", sheet.Name), nil)
		}
		return Sheet{}, err
	}
	return sheet, nil
}

// Get returns one sheet by id.
func (m *Manager) Get(ctx context.Context, id string) (Sheet, error) {
	var out Sheet
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.GetTx(ctx, tx, id)
		return err
	})
	return out, err
}

// GetTx returns one sheet by id inside tx.
func (m *Manager) GetTx(ctx context.Context, tx storage.Tx, id string) (Sheet, error) {
	row := tx.QueryRow(ctx, sheetColumns+` FROM character_sheet WHERE id = ?`, strings.TrimSpace(id))
	sheet, err := scanSheet(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Sheet{}, apperr.NotFound("character not found")
	}
	return sheet, err
}

// GetByName returns one sheet by canonical name.
func (m *Manager) GetByName(ctx context.Context, name string) (Sheet, error) {
	var out Sheet
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.getByNameTx(ctx, tx, name)
		return err
	})
	return out, err
}

// GetByNameTx returns one sheet by canonical name inside tx.
func (m *Manager) GetByNameTx(ctx context.Context, tx storage.Tx, name string) (Sheet, error) {
	return m.getByNameTx(ctx, tx, name)
}

func (m *Manager) getByNameTx(ctx context.Context, tx storage.Tx, name string) (Sheet, error) {
	row := tx.QueryRow(ctx, sheetColumns+` FROM character_sheet WHERE name = ?`, strings.TrimSpace(name))
	sheet, err := scanSheet(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Sheet{}, apperr.NotFound("character not found")
	}
	return sheet, err
}

// List returns all sheets sorted by canonical name.
func (m *Manager) List(ctx context.Context) ([]Sheet, error) {
	var out []Sheet
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ListTx(ctx, tx)
		return err
	})
	return out, err
}

// ListTx returns all sheets sorted by canonical name inside tx.
func (m *Manager) ListTx(ctx context.Context, tx storage.Tx) ([]Sheet, error) {
	rows, err := tx.Query(ctx, sheetColumns+` FROM character_sheet ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Sheet{}
	for rows.Next() {
		sheet, err := scanSheet(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sheet)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// Update replaces a sheet by id with CAS on expectedRevision.
func (m *Manager) Update(ctx context.Context, id string, expectedRevision int64, in SheetInput) (Sheet, error) {
	var out Sheet
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.UpdateTx(ctx, tx, id, expectedRevision, in)
		return err
	})
	if err != nil {
		return Sheet{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// UpdateTx replaces a sheet inside tx; the stored identity code is kept.
func (m *Manager) UpdateTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, in SheetInput) (Sheet, error) {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return Sheet{}, err
	}
	if current.Revision != expectedRevision {
		return Sheet{}, apperr.Conflict("character revision conflict", current)
	}
	display, err := identity.UpdateDisplay(current.Name, in.Name)
	if err != nil {
		return Sheet{}, err
	}
	code, err := identity.UpdateCode(current.Name, in.CreatedDate, m.now())
	if err != nil {
		return Sheet{}, err
	}
	canonical := identity.Canonical(code, display)
	prepared, err := m.prepareFields(in)
	if err != nil {
		return Sheet{}, err
	}
	prepared.Name = canonical
	if canonical != current.Name {
		if other, gerr := m.getByNameTx(ctx, tx, canonical); gerr == nil && other.ID != current.ID {
			return Sheet{}, apperr.Conflict(fmt.Sprintf("character %q already exists", canonical), other)
		} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
			return Sheet{}, gerr
		}
	}
	fp, err := fingerprintSheet(prepared)
	if err != nil {
		return Sheet{}, err
	}
	return m.updateRowTx(ctx, tx, current, prepared, fp, expectedRevision)
}

// ReplaceTx overwrites a sheet during import (same stored name code kept, incoming version exact).
func (m *Manager) ReplaceTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, prepared PreparedSheet) (Sheet, error) {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return Sheet{}, err
	}
	if current.Revision != expectedRevision {
		return Sheet{}, apperr.Conflict("character revision conflict", current)
	}
	in := prepared.Input
	display := identity.DisplayName(in.Name)
	code := identity.KeepCode(identity.CodeOf(current.Name), m.now())
	in.Name = identity.Canonical(code, display)
	fp, err := fingerprintSheet(in)
	if err != nil {
		return Sheet{}, err
	}
	return m.updateRowTx(ctx, tx, current, in, fp, expectedRevision)
}

func (m *Manager) updateRowTx(ctx context.Context, tx storage.Tx, current Sheet, in SheetInput, fp string, expectedRevision int64) (Sheet, error) {
	now := m.now().UnixMilli()
	updated := Sheet{
		ID: current.ID, Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		CreatedDate: identity.CreatedDate(in.Name),
		CreatedBy:   in.CreatedBy, Version: in.Version, Tags: in.Tags, Persona: in.Persona,
		Data: in.Data, Fingerprint: fp, CreatedAt: current.CreatedAt, UpdatedAt: now, Revision: current.Revision + 1,
	}
	tagsJSON, dataJSON, err := marshalSheetParts(updated)
	if err != nil {
		return Sheet{}, err
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE character_sheet SET name = ?, display_name = ?, created_by = ?, version = ?,
		tags_json = ?, persona = ?, data_json = ?, fingerprint = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		updated.Name, updated.DisplayName, updated.CreatedBy, updated.Version, tagsJSON, boolInt(updated.Persona),
		dataJSON, updated.Fingerprint, updated.UpdatedAt, updated.Revision, updated.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return Sheet{}, apperr.Conflict(fmt.Sprintf("character %q already exists", updated.Name), nil)
		}
		return Sheet{}, err
	}
	if !matched {
		fresh, gerr := m.GetTx(ctx, tx, current.ID)
		if gerr != nil {
			return Sheet{}, gerr
		}
		return Sheet{}, apperr.Conflict("character revision conflict", fresh)
	}
	return updated, nil
}

// Delete removes a sheet by id with CAS on expectedRevision after the inbound
// reference guard passes.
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

// DeleteTx removes a sheet inside tx without notifying or running the inbound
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
		return apperr.Conflict("character revision conflict", current)
	}
	if check != nil {
		if err := check(ctx, tx); err != nil {
			return err
		}
	}
	if m.assets != nil {
		if err := m.assets(ctx, tx, kindName, current.ID); err != nil {
			return err
		}
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM character_sheet WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := m.GetTx(ctx, tx, current.ID)
		if gerr != nil {
			return gerr
		}
		return apperr.Conflict("character revision conflict", fresh)
	}
	return nil
}

// SheetLoreEntries returns the extra sheet entries (home G5) ordered by
// position then key with sequential stable numeric ids.
func (m *Manager) SheetLoreEntries(ctx context.Context, id string) ([]LoreEntryView, error) {
	sheet, err := m.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return buildSheetLoreViews(sheet, 1), nil
}

// LoreEntries returns all sheet entries across all sheets (home G5).
func (m *Manager) LoreEntries(ctx context.Context) ([]LoreEntryView, error) {
	sheets, err := m.List(ctx)
	if err != nil {
		return nil, err
	}
	out := []LoreEntryView{}
	nextID := int64(1)
	for _, sheet := range sheets {
		views := buildSheetLoreViews(sheet, nextID)
		out = append(out, views...)
		nextID += int64(len(views))
	}
	return out, nil
}

func buildSheetLoreViews(sheet Sheet, startID int64) []LoreEntryView {
	entries := append([]LoreEntry(nil), sheet.Data.Entries...)
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Position != entries[j].Position {
			return entries[i].Position < entries[j].Position
		}
		return entries[i].Key < entries[j].Key
	})
	out := make([]LoreEntryView, 0, len(entries))
	for i, entry := range entries {
		out = append(out, LoreEntryView{
			ID: startID + int64(i), Home: Home, BookID: sheet.ID, BookName: sheet.Name,
			Key: entry.Key, Position: entry.Position, Spec: entry.Spec,
		})
	}
	return out
}

const sheetColumns = `SELECT id, name, display_name, created_by, version, tags_json, persona, data_json, fingerprint, created_at, updated_at, revision`

func scanSheet(row storage.Row) (Sheet, error) {
	var (
		sheet    Sheet
		tagsJSON string
		dataJSON string
		persona  int64
	)
	if err := row.Scan(&sheet.ID, &sheet.Name, &sheet.DisplayName, &sheet.CreatedBy, &sheet.Version,
		&tagsJSON, &persona, &dataJSON, &sheet.Fingerprint, &sheet.CreatedAt, &sheet.UpdatedAt, &sheet.Revision); err != nil {
		return Sheet{}, err
	}
	sheet.Persona = persona != 0
	if err := json.Unmarshal([]byte(tagsJSON), &sheet.Tags); err != nil {
		return Sheet{}, apperr.Internal(fmt.Errorf("character tags: %w", err))
	}
	if sheet.Tags == nil {
		sheet.Tags = []string{}
	}
	if err := json.Unmarshal([]byte(dataJSON), &sheet.Data); err != nil {
		return Sheet{}, apperr.Internal(fmt.Errorf("character data: %w", err))
	}
	sheet.CreatedDate = identity.CreatedDate(sheet.Name)
	return sheet, nil
}

func marshalSheetParts(sheet Sheet) (string, string, error) {
	tagsJSON, err := json.Marshal(sheet.Tags)
	if err != nil {
		return "", "", apperr.Internal(err)
	}
	dataJSON, err := json.Marshal(sheet.Data)
	if err != nil {
		return "", "", apperr.Validation("invalid character data", err.Error())
	}
	return string(tagsJSON), string(dataJSON), nil
}

func boolInt(v bool) int64 {
	if v {
		return 1
	}
	return 0
}
