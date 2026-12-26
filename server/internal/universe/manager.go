package universe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

const kindName = "universe"

// Manager owns universe cards in the profile universe table.
type Manager struct {
	db         *storage.DB
	clock      func() time.Time
	hooks      Hooks
	sheets     *character.Manager // validates bundled characters, stores nothing
	notify     func(kind, id string)
	assets     func(ctx context.Context, tx storage.Tx, kind, id string) error
	deleteRefs library.DeleteReferencePreparer
}

// New creates a universe manager over db.
func New(db *storage.DB, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{db: db, clock: clock, hooks: hooks,
		sheets: character.New(nil, clock, character.Hooks{NormalizeLoreSpec: hooks.NormalizeLoreSpec})}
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

// ResetTx deletes every universe card owned by the manager inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	_, err := tx.Exec(ctx, `DELETE FROM universe`)
	return err
}

func (m *Manager) now() time.Time { return m.clock() }

type cardFingerprint struct {
	Name      string   `json:"name"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
	Tags      []string `json:"tags"`
	Data      CardData `json:"data"`
}

func fingerprintCard(in CardInput) (string, error) {
	return identity.Fingerprint(cardFingerprint{
		Name: in.Name, CreatedBy: in.CreatedBy, Version: in.Version, Tags: in.Tags, Data: in.Data,
	})
}

func (m *Manager) prepareFields(in CardInput) (CardInput, error) {
	if strings.TrimSpace(in.CreatedDate) != "" {
		if _, err := identity.ParseDate(in.CreatedDate); err != nil {
			return CardInput{}, err
		}
	}
	in.CreatedBy = strings.TrimSpace(in.CreatedBy)
	version, err := identity.NormalizeVersion(in.Version)
	if err != nil {
		return CardInput{}, err
	}
	in.Version = version
	in.Tags = library.CleanTags(in.Tags)
	if err := m.validateData(&in.Data); err != nil {
		return CardInput{}, err
	}
	return in, nil
}

func (m *Manager) validateData(data *CardData) error {
	seen := map[string]bool{}
	validateInstructionSets := func(sets []InstructionSet, field string) error {
		for i := range sets {
			set := &sets[i]
			set.Name = strings.TrimSpace(set.Name)
			if set.Name == "" {
				return apperr.Validation("instruction set name is required", fmt.Sprintf("data.%s[%d].name", field, i))
			}
			if seen[set.Name] {
				return apperr.Validation("duplicate card section name", set.Name)
			}
			seen[set.Name] = true
			if strings.TrimSpace(set.Instructions) == "" {
				return apperr.Validation("instruction text is required", fmt.Sprintf("data.%s[%d].instructions", field, i))
			}
			scope, err := m.hooks.normalizeScope(set.Scope)
			if err != nil {
				return err
			}
			set.Scope = scope
		}
		return nil
	}
	if err := validateInstructionSets(data.Instructions, "instructions"); err != nil {
		return err
	}
	if err := validateInstructionSets(data.PostInstructions, "post_instructions"); err != nil {
		return err
	}
	for i := range data.Scenarios {
		sc := &data.Scenarios[i]
		sc.Name = strings.TrimSpace(sc.Name)
		if sc.Name == "" {
			return apperr.Validation("scenario name is required", fmt.Sprintf("data.scenarios[%d].name", i))
		}
		if seen[sc.Name] {
			return apperr.Validation("duplicate card section name", sc.Name)
		}
		seen[sc.Name] = true
	}
	if err := m.validateLoreEntries(data.Lorebook, "data.lorebook"); err != nil {
		return err
	}
	if err := m.hooks.validateRegex(data.Regex); err != nil {
		return err
	}
	if err := m.validateCharacters(data.Characters); err != nil {
		return err
	}
	if len(data.Extensions) > 0 {
		if m.hooks.ValidateExtensions != nil {
			// The wired extensions validator owns envelope validity, ext_uid
			// presence/uniqueness, and caps; only normalize stored UIDs here.
			if err := m.hooks.validateExtensions(data.ExtensionRaws()); err != nil {
				return err
			}
			normalizeExtensionUIDs(data.Extensions)
		} else if err := validateExtensionEnvelopes(data.Extensions); err != nil {
			// Nil-hook structural fallback for bare managers/tests: ext_uid
			// must be non-empty and unique.
			return err
		}
	}
	return nil
}

// characterKeyRe keeps keys usable as one folder name on every system.
var characterKeyRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// validateCharacters checks bundled characters with the rules of the library
// character manager.
func (m *Manager) validateCharacters(rows []Character) error {
	keys, names := map[string]bool{}, map[string]bool{}
	for i := range rows {
		row := &rows[i]
		field := fmt.Sprintf("data.characters[%d]", i)
		if !characterKeyRe.MatchString(row.Key) {
			return apperr.Validation("invalid bundled character key",
				field+".key: use 1 to 64 lower-case letters, digits, - or _")
		}
		if keys[row.Key] {
			return apperr.Validation("duplicate bundled character key", row.Key)
		}
		keys[row.Key] = true
		sheet, err := m.sheets.PrepareBundled(row.SheetInput)
		if err != nil {
			return apperr.Validation("invalid bundled character", field+": "+library.ErrorText(err))
		}
		if names[sheet.Name] {
			return apperr.Validation("duplicate bundled character name", sheet.Name)
		}
		names[sheet.Name] = true
		row.SheetInput = sheet
	}
	return nil
}

func normalizeExtensionUIDs(extensions []ExtensionDefinition) {
	for i := range extensions {
		ext := &extensions[i]
		if ext.UID == "" && len(bytes.TrimSpace(ext.Raw)) > 0 {
			var parsed ExtensionDefinition
			if err := json.Unmarshal(ext.Raw, &parsed); err == nil {
				ext.UID = strings.TrimSpace(parsed.UID)
			}
		}
		ext.UID = strings.TrimSpace(ext.UID)
	}
}

func validateExtensionEnvelopes(extensions []ExtensionDefinition) error {
	extUIDs := map[string]bool{}
	normalizeExtensionUIDs(extensions)
	for i := range extensions {
		ext := &extensions[i]
		if ext.UID == "" {
			return apperr.Validation("extension definition ext_uid is required", fmt.Sprintf("data.extensions[%d].ext_uid", i))
		}
		if extUIDs[ext.UID] {
			return apperr.Validation("duplicate extension definition ext_uid", ext.UID)
		}
		extUIDs[ext.UID] = true
	}
	return nil
}

func (m *Manager) validateLoreEntries(entries []LoreEntry, field string) error {
	seen := map[string]bool{}
	for i := range entries {
		entry := &entries[i]
		entry.Key = strings.TrimSpace(entry.Key)
		if entry.Key == "" {
			return apperr.Validation("lore entry key is required", fmt.Sprintf("%s[%d].key", field, i))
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
	return nil
}

// PrepareImport validates and canonicalizes a card input for import/export.
func (m *Manager) PrepareImport(in CardInput) (PreparedCard, error) {
	raw := strings.TrimSpace(in.Name)
	if raw == "" {
		return PreparedCard{}, apperr.Validation("universe name is required", "name")
	}
	canonical, display, err := identity.EnsureCanonicalOn(m.now(), raw, in.CreatedDate)
	if err != nil {
		return PreparedCard{}, err
	}
	if err := identity.ValidateIncoming(raw, display); err != nil {
		return PreparedCard{}, err
	}
	return m.prepareNamed(in, canonical, display)
}

// PrepareForeignImport is PrepareImport for a foreign-format card: the whole
// name is the display name and is stamped with today's code.
func (m *Manager) PrepareForeignImport(in CardInput) (PreparedCard, error) {
	canonical, display := identity.Stamp(m.now(), in.Name)
	if display == "" {
		return PreparedCard{}, apperr.Validation("universe name is required", "name")
	}
	return m.prepareNamed(in, canonical, display)
}

func (m *Manager) prepareNamed(in CardInput, canonical, display string) (PreparedCard, error) {
	prepared, err := m.prepareFields(in)
	if err != nil {
		return PreparedCard{}, err
	}
	prepared.Name = canonical
	fp, err := fingerprintCard(prepared)
	if err != nil {
		return PreparedCard{}, err
	}
	return PreparedCard{Input: prepared, Display: display, Fingerprint: fp}, nil
}

// FingerprintAs is the fingerprint of prepared content under another canonical
// name, used to compare a re-import with a stored card.
func (m *Manager) FingerprintAs(prepared PreparedCard, name string) (string, error) {
	in := prepared.Input
	in.Name = name
	return fingerprintCard(in)
}

// Create inserts a new card; the name is a display name stamped with today's code.
func (m *Manager) Create(ctx context.Context, in CardInput) (Card, error) {
	var out Card
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.CreateTx(ctx, tx, in)
		return err
	})
	if err != nil {
		return Card{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// CreateTx inserts a new card inside tx without notifying.
func (m *Manager) CreateTx(ctx context.Context, tx storage.Tx, in CardInput) (Card, error) {
	display := strings.TrimSpace(in.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Card{}, err
	}
	code := identity.Prefix(m.now())
	if strings.TrimSpace(in.CreatedDate) != "" {
		var err error
		code, err = identity.CodeForDate(in.CreatedDate)
		if err != nil {
			return Card{}, err
		}
	}
	taken := func(candidate string) bool {
		_, err := m.getByNameTx(ctx, tx, candidate)
		return err == nil
	}
	canonical, err := identity.Allocate(code, display, taken)
	if err != nil {
		return Card{}, err
	}
	prepared, err := m.prepareFields(in)
	if err != nil {
		return Card{}, err
	}
	prepared.Name = canonical
	fp, err := fingerprintCard(prepared)
	if err != nil {
		return Card{}, err
	}
	return m.insertTx(ctx, tx, prepared, fp)
}

// CreateNamedTx inserts a card under an already valid normalized input.
func (m *Manager) CreateNamedTx(ctx context.Context, tx storage.Tx, prepared PreparedCard) (Card, error) {
	fp, err := fingerprintCard(prepared.Input)
	if err != nil {
		return Card{}, err
	}
	return m.insertTx(ctx, tx, prepared.Input, fp)
}

func (m *Manager) insertTx(ctx context.Context, tx storage.Tx, in CardInput, fp string) (Card, error) {
	now := m.now().UnixMilli()
	card := Card{
		ID: library.NewID(), Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		CreatedDate: identity.CreatedDate(in.Name),
		CreatedBy:   in.CreatedBy, Version: in.Version, Tags: in.Tags, Data: in.Data,
		Fingerprint: fp, CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	tagsJSON, dataJSON, err := marshalCardParts(card)
	if err != nil {
		return Card{}, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO universe
		(id, name, display_name, created_by, version, tags_json, data_json, fingerprint, created_at, updated_at, revision)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		card.ID, card.Name, card.DisplayName, card.CreatedBy, card.Version, tagsJSON, dataJSON,
		card.Fingerprint, card.CreatedAt, card.UpdatedAt, card.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			if current, gerr := m.getByNameTx(ctx, tx, card.Name); gerr == nil {
				return Card{}, apperr.Conflict(fmt.Sprintf("universe %q already exists", card.Name), current)
			}
			return Card{}, apperr.Conflict(fmt.Sprintf("universe %q already exists", card.Name), nil)
		}
		return Card{}, err
	}
	return card, nil
}

// Get returns one card by id.
func (m *Manager) Get(ctx context.Context, id string) (Card, error) {
	var out Card
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.GetTx(ctx, tx, id)
		return err
	})
	return out, err
}

// GetTx returns one card by id inside tx.
func (m *Manager) GetTx(ctx context.Context, tx storage.Tx, id string) (Card, error) {
	row := tx.QueryRow(ctx, cardColumns+` FROM universe WHERE id = ?`, strings.TrimSpace(id))
	card, err := scanCard(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Card{}, apperr.NotFound("universe not found")
	}
	return card, err
}

// GetByName returns one card by canonical name.
func (m *Manager) GetByName(ctx context.Context, name string) (Card, error) {
	var out Card
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.getByNameTx(ctx, tx, name)
		return err
	})
	return out, err
}

// GetByNameTx returns one card by canonical name inside tx.
func (m *Manager) GetByNameTx(ctx context.Context, tx storage.Tx, name string) (Card, error) {
	return m.getByNameTx(ctx, tx, name)
}

func (m *Manager) getByNameTx(ctx context.Context, tx storage.Tx, name string) (Card, error) {
	row := tx.QueryRow(ctx, cardColumns+` FROM universe WHERE name = ?`, strings.TrimSpace(name))
	card, err := scanCard(row)
	if errors.Is(err, storage.ErrNoRows) {
		return Card{}, apperr.NotFound("universe not found")
	}
	return card, err
}

// List returns all cards sorted by canonical name.
func (m *Manager) List(ctx context.Context) ([]Card, error) {
	var out []Card
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.ListTx(ctx, tx)
		return err
	})
	return out, err
}

// ListTx returns all cards sorted by canonical name inside tx.
func (m *Manager) ListTx(ctx context.Context, tx storage.Tx) ([]Card, error) {
	rows, err := tx.Query(ctx, cardColumns+` FROM universe ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Card{}
	for rows.Next() {
		card, err := scanCard(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, card)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// Update replaces a card by id with CAS on expectedRevision; the stored code is kept.
func (m *Manager) Update(ctx context.Context, id string, expectedRevision int64, in CardInput) (Card, error) {
	var out Card
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.UpdateTx(ctx, tx, id, expectedRevision, in)
		return err
	})
	if err != nil {
		return Card{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// UpdateTx replaces a card inside tx; the stored identity code is kept.
func (m *Manager) UpdateTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, in CardInput) (Card, error) {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return Card{}, err
	}
	if current.Revision != expectedRevision {
		return Card{}, apperr.Conflict("universe revision conflict", current)
	}
	display, err := identity.UpdateDisplay(current.Name, in.Name)
	if err != nil {
		return Card{}, err
	}
	code, err := identity.UpdateCode(current.Name, in.CreatedDate, m.now())
	if err != nil {
		return Card{}, err
	}
	canonical := identity.Canonical(code, display)
	prepared, err := m.prepareFields(in)
	if err != nil {
		return Card{}, err
	}
	prepared.Name = canonical
	if canonical != current.Name {
		if other, gerr := m.getByNameTx(ctx, tx, canonical); gerr == nil && other.ID != current.ID {
			return Card{}, apperr.Conflict(fmt.Sprintf("universe %q already exists", canonical), other)
		} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
			return Card{}, gerr
		}
	}
	fp, err := fingerprintCard(prepared)
	if err != nil {
		return Card{}, err
	}
	return m.updateRowTx(ctx, tx, current, prepared, fp, expectedRevision)
}

