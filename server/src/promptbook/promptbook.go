// Package promptbook owns user-defined shareable instruction
// supplements — the promptbook, named to match the lorebook.
//
// Contract:
//   - User-authored text bundles that supplement universe lore,
//     shareable across universes (referenced into a universe rather
//     than copied).
//   - Supplement, not override: fills gaps in universe instructions;
//     the universe's own instructions win on conflict.
//   - Referenced from the static block of the Scroll payload via
//     promptbook references baked at rebuild time.
//   - Referenced by NAME from universe cards (universe.json
//     "promptbook" array) and the user profile (config.promptbook).
//     Per-chat toggles (toggles.promptbook) turn references on/off.
//
// Dependency rule: consumed by scroll (static block) and universe
// (reference attachment).
package promptbook

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/storage"
)

// Promptbook placements. Scope is promptscope.Set (user|party|universe) and
// applies to both placements.
const (
	PlacementInstruction = "instruction"
	PlacementPost        = "post"
)

// PresetNamesKey is the internal profile config key mapping a shipped preset
// display name to the canonical entry name seeded for it. It is lifecycle
// state: Clear names reject it and profile reset clears it with the presets.
const PresetNamesKey = "defaults_promptbook_names"

// PresetNames decodes that map. It accepts both the decoded JSON object shape
// and a direct map[string]string, and drops non-string values.
func PresetNames(config map[string]any) map[string]string {
	out := map[string]string{}
	switch raw := config[PresetNamesKey].(type) {
	case map[string]string:
		for preset, name := range raw {
			out[preset] = name
		}
	case map[string]any:
		for preset, value := range raw {
			if name, ok := value.(string); ok {
				out[preset] = name
			}
		}
	}
	return out
}

// Entry is one promptbook supplement bundle.
type Entry struct {
	// Name is the unique reference key used by profiles/chats. It is the
	// canonical CODE_Display identity; the UI renders DisplayName.
	Name string `json:"name"`
	// Note is meta text for UI/pickers; never prompt text.
	Note string `json:"note,omitempty"`
	// Text is the supplement prompt text.
	Text string `json:"text"`
	// Placement is instruction (static, current) or post (volatile tail).
	Placement string `json:"placement,omitempty"`
	// Scope selects the generation surfaces this entry applies to. Empty
	// means every surface.
	Scope     promptscope.Set `json:"scope,omitempty"`
	CreatedBy string          `json:"created_by,omitempty"`
	Version   string          `json:"version,omitempty"`
	Position  float64         `json:"position"`
	CreatedAt int64           `json:"created_at"`
	UpdatedAt int64           `json:"updated_at"`
	// UpdatedAtToken is the RFC3339Nano write token carried in an exported
	// bundle envelope. It is envelope-only; the integer updated_at above
	// keeps its display shape. Empty means the envelope has no token yet.
	UpdatedAtToken string `json:"updated_at_token,omitempty"`
	// ExpectedUpdatedAt is request-only: the integer updated_at revision the
	// caller last read, carried as an opaque string. A non-empty value makes
	// the write conditional; it is never persisted or echoed.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
	// Created is the decoded creation date (YYYY-MM-DD) from the name code.
	Created string `json:"created,omitempty"`
}

// Manager owns promptbook CRUD over the profile DB.
type Manager struct {
	store *storage.Manager
	clock func() time.Time
	notify.Publisher
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager {
	return &Manager{store: store, clock: time.Now}
}

// SetClock overrides the creation-time source (tests pin the date code).
func (m *Manager) SetClock(fn func() time.Time) {
	if fn != nil {
		m.clock = fn
	}
}

func (m *Manager) now() time.Time {
	if m.clock != nil {
		return m.clock()
	}
	return time.Now()
}

// NormalizePlacement validates and canonicalizes a placement. Empty means the
// current static instruction placement.
func NormalizePlacement(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", PlacementInstruction:
		return PlacementInstruction, nil
	case PlacementPost:
		return PlacementPost, nil
	default:
		return "", fmt.Errorf("%w: promptbook placement %q must be instruction|post", apperr.ErrValidation, raw)
	}
}

// List returns all entries in display order.
func (m *Manager) List(ctx context.Context) ([]Entry, error) {
	recs, err := m.store.ListPromptbook(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(recs))
	for _, rec := range recs {
		out = append(out, fromRecord(rec))
	}
	return out, nil
}

