package catalog

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

type importTarget interface {
	kind() string
	findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, bool, error)
	copyCandidate(ctx context.Context, tx storage.Tx) (string, error)
	create(ctx context.Context, tx storage.Tx, name string) (string, string, error)
	replace(ctx context.Context, tx storage.Tx, id string, revision int64) (string, string, error)
}

func (s *Service) targetFor(item preparedItem) importTarget {
	switch item.kind {
	case kindUniverse:
		return &universeTarget{s: s, item: item}
	case kindCharacter:
		return &characterTarget{s: s, item: item}
	case kindPromptbook:
		return &promptbookTarget{s: s, item: item}
	case kindLorebook:
		return &lorebookTarget{s: s, item: item}
	}
	return nil
}

func applyOne(ctx context.Context, s *Service, tx storage.Tx, target importTarget, item preparedItem, mode library.Mode) (Result, error) {
	existingID, existingRev, existingName, exists, same, upgrade, err := target.findExisting(ctx, tx)
	if err != nil {
		return Result{}, err
	}
	decision, err := library.Resolve(exists, same, upgrade, mode, func() (string, error) {
		return target.copyCandidate(ctx, tx)
	})
	if err != nil {
		return Result{}, err
	}
	result := Result{Index: item.index, Action: decision.Action}
	imported := false
	switch decision.Action {
	case library.ActionAdded:
		id, name, err := target.create(ctx, tx, targetName(item))
		if err != nil {
			return Result{}, err
		}
		result.ID, result.Name, imported = id, name, true
	case library.ActionRenamed:
		id, name, err := target.create(ctx, tx, decision.Name)
		if err != nil {
			return Result{}, err
		}
		result.ID, result.Name, imported = id, name, true
	case library.ActionUpdated, library.ActionOverwritten:
		id, name, err := target.replace(ctx, tx, existingID, existingRev)
		if err != nil {
			return Result{}, err
		}
		result.ID, result.Name, imported = id, name, true
	case library.ActionSkipped, library.ActionDuplicate:
		result.ID, result.Name = existingID, existingName
	}
	if imported && len(item.assets) > 0 {
		if s.assets == nil {
			return Result{}, apperr.NotConfigured("asset-bearing archives require an entity media manager")
		}
		// Asset import runs inside the shared transaction so a failure rolls
		// the entity writes back before commit; the asset port uses only tx.
		if err := s.assets.ImportAssetsTx(ctx, tx, item.kind, result.ID, item.assets); err != nil {
			return Result{}, err
		}
	}
	return result, nil
}

func (s *Service) runImport(ctx context.Context, items []preparedItem, mode library.Mode) (ImportResult, error) {
	if len(items) == 0 {
		return ImportResult{Tally: library.Tally{}, Results: []Result{}, Unresolved: []string{}}, nil
	}
	var (
		results []Result
		tally   library.Tally
	)
	err := s.db.Write(ctx, func(tx storage.Tx) error {
		results = make([]Result, 0, len(items))
		for _, item := range items {
			target := s.targetFor(item)
			if target == nil {
				return apperr.Validation("invalid bundle kind", item.kind)
			}
			result, err := applyOne(ctx, s, tx, target, item, mode)
			if err != nil {
				return err
			}
			results = append(results, result)
			tally.Add(result.Action)
		}
		return nil
	})
	if err != nil {
		return ImportResult{}, err
	}
	for i, result := range results {
		if result.Action == library.ActionSkipped || result.Action == library.ActionDuplicate {
			continue
		}
		s.publishItem(items[i].kind, result.ID)
	}
	return ImportResult{Tally: tally, Results: results, Unresolved: []string{}}, nil
}

func (s *Service) publishItem(kind, id string) {
	switch kind {
	case kindUniverse:
		s.universes.PublishChange(id)
	case kindCharacter:
		s.characters.PublishChange(id)
	case kindPromptbook:
		s.promptbook.PublishChange(id)
	case kindLorebook:
		s.lorebooks.PublishChange(id)
	}
}