// ReplaceTx overwrites a card during import (stored identity code kept, incoming version exact).
func (m *Manager) ReplaceTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, prepared PreparedCard) (Card, error) {
	current, err := m.GetTx(ctx, tx, id)
	if err != nil {
		return Card{}, err
	}
	if current.Revision != expectedRevision {
		return Card{}, apperr.Conflict("universe revision conflict", current)
	}
	in := prepared.Input
	display := identity.DisplayName(in.Name)
	code := identity.KeepCode(identity.CodeOf(current.Name), m.now())
	in.Name = identity.Canonical(code, display)
	fp, err := fingerprintCard(in)
	if err != nil {
		return Card{}, err
	}
	return m.updateRowTx(ctx, tx, current, in, fp, expectedRevision)
}

func (m *Manager) updateRowTx(ctx context.Context, tx storage.Tx, current Card, in CardInput, fp string, expectedRevision int64) (Card, error) {
	now := m.now().UnixMilli()
	updated := Card{
		ID: current.ID, Name: in.Name, DisplayName: identity.DisplayName(in.Name),
		CreatedDate: identity.CreatedDate(in.Name),
		CreatedBy:   in.CreatedBy, Version: in.Version, Tags: in.Tags, Data: in.Data,
		Fingerprint: fp, CreatedAt: current.CreatedAt, UpdatedAt: now, Revision: current.Revision + 1,
	}
	tagsJSON, dataJSON, err := marshalCardParts(updated)
	if err != nil {
		return Card{}, err
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE universe SET name = ?, display_name = ?, created_by = ?, version = ?,
		tags_json = ?, data_json = ?, fingerprint = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		updated.Name, updated.DisplayName, updated.CreatedBy, updated.Version, tagsJSON, dataJSON,
		updated.Fingerprint, updated.UpdatedAt, updated.Revision, updated.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return Card{}, apperr.Conflict(fmt.Sprintf("universe %q already exists", updated.Name), nil)
		}
		return Card{}, err
	}
	if !matched {
		fresh, gerr := m.GetTx(ctx, tx, current.ID)
		if gerr != nil {
			return Card{}, gerr
		}
		return Card{}, apperr.Conflict("universe revision conflict", fresh)
	}
	var dropped []Character
	for _, row := range current.Data.Characters {
		if _, kept := updated.Data.Character(row.Key); !kept {
			dropped = append(dropped, row)
		}
	}
	if err := m.cleanCharacterAssets(ctx, tx, current.ID, dropped); err != nil {
		return Card{}, err
	}
	return updated, nil
}