// Get returns one entry by name; missing -> storage.ErrNotFound.
func (m *Manager) Get(ctx context.Context, name string) (Entry, error) {
	rec, err := m.store.GetPromptbook(ctx, strings.TrimSpace(name))
	if err != nil {
		return Entry{}, err
	}
	return fromRecord(rec), nil
}

// Upsert validates and stores one entry (PUT-by-name semantics). A display
// name is canonicalized with today's code; an existing display resolves to its
// canonical entry. An exact canonical name updates in place.
func (m *Manager) Upsert(ctx context.Context, entry Entry) (Entry, error) {
	entry.Name = strings.TrimSpace(entry.Name)
	entry.Text = strings.TrimSpace(entry.Text)
	entry.Note = strings.TrimSpace(entry.Note)
	entry.CreatedBy = strings.TrimSpace(entry.CreatedBy)
	entry.Version = strings.TrimSpace(entry.Version)
	if entry.Name == "" {
		return Entry{}, fmt.Errorf("%w: promptbook name is required", apperr.ErrValidation)
	}
	if entry.Text == "" {
		return Entry{}, fmt.Errorf("%w: promptbook text is required", apperr.ErrValidation)
	}
	placement, err := NormalizePlacement(entry.Placement)
	if err != nil {
		return Entry{}, err
	}
	scope, err := promptscope.Normalize(entry.Scope)
	if err != nil {
		return Entry{}, err
	}
	entry.Placement = placement
	entry.Scope = scope
	expected, err := storage.ParseRevision(entry.ExpectedUpdatedAt)
	if err != nil {
		return Entry{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	if !identity.HasPrefix(entry.Name) {
		existing, err := m.Find(ctx, entry.Name)
		switch {
		case err == nil:
			entry.Name = existing.Name
		case errors.Is(err, storage.ErrNotFound):
			canonical, allocErr := identity.Allocate(identity.Prefix(m.now()), entry.Name, m.nameTaken(ctx))
			if allocErr != nil {
				return Entry{}, allocErr
			}
			entry.Name = canonical
		default:
			return Entry{}, err
		}
	}
	rec, err := m.store.UpsertPromptbook(ctx, storage.PromptbookRecord{
		Name: entry.Name, Note: entry.Note, Text: entry.Text,
		Placement: entry.Placement, Scope: promptscope.Encode(entry.Scope),
		CreatedBy: entry.CreatedBy, Version: entry.Version,
	}, expected)
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			conflict := &apperr.ConflictError{Entity: "promptbook entry"}
			if current, getErr := m.Get(ctx, entry.Name); getErr == nil {
				conflict.Current = current
			}
			return Entry{}, conflict
		}
		return Entry{}, err
	}
	// The static block changed: every open session rebuilds.
	m.Emit(notify.Change{Kind: notify.KindPromptbook})
	return fromRecord(rec), nil
}

// Find resolves a canonical name exactly, or a unique display name.
func (m *Manager) Find(ctx context.Context, name string) (Entry, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Entry{}, fmt.Errorf("%w: promptbook name is required", apperr.ErrValidation)
	}
	entry, err := m.Get(ctx, name)
	if err == nil {
		return entry, nil
	}
	if !errors.Is(err, storage.ErrNotFound) {
		return Entry{}, err
	}
	recs, err := m.store.ListPromptbook(ctx)
	if err != nil {
		return Entry{}, err
	}
	display := identity.DisplayName(name)
	var matches []Entry
	for _, rec := range recs {
		if strings.EqualFold(identity.DisplayName(rec.Name), display) {
			matches = append(matches, fromRecord(rec))
		}
	}
	switch len(matches) {
	case 1:
		return matches[0], nil
	case 0:
		return Entry{}, fmt.Errorf("promptbook %q: %w", name, storage.ErrNotFound)
	default:
		return Entry{}, fmt.Errorf("%w: multiple promptbook entries display %q; use the canonical name", apperr.ErrConflict, display)
	}
}

