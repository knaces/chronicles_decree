package universe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/entitymedia"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/storage"
)

// ExportFile is one file inside an exported universe folder (card,
// characters, images). Path is slash-separated and relative to the folder.
type ExportFile struct {
	Path string
	Data []byte
}

// imagesDirName is the legacy per-universe gallery folder used only by the
// one-time media migration.
const imagesDirName = "images"

// Copy duplicates one stored universe under a new name: card, local
// character cards, and the image gallery. A copy is a new entity (today's
// identity code, no template provenance).
func (m *Manager) Copy(src, dst string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	src = strings.TrimSpace(src)
	dst = strings.TrimSpace(dst)
	explicit := dst != ""
	if dst == "" {
		// A copy advances the date and appends COPY; a second copy gets
		// "COPY 2", and so on. The user can rename it afterwards.
		dst = identity.DisplayName(src) + " COPY"
	}
	if strings.ContainsAny(dst, `/\`) || dst == "." || dst == ".." {
		return Universe{}, fmt.Errorf("%w: invalid copy name %q", apperr.ErrValidation, dst)
	}
	// A copy is a new entity: it takes today's code, not the source's.
	if err := identity.ValidateDisplay(dst); err != nil {
		return Universe{}, err
	}
	source, ok := m.Get(src)
	if !ok {
		return Universe{}, ErrNotFound
	}
	srcRec, err := m.store.GetUniverse(m.ctx(), src)
	if err != nil {
		return Universe{}, err
	}
	code := identity.Prefix(m.now())
	candidate := func(display string) string { return identity.Canonical(code, display) }
	available := func(name string) bool {
		return name != src && !m.nameTaken(name)
	}
	dst = candidate(dst)
	if src == dst {
		return Universe{}, ErrExists
	}
	if !explicit {
		base := identity.DisplayName(dst)
		for i := 2; !available(dst); i++ {
			if i > 999 {
				return Universe{}, fmt.Errorf("%w: no free copy name for %q", apperr.ErrConflict, base)
			}
			dst = candidate(fmt.Sprintf("%s %d", base, i))
		}
	} else if !available(dst) {
		return Universe{}, ErrExists
	}

	copied := source
	copied.Name = dst
	copied.Characters = nil
	config, err := encodeCard(copied)
	if err != nil {
		return Universe{}, err
	}
	rec, err := m.store.SaveUniverse(m.ctx(), storage.UniverseRecord{
		Name: dst, Config: config, EditedAt: m.now().Unix(),
	})
	if err != nil {
		return Universe{}, err
	}
	if chars := characterRecords(source.Characters); len(chars) > 0 {
		if err := m.store.ReplaceUniverseCharacters(m.ctx(), rec.ID, chars); err != nil {
			_ = m.store.DeleteUniverse(m.ctx(), dst)
			return Universe{}, err
		}
	}
	if err := m.media.Copy(m.ctx(), entitymedia.KindUniverse, srcRec.ID, rec.ID); err != nil {
		_ = m.store.DeleteUniverse(m.ctx(), dst)
		return Universe{}, fmt.Errorf("universe: copy %q -> %q: %w", src, dst, err)
	}
	result, ok := m.Get(dst)
	if !ok {
		return Universe{}, fmt.Errorf("universe: copied %q but reload failed", dst)
	}
	m.emitChanged()
	return result, nil
}

// ExportFiles projects one stored universe into bundle files: the card JSON
// (without local characters), one file per local card, and the gallery.
func (m *Manager) ExportFiles(name string) ([]ExportFile, error) {
	card, ok := m.Get(name)
	if !ok {
		return nil, ErrNotFound
	}
	// Bundle cards keep the gallery metadata (the database row does not); the
	// import path uses it for tags/notes/order.
	exported := card
	exported.Characters = nil
	raw, err := json.MarshalIndent(exported, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("universe: encode %q: %w", name, err)
	}
	files := []ExportFile{{Path: fileName, Data: raw}}
	for _, char := range card.Characters {
		raw, err := json.MarshalIndent(char, "", "  ")
		if err != nil {
			return nil, fmt.Errorf("universe: encode character %q: %w", char.Key, err)
		}
		files = append(files, ExportFile{
			Path: "characters/" + char.Key + ".json", Data: raw,
		})
	}
	rec, err := m.store.GetUniverse(m.ctx(), name)
	if err != nil {
		return nil, err
	}
	gallery, err := m.media.ExportFiles(m.ctx(), entitymedia.KindUniverse, rec.ID)
	if err != nil {
		return nil, fmt.Errorf("universe: export %q images: %w", name, err)
	}
	for _, file := range gallery {
		files = append(files, ExportFile{Path: file.Path, Data: file.Data})
	}
	return files, nil
}

// MigrateImages moves pre-index gallery files into the media store and strips
// the legacy `images` array from stored cards. It is a one-time migration.
func (m *Manager) MigrateImages(ctx context.Context) (int, error) {
	recs, err := m.store.ListUniverses(ctx)
	if err != nil {
		return 0, err
	}
	migrated := 0
	var errs []error
	for _, rec := range recs {
		card, err := ParseUniverse([]byte(rec.Config))
		if err != nil {
			errs = append(errs, fmt.Errorf("universe: %s: %w", rec.Name, err))
			continue
		}
		if len(card.Images) == 0 {
			continue
		}
		dir := filepath.Join(m.galleryRoot(rec.Name), imagesDirName)
		if err := m.media.ImportFiles(ctx, entitymedia.KindUniverse, rec.ID, dir, card.Images); err != nil {
			errs = append(errs, fmt.Errorf("universe: %s images: %w", rec.Name, err))
			continue
		}
		config, err := encodeCard(*card)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if _, err := m.store.SaveUniverse(ctx, storage.UniverseRecord{
			Name: rec.Name, Config: config, Source: rec.Source, SourceKey: rec.SourceKey,
			OriginVersion: rec.OriginVersion, EditedAt: rec.EditedAt,
		}); err != nil {
			errs = append(errs, err)
			continue
		}
		_ = os.RemoveAll(m.galleryRoot(rec.Name))
		migrated++
	}
	return migrated, errors.Join(errs...)
}

// TemplateUniverse is one shipped universe shown by the starter/reload picker.
type TemplateUniverse struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Imported    bool   `json:"imported"`
}

// TemplateUniverses lists the shipped universe folders whether or not a
// profile copy already shadows one.
func (m *Manager) TemplateUniverses() ([]TemplateUniverse, []string, error) {
	m.mu.RLock()
	names := make([]string, 0, len(m.templateFolders))
	folders := make(map[string]string, len(m.templateFolders))
	for name, folder := range m.templateFolders {
		names = append(names, name)
		folders[name] = folder
	}
	m.mu.RUnlock()
	sort.Strings(names)
	imported := map[string]bool{}
	for _, name := range m.Names() {
		imported[identity.DisplayName(name)] = true
	}
	var warnings []string
	out := make([]TemplateUniverse, 0, len(names))
	for _, name := range names {
		display := identity.DisplayName(name)
		if u, charErrs, err := loadFolder(m.templateRoot, folders[name]); err != nil {
			warnings = append(warnings, err.Error())
			continue
		} else {
			for _, charErr := range charErrs {
				warnings = append(warnings, charErr.Error())
			}
			if u.Name != "" {
				name = u.Name
				display = identity.DisplayName(name)
			}
		}
		out = append(out, TemplateUniverse{Name: name, DisplayName: display, Imported: imported[display]})
	}
	return out, warnings, nil
}

// InstallTemplate copies a shipped template into the profile database and
// image root.
func (m *Manager) InstallTemplate(name string, mode library.Mode) (Universe, library.Action, error) {
	m.mu.RLock()
	folder, ok := m.templateFolders[name]
	m.mu.RUnlock()
	if !ok {
		return Universe{}, "", ErrNotFound
	}
	dir := filepath.Join(m.templateRoot, folder)
	card, charErrs, err := loadFolder(m.templateRoot, folder)
	if err != nil {
		return Universe{}, "", err
	}
	if len(charErrs) > 0 {
		// Broken character cards never block the universe; they stay reports
		// on the catalog, not fatal here.
		_ = charErrs
	}
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.installLocked(*card, card.Characters, dir, mode, "template", folder)
}

// Import installs one extracted universe folder into the profile database.
// copy renames the card through the identity allocator.
func (m *Manager) Import(folderDir string, mode library.Mode) (Universe, library.Action, error) {
	srcCard, err := CardFileIn(folderDir)
	if err != nil {
		return Universe{}, "", err
	}
	raw, err := os.ReadFile(srcCard)
	if err != nil {
		return Universe{}, "", fmt.Errorf("%w: read card: %v", ErrNotFound, err)
	}
	card, err := ParseUniverse(raw)
	if err != nil {
		return Universe{}, "", err
	}
	chars, _ := loadCharactersDir(folderDir)
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.installLocked(*card, chars, folderDir, mode, "", "")
}

// ImportCard installs a JSON-imported card (no folder/assets) through the
// same normalization, dedupe, upgrade, and allocation rules.
func (m *Manager) ImportCard(card Universe, mode library.Mode) (Universe, library.Action, error) {
	chars := card.Characters
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.installLocked(card, chars, "", mode, "", "")
}

// installLocked resolves a collision and writes the card, character rows, and
// gallery. The caller holds writeMu.
func (m *Manager) installLocked(card Universe, characters []CharacterCard, sourceDir string,
	mode library.Mode, source, sourceKey string) (Universe, library.Action, error) {
	name := strings.TrimSpace(card.Name)
	if name == "" || strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return Universe{}, "", vf("universe: invalid name %q", name)
	}
	// Hand-made folders may lack the prefix: stamp the import day and keep an
	// existing identity code.
	name, display := identity.EnsureCanonical(m.now(), name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Universe{}, "", err
	}
	card.Name = name
	card.Characters = nil

	existing, exists, err := m.lookupLocked(name)
	if err != nil {
		return Universe{}, "", err
	}
	action := library.ActionAdded
	target := name
	if exists {
		incomingFP, err := cardFingerprint(card)
		if err != nil {
			return Universe{}, "", err
		}
		existingFP, err := cardFingerprint(existing)
		if err != nil {
			return Universe{}, "", err
		}
		decision, err := library.Resolve(true, incomingFP == existingFP,
			identity.CanUpgrade(card.CreatedBy, card.Version, existing.CreatedBy, existing.Version),
			mode, func() (string, error) {
				code := identity.CodeOf(name)
				if len(code) > 3 {
					code = code[:3]
				}
				return identity.Allocate(code, identity.DisplayName(name), m.nameTaken)
			})
		if err != nil {
			return Universe{}, "", err
		}
		if decision.Action == library.ActionDuplicate || decision.Action == library.ActionSkipped {
			return existing, decision.Action, nil
		}
		action = decision.Action
		if decision.Action == library.ActionRenamed {
			target = decision.Name
		}
	}
	card.Name = target
	if err := card.Validate(); err != nil {
		return Universe{}, "", err
	}
	incomingImages := card.Images
	fingerprint, err := cardFingerprint(card)
	if err != nil {
		return Universe{}, "", err
	}
	config, err := encodeCard(card)
	if err != nil {
		return Universe{}, "", err
	}
	editedAt := int64(0)
	if source == "" {
		editedAt = m.now().Unix()
	}
	rec, err := m.store.SaveUniverse(m.ctx(), storage.UniverseRecord{
		Name: target, Config: config, Source: source, SourceKey: sourceKey,
		OriginVersion: fingerprint, EditedAt: editedAt,
	})
	if err != nil {
		return Universe{}, "", err
	}

	records := characterRecords(characters)
	replaceCharacters := !exists || action == library.ActionUpdated ||
		action == library.ActionOverwritten || action == library.ActionRenamed
	if replaceCharacters {
		if err := m.store.ReplaceUniverseCharacters(m.ctx(), rec.ID, records); err != nil {
			if !exists {
				_ = m.store.DeleteUniverse(m.ctx(), target)
			}
			return Universe{}, "", err
		}
	}

	if sourceDir != "" && action != library.ActionSkipped {
		if err := m.media.ImportFiles(m.ctx(), entitymedia.KindUniverse, rec.ID,
			filepath.Join(sourceDir, imagesDirName), incomingImages); err != nil {
			// A new card must not survive a failed gallery import; an update
			// keeps the card and reports the error (the old files are gone).
			if !exists {
				_ = m.store.DeleteUniverse(m.ctx(), target)
				_ = m.media.Clear(m.ctx(), entitymedia.KindUniverse, rec.ID)
			}
			return Universe{}, "", fmt.Errorf("universe: import images: %w", err)
		}
	} else if sourceDir == "" && exists &&
		(action == library.ActionUpdated || action == library.ActionOverwritten) {
		// A card-only import carries no files; replace the gallery with the
		// incoming (empty) projection.
		if err := m.media.Clear(m.ctx(), entitymedia.KindUniverse, rec.ID); err != nil {
			return Universe{}, "", err
		}
	}

	stored, ok := m.Get(target)
	if !ok {
		return Universe{}, "", fmt.Errorf("universe: imported %q but reload failed", target)
	}
	m.emitChanged()
	return stored, action, nil
}

func (m *Manager) ctx() (ctx context.Context) { return context.Background() }

// characterRecords converts loaded cards into rows.
func characterRecords(cards []CharacterCard) []storage.UniverseCharacterRecord {
	out := make([]storage.UniverseCharacterRecord, 0, len(cards))
	for _, card := range cards {
		if strings.TrimSpace(card.Key) == "" {
			continue
		}
		raw, err := json.MarshalIndent(card, "", "  ")
		if err != nil {
			continue
		}
		out = append(out, storage.UniverseCharacterRecord{Key: card.Key, Config: string(raw)})
	}
	return out
}

// MigrateFolders imports legacy private universe folders (the pre-database
// layout under <data>/universes) into the profile database. It is a one-time
// migration guarded by the caller; folders already represented by name are
// skipped and files stay on disk for image access.
func (m *Manager) MigrateFolders(ctx context.Context, root string) (int, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, fmt.Errorf("universe: migrate %q: %w", root, err)
	}
	imported := 0
	var errs []error
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(root, entry.Name())
		if _, err := CardFileIn(dir); err != nil {
			continue
		}
		if _, action, err := m.Import(dir, library.ModeSkip); err != nil {
			errs = append(errs, fmt.Errorf("universe: migrate %q: %w", entry.Name(), err))
			continue
		} else if action == library.ActionAdded || action == library.ActionUpdated ||
			action == library.ActionOverwritten || action == library.ActionRenamed {
			imported++
		}
	}
	return imported, errors.Join(errs...)
}

// CardFileIn resolves the card file inside one universe folder:
// <folder>.json, then the legacy universe.json, then a single root-level JSON
// (tar archives wrap a folder as universe_<name>, so the inner file may keep
// the folder's original name).
func CardFileIn(dir string) (string, error) {
	clean := filepath.Clean(dir)
	base := filepath.Base(clean)
	if path := filepath.Join(clean, cardFileName(base)); fileExists(path) {
		return path, nil
	}
	if path := filepath.Join(clean, fileName); fileExists(path) {
		return path, nil
	}
	if matches, err := filepath.Glob(filepath.Join(clean, "*.json")); err == nil {
		var candidates []string
		for _, match := range matches {
			if filepath.Base(match) != "template.json" {
				candidates = append(candidates, match)
			}
		}
		if len(candidates) == 1 {
			return candidates[0], nil
		}
	}
	return "", fmt.Errorf(
		"%w: missing a card file (%s.json or %s)", ErrNotFound, base, fileName)
}

// cardFingerprint digests the card without loaded characters, gallery assets,
// or the per-write token (those are not card content, and a token must not make
// a re-import of the same card look new).
func cardFingerprint(card Universe) (string, error) {
	card.Characters = nil
	card.Images = nil
	card.UpdatedAt = ""
	return identity.Fingerprint(card)
}

// loadFolder reads and validates one <root>/<folder> card, then loads the
// optional characters/ card folder. Character errors are reported but do not
// invalidate the universe card.
func loadFolder(root, folder string) (*Universe, []error, error) {
	raw, err := os.ReadFile(cardPath(root, folder))
	if err != nil {
		return nil, nil, fmt.Errorf("universe: %s: %w", folder, err)
	}
	u, err := ParseUniverse(raw)
	if err != nil {
		return nil, nil, fmt.Errorf("universe: %s: %w", folder, err)
	}
	cards, charErrs := loadCharacters(root, folder)
	u.Characters = cards
	return u, charErrs, nil
}

// loadCharacters reads <root>/<folder>/characters/*.json (one card per file,
// key = file stem). A missing folder means no cards; broken cards are skipped
// and reported while valid ones still load.
func loadCharacters(root, folder string) ([]CharacterCard, []error) {
	return loadCharactersDir(filepath.Join(root, folder))
}

// loadCharactersDir reads <dir>/characters/*.json.
func loadCharactersDir(dir string) ([]CharacterCard, []error) {
	charsDir := filepath.Join(dir, charactersDir)
	entries, err := os.ReadDir(charsDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, []error{fmt.Errorf("universe: characters dir: %w", err)}
	}
	var cards []CharacterCard
	var errs []error
	seen := map[string]string{} // name -> key
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		key := strings.TrimSuffix(e.Name(), ".json")
		raw, err := os.ReadFile(filepath.Join(charsDir, e.Name()))
		if err != nil {
			errs = append(errs, fmt.Errorf("universe: character %s: %w", key, err))
			continue
		}
		var card CharacterCard
		expanded, err := jsonc.Expand(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("universe: character %s: %w", key, err))
			continue
		}
		if err := json.Unmarshal(expanded, &card); err != nil {
			errs = append(errs, fmt.Errorf("universe: character %s: %w", key, err))
			continue
		}
		card.Key = key
		card.Name = strings.TrimSpace(card.Name)
		if card.Name == "" {
			errs = append(errs, fmt.Errorf("universe: character %s: name is required", key))
			continue
		}
		if prev, ok := seen[card.Name]; ok {
			errs = append(errs, fmt.Errorf(
				"universe: character name %q already used by %s", card.Name, prev))
			continue
		}
		seen[card.Name] = key
		cards = append(cards, card)
	}
	sort.SliceStable(cards, func(i, j int) bool { return cards[i].Key < cards[j].Key })
	return cards, errs
}