func (m *Manager) cleanCharacterAssets(ctx context.Context, tx storage.Tx, cardID string, rows []Character) error {
	if m.assets == nil {
		return nil
	}
	for _, row := range rows {
		if err := m.assets(ctx, tx, kindName, CharacterMediaID(cardID, row.Key)); err != nil {
			return err
		}
	}
	return nil
}

// Delete removes a card by id with CAS on expectedRevision after the inbound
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

// DeleteTx removes a card inside tx without notifying or running the inbound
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
		return apperr.Conflict("universe revision conflict", current)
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
	if err := m.cleanCharacterAssets(ctx, tx, current.ID, current.Data.Characters); err != nil {
		return err
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM universe WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := m.GetTx(ctx, tx, current.ID)
		if gerr != nil {
			return gerr
		}
		return apperr.Conflict("universe revision conflict", fresh)
	}
	return nil
}

// CardLoreEntries returns embedded lore entries (home G2) for one card,
// ordered position then key with sequential stable numeric ids.
func (m *Manager) CardLoreEntries(ctx context.Context, id string) ([]LoreEntryView, error) {
	card, err := m.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return buildCardLoreViews(card, 1), nil
}

// LoreEntries returns embedded lore entries across all cards (home G2).
func (m *Manager) LoreEntries(ctx context.Context) ([]LoreEntryView, error) {
	cards, err := m.List(ctx)
	if err != nil {
		return nil, err
	}
	out := []LoreEntryView{}
	nextID := int64(1)
	for _, card := range cards {
		views := buildCardLoreViews(card, nextID)
		out = append(out, views...)
		nextID += int64(len(views))
	}
	return out, nil
}