func targetName(item preparedItem) string {
	switch item.kind {
	case kindUniverse:
		return item.universe.Input.Name
	case kindCharacter:
		return item.character.Input.Name
	case kindPromptbook:
		return item.prompt.Input.Name
	case kindLorebook:
		return item.lorebook.Item.Name
	}
	return ""
}

// --- universe adapter ---

type universeTarget struct {
	s    *Service
	item preparedItem
}

func (t *universeTarget) kind() string { return kindUniverse }

func (t *universeTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, bool, error) {
	card, err := t.s.universes.GetByNameTx(ctx, tx, t.item.universe.Input.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, false, err
	}
	in := t.item.universe.Input
	same := card.Fingerprint == t.item.universe.Fingerprint
	upgrade := identity.CanUpgrade(in.CreatedBy, in.Version, card.CreatedBy, card.Version)
	return card.ID, card.Revision, card.Name, true, same, upgrade, nil
}

func (t *universeTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	cards, err := t.s.universes.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(cards))
	for _, card := range cards {
		taken[card.Name] = true
	}
	name := t.item.universe.Input.Name
	code := identity.CodeOf(name)
	if len(code) > 3 {
		code = code[:3]
	}
	if len(code) < 3 {
		code = identity.Prefix(t.s.now())
	}
	return identity.Allocate(code, identity.DisplayName(name), func(candidate string) bool { return taken[candidate] })
}

func (t *universeTarget) create(ctx context.Context, tx storage.Tx, name string) (string, string, error) {
	prepared := *t.item.universe
	prepared.Input.Name = name
	card, err := t.s.universes.CreateNamedTx(ctx, tx, prepared)
	if err != nil {
		return "", "", err
	}
	return card.ID, card.Name, nil
}

func (t *universeTarget) replace(ctx context.Context, tx storage.Tx, id string, revision int64) (string, string, error) {
	card, err := t.s.universes.ReplaceTx(ctx, tx, id, revision, *t.item.universe)
	if err != nil {
		return "", "", err
	}
	return card.ID, card.Name, nil
}

// --- character adapter ---

type characterTarget struct {
	s    *Service
	item preparedItem
}

func (t *characterTarget) kind() string { return kindCharacter }

func (t *characterTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, bool, error) {
	sheet, err := t.s.characters.GetByNameTx(ctx, tx, t.item.character.Input.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, false, err
	}
	in := t.item.character.Input
	same := sheet.Fingerprint == t.item.character.Fingerprint
	upgrade := identity.CanUpgrade(in.CreatedBy, in.Version, sheet.CreatedBy, sheet.Version)
	return sheet.ID, sheet.Revision, sheet.Name, true, same, upgrade, nil
}

func (t *characterTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	sheets, err := t.s.characters.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(sheets))
	for _, sheet := range sheets {
		taken[sheet.Name] = true
	}
	name := t.item.character.Input.Name
	code := identity.CodeOf(name)
	if len(code) > 3 {
		code = code[:3]
	}
	if len(code) < 3 {
		code = identity.Prefix(t.s.now())
	}
	return identity.Allocate(code, identity.DisplayName(name), func(candidate string) bool { return taken[candidate] })
}

func (t *characterTarget) create(ctx context.Context, tx storage.Tx, name string) (string, string, error) {
	prepared := *t.item.character
	prepared.Input.Name = name
	sheet, err := t.s.characters.CreateNamedTx(ctx, tx, prepared)
	if err != nil {
		return "", "", err
	}
	return sheet.ID, sheet.Name, nil
}

func (t *characterTarget) replace(ctx context.Context, tx storage.Tx, id string, revision int64) (string, string, error) {
	sheet, err := t.s.characters.ReplaceTx(ctx, tx, id, revision, *t.item.character)
	if err != nil {
		return "", "", err
	}
	return sheet.ID, sheet.Name, nil
}

// --- promptbook adapter ---

type promptbookTarget struct {
	s    *Service
	item preparedItem
}

func (t *promptbookTarget) kind() string { return kindPromptbook }