// Import installs one shared entry using the library collision rules. Version
// upgrades apply only for a same creator with a strictly higher dotted
// version; identical content is a duplicate; copy allocates the next identity
// slot.
func (m *Manager) Import(ctx context.Context, entry Entry, mode library.Mode) (Entry, library.Action, error) {
	entry.Name = strings.TrimSpace(entry.Name)
	entry.Text = strings.TrimSpace(entry.Text)
	entry.Note = strings.TrimSpace(entry.Note)
	entry.CreatedBy = strings.TrimSpace(entry.CreatedBy)
	entry.Version = strings.TrimSpace(entry.Version)
	if entry.Name == "" || entry.Text == "" {
		return Entry{}, "", fmt.Errorf("%w: promptbook name and text are required", apperr.ErrValidation)
	}
	placement, err := NormalizePlacement(entry.Placement)
	if err != nil {
		return Entry{}, "", err
	}
	scope, err := promptscope.Normalize(entry.Scope)
	if err != nil {
		return Entry{}, "", err
	}
	entry.Placement = placement
	entry.Scope = scope
	existing, findErr := m.Find(ctx, entry.Name)
	exists := findErr == nil
	if findErr != nil && !errors.Is(findErr, storage.ErrNotFound) {
		return Entry{}, "", findErr
	}
	same := exists &&
		strings.TrimSpace(existing.Text) == strings.TrimSpace(entry.Text) &&
		strings.TrimSpace(existing.Note) == strings.TrimSpace(entry.Note) &&
		existing.Placement == entry.Placement &&
		existing.Scope.Equal(entry.Scope) &&
		strings.EqualFold(existing.CreatedBy, entry.CreatedBy) &&
		existing.Version == entry.Version
	upgrade := exists && identity.CanUpgrade(entry.CreatedBy, entry.Version, existing.CreatedBy, existing.Version)
	decision, err := library.Resolve(exists, same, upgrade, mode, func() (string, error) {
		display := identity.DisplayName(entry.Name)
		code := identity.CodeOf(entry.Name)
		if len(code) > 3 {
			code = code[:3]
		}
		if code == "" {
			code = identity.Prefix(m.now())
		}
		taken := m.nameTaken(ctx)
		name, allocErr := identity.Allocate(code, display, taken)
		if allocErr != nil {
			// The date's slots are exhausted: advance to today's code.
			return identity.Allocate(identity.Prefix(m.now()), display, taken)
		}
		return name, nil
	})
	if err != nil {
		return Entry{}, "", err
	}
	switch decision.Action {
	case library.ActionSkipped, library.ActionDuplicate:
		return existing, decision.Action, nil
	case library.ActionRenamed:
		entry.Name = decision.Name
	case library.ActionUpdated, library.ActionOverwritten:
		// An update keeps the existing identity; only its content/metadata moves.
		entry.Name = existing.Name
	default: // added
		code := identity.CodeOf(entry.Name)
		if len(code) > 3 {
			code = code[:3]
		}
		if code == "" {
			code = identity.Prefix(m.now())
		}
		canonical, allocErr := identity.Allocate(code, identity.DisplayName(entry.Name), m.nameTaken(ctx))
		if allocErr != nil {
			return Entry{}, "", allocErr
		}
		entry.Name = canonical
	}
	saved, err := m.Upsert(ctx, entry)
	if err != nil {
		return Entry{}, "", err
	}
	return saved, decision.Action, nil
}

func (m *Manager) nameTaken(ctx context.Context) func(string) bool {
	return func(candidate string) bool {
		_, err := m.store.GetPromptbook(ctx, candidate)
		return err == nil
	}
}

// MigrateLegacyNames prepends today's code to pre-identity entries and rewrites
// profile/chat references (D5). It is idempotent and runs at space open.
func (m *Manager) MigrateLegacyNames(ctx context.Context) error {
	recs, err := m.store.ListPromptbook(ctx)
	if err != nil {
		return err
	}
	code := identity.Prefix(m.now())
	taken := make(map[string]bool, len(recs))
	for _, rec := range recs {
		taken[rec.Name] = true
	}
	renamed := make(map[string]string)
	for _, rec := range recs {
		if identity.HasPrefix(rec.Name) {
			continue
		}
		display := strings.TrimSpace(rec.Name)
		if display == "" {
			continue
		}
		canonical, allocErr := identity.Allocate(code, display, func(candidate string) bool {
			return taken[candidate]
		})
		if allocErr != nil {
			return allocErr
		}
		if err := m.store.RenamePromptbook(ctx, rec.Name, canonical); err != nil {
			return err
		}
		delete(taken, rec.Name)
		taken[canonical] = true
		renamed[rec.Name] = canonical
	}
	if len(renamed) == 0 {
		return nil
	}
	if err := m.renameProfileRefs(ctx, renamed); err != nil {
		return err
	}
	if err := m.renameChatRefs(ctx, renamed); err != nil {
		return err
	}
	m.Emit(notify.Change{Kind: notify.KindPromptbook})
	return nil
}