func buildCardLoreViews(card Card, startID int64) []LoreEntryView {
	entries := append([]LoreEntry(nil), card.Data.Lorebook...)
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Position != entries[j].Position {
			return entries[i].Position < entries[j].Position
		}
		return entries[i].Key < entries[j].Key
	})
	out := make([]LoreEntryView, 0, len(entries))
	for i, entry := range entries {
		out = append(out, LoreEntryView{
			ID: startID + int64(i), Home: Home, BookID: card.ID, BookName: card.Name,
			Key: entry.Key, Position: entry.Position, Spec: entry.Spec,
		})
	}
	return out
}

const cardColumns = `SELECT id, name, display_name, created_by, version, tags_json, data_json, fingerprint, created_at, updated_at, revision`

func scanCard(row storage.Row) (Card, error) {
	var (
		card     Card
		tagsJSON string
		dataJSON string
	)
	if err := row.Scan(&card.ID, &card.Name, &card.DisplayName, &card.CreatedBy, &card.Version,
		&tagsJSON, &dataJSON, &card.Fingerprint, &card.CreatedAt, &card.UpdatedAt, &card.Revision); err != nil {
		return Card{}, err
	}
	if err := json.Unmarshal([]byte(tagsJSON), &card.Tags); err != nil {
		return Card{}, apperr.Internal(fmt.Errorf("universe tags: %w", err))
	}
	if card.Tags == nil {
		card.Tags = []string{}
	}
	if err := json.Unmarshal([]byte(dataJSON), &card.Data); err != nil {
		return Card{}, apperr.Internal(fmt.Errorf("universe data: %w", err))
	}
	card.CreatedDate = identity.CreatedDate(card.Name)
	return card, nil
}

func marshalCardParts(card Card) (string, string, error) {
	tagsJSON, err := json.Marshal(card.Tags)
	if err != nil {
		return "", "", apperr.Internal(err)
	}
	dataJSON, err := json.Marshal(card.Data)
	if err != nil {
		return "", "", apperr.Validation("invalid universe data", err.Error())
	}
	return string(tagsJSON), string(dataJSON), nil
}