func (t *promptbookTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, bool, error) {
	entry, err := t.s.promptbook.GetByNameTx(ctx, tx, t.item.prompt.Input.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, false, err
	}
	in := t.item.prompt.Input
	same := entry.Fingerprint == t.item.prompt.Fingerprint
	upgrade := identity.CanUpgrade(in.CreatedBy, in.Version, entry.CreatedBy, entry.Version)
	return entry.ID, entry.Revision, entry.Name, true, same, upgrade, nil
}

func (t *promptbookTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	entries, err := t.s.promptbook.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(entries))
	for _, entry := range entries {
		taken[entry.Name] = true
	}
	name := t.item.prompt.Input.Name
	code := identity.CodeOf(name)
	if len(code) > 3 {
		code = code[:3]
	}
	if len(code) < 3 {
		code = identity.Prefix(t.s.now())
	}
	return identity.Allocate(code, identity.DisplayName(name), func(candidate string) bool { return taken[candidate] })
}

func (t *promptbookTarget) create(ctx context.Context, tx storage.Tx, name string) (string, string, error) {
	prepared := *t.item.prompt
	prepared.Input.Name = name
	entry, err := t.s.promptbook.CreateNamedTx(ctx, tx, prepared)
	if err != nil {
		return "", "", err
	}
	return entry.ID, entry.Name, nil
}

func (t *promptbookTarget) replace(ctx context.Context, tx storage.Tx, id string, revision int64) (string, string, error) {
	entry, err := t.s.promptbook.ReplaceTx(ctx, tx, id, revision, *t.item.prompt)
	if err != nil {
		return "", "", err
	}
	return entry.ID, entry.Name, nil
}

// --- lorebook adapter ---

type lorebookTarget struct {
	s    *Service
	item preparedItem
}

func (t *lorebookTarget) kind() string { return kindLorebook }

func (t *lorebookTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, bool, error) {
	book, err := t.s.lorebooks.GetBookByNameTx(ctx, tx, t.item.lorebook.Item.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, false, err
	}
	existingFP, err := t.s.lorebooks.FingerprintExisting(ctx, tx, book)
	if err != nil {
		return "", 0, "", false, false, false, err
	}
	item := t.item.lorebook.Item
	same := existingFP == t.item.lorebook.Fingerprint
	upgrade := identity.CanUpgrade(item.CreatedBy, item.Version, book.CreatedBy, book.Version)
	return book.ID, book.Revision, book.Name, true, same, upgrade, nil
}

func (t *lorebookTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	books, err := t.s.lorebooks.ListBooksTx(ctx, tx)
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(books))
	for _, book := range books {
		taken[book.Name] = true
	}
	name := t.item.lorebook.Item.Name
	code := identity.CodeOf(name)
	if len(code) > 3 {
		code = code[:3]
	}
	if len(code) < 3 {
		code = identity.Prefix(t.s.now())
	}
	return identity.Allocate(code, identity.DisplayName(name), func(candidate string) bool { return taken[candidate] })
}

func (t *lorebookTarget) create(ctx context.Context, tx storage.Tx, name string) (string, string, error) {
	item := t.item.lorebook.Item
	item.Name = name
	book, _, err := t.s.lorebooks.CreateBookWithEntriesTx(ctx, tx, item)
	if err != nil {
		return "", "", err
	}
	return book.ID, book.Name, nil
}

func (t *lorebookTarget) replace(ctx context.Context, tx storage.Tx, id string, revision int64) (string, string, error) {
	book, _, err := t.s.lorebooks.ReplaceBookWithEntriesTx(ctx, tx, id, revision, t.item.lorebook.Item)
	if err != nil {
		return "", "", err
	}
	return book.ID, book.Name, nil
}

// --- JSON bundle import/export ---