func (m *Manager) renameProfileRefs(ctx context.Context, renamed map[string]string) error {
	// One transaction: the config read, the reference rewrite, and the write
	// cannot interleave with a concurrent profile patch.
	_, err := m.store.UpdateUserTx(ctx, "", func(user storage.UserRecord) (storage.UserRecord, error) {
		if strings.TrimSpace(user.Config) == "" {
			return user, nil
		}
		var config map[string]any
		if err := json.Unmarshal([]byte(user.Config), &config); err != nil {
			return user, nil // malformed profile config is not a migration blocker
		}
		list, ok := config["promptbook"].([]any)
		if !ok {
			return user, nil
		}
		changed := false
		for i, value := range list {
			name, ok := value.(string)
			if !ok {
				continue
			}
			if next, ok := renamed[name]; ok {
				list[i] = next
				changed = true
			}
		}
		if !changed {
			return user, nil
		}
		config["promptbook"] = list
		raw, err := json.Marshal(config)
		if err != nil {
			return storage.UserRecord{}, err
		}
		user.Config = string(raw)
		return user, nil
	})
	return err
}

func (m *Manager) renameChatRefs(ctx context.Context, renamed map[string]string) error {
	ids, err := m.store.ChatIDs(ctx)
	if err != nil {
		return err
	}
	for _, id := range ids {
		settings, err := m.store.GetUniverseSettings(ctx, id)
		if err != nil {
			return err
		}
		raw := strings.TrimSpace(settings[chatsettings.PromptbookRefs])
		if raw == "" {
			continue
		}
		var names []string
		if err := json.Unmarshal([]byte(raw), &names); err != nil {
			continue
		}
		changed := false
		for i, name := range names {
			if next, ok := renamed[name]; ok {
				names[i] = next
				changed = true
			}
		}
		if !changed {
			continue
		}
		encoded, err := json.Marshal(names)
		if err != nil {
			return err
		}
		if err := m.store.SetUniverseSetting(ctx, id, chatsettings.PromptbookRefs, string(encoded)); err != nil {
			return err
		}
	}
	return nil
}

// Delete removes one entry by name. References left behind are
// tolerated and skipped at rebuild time (decision: dangling refs are
// allowed; the library is separate from the cards that cite it).
func (m *Manager) Delete(ctx context.Context, name string) error {
	if err := m.store.DeletePromptbook(ctx, strings.TrimSpace(name)); err != nil {
		return err
	}
	m.Emit(notify.Change{Kind: notify.KindPromptbook})
	return nil
}

// Resolve maps reference names to entries in reference order. Missing
// entries are skipped (a card may cite an entry the library lacks
// yet); duplicate references are included once (first wins).
func (m *Manager) Resolve(ctx context.Context, names []string) ([]Entry, error) {
	out := make([]Entry, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, name := range refs.Normalize(names) {
		entry, err := m.Find(ctx, name)
		if errors.Is(err, storage.ErrNotFound) || errors.Is(err, apperr.ErrConflict) {
			// Missing (dangling) and ambiguous display refs are skipped; a bad
			// reference must not break the static block.
			continue
		}
		if err != nil {
			return nil, err
		}
		if seen[entry.Name] {
			continue
		}
		seen[entry.Name] = true
		out = append(out, entry)
	}
	return out, nil
}

// equalScope is gone: promptscope.Set.Equal compares normalized scope sets.

func fromRecord(rec storage.PromptbookRecord) Entry {
	entry := Entry{
		Name: rec.Name, Note: rec.Note, Text: rec.Text,
		Placement: rec.Placement, Scope: promptscope.Decode(rec.Scope),
		CreatedBy: rec.CreatedBy, Version: rec.Version,
		Position: rec.Position, CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
	}
	if entry.Placement == "" {
		entry.Placement = PlacementInstruction
	}
	if created, ok := identity.CreatedAt(rec.Name); ok {
		entry.Created = created.Format("2006-01-02")
	}
	return entry
}