func (s *Service) prepareBundleItem(kind string, index int, raw json.RawMessage) (preparedItem, error) {
	item := preparedItem{kind: kind, index: index}
	switch kind {
	case kindUniverse:
		var in universe.CardInput
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		prepared, err := s.universes.PrepareImport(in)
		if err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		item.universe = &prepared
	case kindCharacter:
		var in character.SheetInput
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		prepared, err := s.characters.PrepareImport(in)
		if err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		item.character = &prepared
	case kindPromptbook:
		var in promptbook.Input
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		prepared, err := s.promptbook.PrepareImport(in)
		if err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		item.prompt = &prepared
	case kindLorebook:
		var in lorebook.BundleItem
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		prepared, err := s.lorebooks.PrepareBundleItem(in)
		if err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		item.lorebook = &prepared
	default:
		return preparedItem{}, validateKind(kind)
	}
	return item, nil
}

// ImportBundle validates every bundle item before any write and applies the
// whole bundle in one transaction using the shared import decision contract.
func (s *Service) ImportBundle(ctx context.Context, b bundle.JSONBundle, mode library.Mode) (ImportResult, error) {
	if err := bundle.Validate(b, ""); err != nil {
		return ImportResult{}, err
	}
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return ImportResult{}, err
	}
	items := make([]preparedItem, len(b.Items))
	for i, raw := range b.Items {
		item, err := s.prepareBundleItem(b.Kind, i, raw)
		if err != nil {
			return ImportResult{}, err
		}
		items[i] = item
	}
	return s.runImport(ctx, items, mode)
}

// exportEntityItem builds the portable entity JSON item and name for kind/id.
func (s *Service) exportEntityItem(ctx context.Context, kind, id string) (any, string, error) {
	if err := validateKind(kind); err != nil {
		return nil, "", err
	}
	switch kind {
	case kindUniverse:
		card, err := s.universes.Get(ctx, id)
		if err != nil {
			return nil, "", err
		}
		return universe.CardInput{
			Name: card.Name, CreatedDate: card.CreatedDate, CreatedBy: card.CreatedBy,
			Version: card.Version, Tags: card.Tags, Data: card.Data,
		}, card.Name, nil
	case kindCharacter:
		sheet, err := s.characters.Get(ctx, id)
		if err != nil {
			return nil, "", err
		}
		return character.SheetInput{
			Name: sheet.Name, CreatedDate: sheet.CreatedDate, CreatedBy: sheet.CreatedBy,
			Version: sheet.Version, Tags: sheet.Tags, Persona: sheet.Persona, Data: sheet.Data,
		}, sheet.Name, nil
	case kindPromptbook:
		entry, err := s.promptbook.Get(ctx, id)
		if err != nil {
			return nil, "", err
		}
		return promptbook.Input{
			Name: entry.Name, Placement: entry.Placement, Text: entry.Text, Scope: entry.Scope,
			CreatedBy: entry.CreatedBy, Version: entry.Version, Tags: entry.Tags,
		}, entry.Name, nil
	case kindLorebook:
		book, err := s.lorebooks.GetBook(ctx, id)
		if err != nil {
			return nil, "", err
		}
		records, err := s.lorebooks.ListEntries(ctx, book.ID)
		if err != nil {
			return nil, "", err
		}
		entries := make([]lorebook.EntryInput, len(records))
		for i, record := range records {
			pos := record.Position
			entries[i] = lorebook.EntryInput{Key: record.Key, Position: &pos, Spec: record.Spec}
		}
		return lorebook.BundleItem{
			Name: book.Name, CreatedBy: book.CreatedBy, Version: book.Version, Tags: book.Tags, Entries: entries,
		}, book.Name, nil
	}
	return nil, "", validateKind(kind)
}

// ExportJSON exports one entity as a JSON bundle.
func (s *Service) ExportJSON(ctx context.Context, kind, id string) (bundle.JSONBundle, error) {
	item, _, err := s.exportEntityItem(ctx, kind, id)
	if err != nil {
		return bundle.JSONBundle{}, err
	}
	raw, err := marshalImportItem(item)
	if err != nil {
		return bundle.JSONBundle{}, err
	}
	return bundle.EncodeJSON(kind, []json.RawMessage{raw})
}
