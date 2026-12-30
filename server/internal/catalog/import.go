package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

type importTarget interface {
	kind() string
	findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, error)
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
	case kindQuickReply:
		return &quickReplyTarget{s: s, item: item}
	}
	return nil
}

// applyOne writes one item. filled reports that the library had the same entity
// without pictures and got only those.
func applyOne(ctx context.Context, s *Service, tx storage.Tx, target importTarget, item preparedItem, mode library.Mode) (result Result, filled bool, err error) {
	existingID, existingRev, existingName, exists, same, err := target.findExisting(ctx, tx)
	if err != nil {
		return Result{}, false, err
	}
	untouched, err := s.untouchedTx(ctx, tx, item, existingID)
	if err != nil {
		return Result{}, false, err
	}
	decision, err := library.Resolve(exists, same, untouched, mode, func() (string, error) {
		return target.copyCandidate(ctx, tx)
	})
	if err != nil {
		return Result{}, false, err
	}
	result = Result{Index: item.index, Action: decision.Action}
	imported := false
	switch decision.Action {
	case library.ActionAdded:
		id, name, err := target.create(ctx, tx, targetName(item))
		if err != nil {
			return Result{}, false, err
		}
		result.ID, result.Name, imported = id, name, true
	case library.ActionRenamed:
		id, name, err := target.create(ctx, tx, decision.Name)
		if err != nil {
			return Result{}, false, err
		}
		result.ID, result.Name, imported = id, name, true
	case library.ActionUpdated, library.ActionOverwritten:
		id, name, err := target.replace(ctx, tx, existingID, existingRev)
		if err != nil {
			return Result{}, false, err
		}
		result.ID, result.Name, imported = id, name, true
	case library.ActionSkipped, library.ActionDuplicate:
		result.ID, result.Name = existingID, existingName
	}
	replaced := decision.Action == library.ActionUpdated || decision.Action == library.ActionOverwritten
	duplicate := decision.Action == library.ActionDuplicate && s.assets != nil
	if (imported && !(replaced && item.assetsOnCreate) || duplicate) && len(item.assets) > 0 {
		if s.assets == nil {
			return Result{}, false, apperr.NotConfigured("asset-bearing archives require an entity media manager")
		}
		// Asset import runs inside the shared transaction so a failure rolls
		// the entity writes back before commit; the asset port uses only tx.
		// Only an asked-for overwrite takes the place of pictures: whether somebody
		// changed the gallery is not known, and a shipped card never does.
		onlyEmpty := decision.Action != library.ActionOverwritten || item.source.Origin == OriginShipped
		if filled, err = s.importAssetsTx(ctx, tx, item, result.ID, onlyEmpty); err != nil {
			return Result{}, false, err
		}
	}
	return result, filled && duplicate, nil
}

func (s *Service) runImport(ctx context.Context, items []preparedItem, mode library.Mode) (ImportResult, error) {
	if len(items) == 0 {
		return ImportResult{Tally: library.Tally{}, Results: []Result{}, Unresolved: []string{}}, nil
	}
	var (
		results    []Result
		tally      library.Tally
		unresolved []string
	)
	err := s.db.Write(ctx, func(tx storage.Tx) error {
		results = make([]Result, 0, len(items))
		unresolved = []string{}
		for _, item := range items {
			if item.kind == kindConnection {
				outcome, err := s.providers.ImportTx(ctx, tx, *item.conn, mode)
				if err != nil {
					return err
				}
				results = append(results, Result{Index: item.index, Action: outcome.Action, Name: outcome.Name, ID: outcome.ID})
				unresolved = append(unresolved, outcome.Unresolved...)
				tally.Add(outcome.Action)
				continue
			}
			target := s.targetFor(item)
			if target == nil {
				return apperr.Validation("invalid bundle kind", item.kind)
			}
			result, filled, err := applyOne(ctx, s, tx, target, item, mode)
			if err != nil {
				return err
			}
			if item.quick != nil && item.quick.dropped != "" {
				unresolved = append(unresolved, item.quick.dropped)
			}
			if err := s.markImportedTx(ctx, tx, item, result); err != nil {
				return err
			}
			if filled { // the text was known, its pictures are new
				result.Action, result.filled = library.ActionUpdated, true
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
	return ImportResult{Tally: tally, Results: results, Unresolved: unresolved}, nil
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
	case kindQuickReply:
		s.quickReplies.PublishChange(id)
	case kindConnection:
		s.providers.PublishChange(id)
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
	case kindQuickReply:
		return item.quick.Name
	}
	return ""
}

// --- existing-entity matching ---

// existingEntity is one stored entity an incoming item may collide with.
type existingEntity struct {
	id, name, createdBy string
	revision, createdAt int64
	// matches compares the incoming content under this entity's name.
	matches func() (bool, error)
}

// found returns the findExisting tuple for a collision.
func (e existingEntity) found(same bool) (string, int64, string, bool, bool, error) {
	return e.id, e.revision, e.name, true, same, nil
}

// pickByDisplay resolves a plain incoming name against stored entities with the
// same display name: the exact canonical name first, then identical content,
// then the same creator, then the oldest. An entity by a different known
// creator is a namesake and matches only on the exact canonical name.
func pickByDisplay(all []existingEntity, canonical, createdBy string) (string, int64, string, bool, bool, error) {
	for _, entity := range all {
		if entity.name == canonical {
			same, err := entity.matches()
			if err != nil {
				return "", 0, "", false, false, err
			}
			return entity.found(same)
		}
	}
	display := identity.DisplayName(canonical)
	creator := strings.TrimSpace(createdBy)
	var best *existingEntity
	bestOwn := false
	for i := range all {
		entity := &all[i]
		if identity.DisplayName(entity.name) != display {
			continue
		}
		same, err := entity.matches()
		if err != nil {
			return "", 0, "", false, false, err
		}
		if same {
			return entity.found(true)
		}
		stored := strings.TrimSpace(entity.createdBy)
		own := creator != "" && stored == creator
		if creator != "" && stored != "" && !own {
			continue
		}
		if best == nil || (own && !bestOwn) || (own == bestOwn && entity.createdAt < best.createdAt) {
			best, bestOwn = entity, own
		}
	}
	if best == nil {
		return "", 0, "", false, false, nil
	}
	return best.found(false)
}

func sameFingerprint(stored string, incoming func() (string, error)) func() (bool, error) {
	return func() (bool, error) {
		fp, err := incoming()
		return fp == stored, err
	}
}

// --- universe adapter ---

type universeTarget struct {
	s    *Service
	item preparedItem
}

func (t *universeTarget) kind() string { return kindUniverse }

func (t *universeTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, error) {
	if t.item.plain {
		cards, err := t.s.universes.ListTx(ctx, tx)
		if err != nil {
			return "", 0, "", false, false, err
		}
		all := make([]existingEntity, len(cards))
		for i, card := range cards {
			all[i] = existingEntity{
				id: card.ID, name: card.Name, createdBy: card.CreatedBy,
				revision: card.Revision, createdAt: card.CreatedAt,
				matches: sameFingerprint(card.Fingerprint, func() (string, error) {
					return t.s.universes.FingerprintAs(*t.item.universe, card.Name)
				}),
			}
		}
		in := t.item.universe.Input
		return pickByDisplay(all, in.Name, in.CreatedBy)
	}
	card, err := t.s.universes.GetByNameTx(ctx, tx, t.item.universe.Input.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, err
	}
	same := card.Fingerprint == t.item.universe.Fingerprint
	return card.ID, card.Revision, card.Name, true, same, nil
}

// freeCopyName is the first free name for a copy of name, under the date code
// name already has.
func (s *Service) freeCopyName(name string, taken func(string) bool) (string, error) {
	code := identity.CodeOf(name)
	if len(code) > 3 {
		code = code[:3]
	}
	if len(code) < 3 {
		code = identity.Prefix(s.now())
	}
	return identity.Allocate(code, identity.DisplayName(name), taken)
}

func (t *universeTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	cards, err := t.s.universes.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	return t.s.freeCopyName(t.item.universe.Input.Name, func(candidate string) bool {
		return slices.ContainsFunc(cards, func(card universe.Card) bool { return card.Name == candidate })
	})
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

func (t *characterTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, error) {
	if t.item.reuseIdentical {
		sheets, err := t.s.characters.ListTx(ctx, tx)
		if err != nil {
			return "", 0, "", false, false, err
		}
		for _, sheet := range sheets {
			if sheet.DisplayName != t.item.character.Display {
				continue
			}
			fp, err := t.s.characters.FingerprintAs(*t.item.character, sheet.Name)
			if err != nil {
				return "", 0, "", false, false, err
			}
			if fp == sheet.Fingerprint {
				return sheet.ID, sheet.Revision, sheet.Name, true, true, nil
			}
		}
	}
	if t.item.plain {
		sheets, err := t.s.characters.ListTx(ctx, tx)
		if err != nil {
			return "", 0, "", false, false, err
		}
		all := make([]existingEntity, len(sheets))
		for i, sheet := range sheets {
			all[i] = existingEntity{
				id: sheet.ID, name: sheet.Name, createdBy: sheet.CreatedBy,
				revision: sheet.Revision, createdAt: sheet.CreatedAt,
				matches: sameFingerprint(sheet.Fingerprint, func() (string, error) {
					return t.s.characters.FingerprintAs(*t.item.character, sheet.Name)
				}),
			}
		}
		in := t.item.character.Input
		return pickByDisplay(all, in.Name, in.CreatedBy)
	}
	sheet, err := t.s.characters.GetByNameTx(ctx, tx, t.item.character.Input.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, err
	}
	same := sheet.Fingerprint == t.item.character.Fingerprint
	return sheet.ID, sheet.Revision, sheet.Name, true, same, nil
}

func (t *characterTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	sheets, err := t.s.characters.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	return t.s.freeCopyName(t.item.character.Input.Name, func(candidate string) bool {
		return slices.ContainsFunc(sheets, func(sheet character.Sheet) bool { return sheet.Name == candidate })
	})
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

func (t *promptbookTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, error) {
	if t.item.plain {
		entries, err := t.s.promptbook.ListTx(ctx, tx)
		if err != nil {
			return "", 0, "", false, false, err
		}
		all := make([]existingEntity, len(entries))
		for i, entry := range entries {
			all[i] = existingEntity{
				id: entry.ID, name: entry.Name, createdBy: entry.CreatedBy,
				revision: entry.Revision, createdAt: entry.CreatedAt,
				matches: sameFingerprint(entry.Fingerprint, func() (string, error) {
					in := t.item.prompt.Input
					in.Name = entry.Name
					prepared, err := t.s.promptbook.PrepareImport(in)
					return prepared.Fingerprint, err
				}),
			}
		}
		in := t.item.prompt.Input
		return pickByDisplay(all, in.Name, in.CreatedBy)
	}
	entry, err := t.s.promptbook.GetByNameTx(ctx, tx, t.item.prompt.Input.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, err
	}
	same := entry.Fingerprint == t.item.prompt.Fingerprint
	return entry.ID, entry.Revision, entry.Name, true, same, nil
}

func (t *promptbookTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	entries, err := t.s.promptbook.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	return t.s.freeCopyName(t.item.prompt.Input.Name, func(candidate string) bool {
		return slices.ContainsFunc(entries, func(entry promptbook.Entry) bool { return entry.Name == candidate })
	})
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

func (t *lorebookTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, error) {
	if t.item.plain {
		books, err := t.s.lorebooks.ListBooksTx(ctx, tx)
		if err != nil {
			return "", 0, "", false, false, err
		}
		all := make([]existingEntity, len(books))
		for i, book := range books {
			all[i] = existingEntity{
				id: book.ID, name: book.Name, createdBy: book.CreatedBy,
				revision: book.Revision, createdAt: book.CreatedAt,
				matches: func() (bool, error) {
					stored, err := t.s.lorebooks.FingerprintExisting(ctx, tx, book)
					if err != nil {
						return false, err
					}
					return sameFingerprint(stored, func() (string, error) {
						return t.s.lorebooks.FingerprintAs(*t.item.lorebook, book.Name)
					})()
				},
			}
		}
		in := t.item.lorebook.Item
		return pickByDisplay(all, in.Name, in.CreatedBy)
	}
	book, err := t.s.lorebooks.GetBookByNameTx(ctx, tx, t.item.lorebook.Item.Name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", 0, "", false, false, nil
	}
	if err != nil {
		return "", 0, "", false, false, err
	}
	existingFP, err := t.s.lorebooks.FingerprintExisting(ctx, tx, book)
	if err != nil {
		return "", 0, "", false, false, err
	}
	same := existingFP == t.item.lorebook.Fingerprint
	return book.ID, book.Revision, book.Name, true, same, nil
}

func (t *lorebookTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	books, err := t.s.lorebooks.ListBooksTx(ctx, tx)
	if err != nil {
		return "", err
	}
	return t.s.freeCopyName(t.item.lorebook.Item.Name, func(candidate string) bool {
		return slices.ContainsFunc(books, func(book lorebook.Book) bool { return book.Name == candidate })
	})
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

// --- quick reply adapter ---

type quickReplyTarget struct {
	s    *Service
	item preparedItem
}

func (t *quickReplyTarget) kind() string { return kindQuickReply }

// freeShortcut blanks a shortcut held by an entry other than excludeID.
func (t *quickReplyTarget) freeShortcut(ctx context.Context, tx storage.Tx, excludeID string) error {
	shortcut := t.item.quick.Shortcut
	owner, err := t.s.quickReplies.ShortcutOwnerTx(ctx, tx, shortcut, excludeID)
	if err != nil || owner == "" {
		return err
	}
	t.item.quick.Shortcut = ""
	t.item.quick.dropped = fmt.Sprintf("shortcut %q is already used by %q", shortcut, owner)
	return nil
}

func (t *quickReplyTarget) findExisting(ctx context.Context, tx storage.Tx) (string, int64, string, bool, bool, error) {
	entries, err := t.s.quickReplies.ListTx(ctx, tx)
	if err != nil {
		return "", 0, "", false, false, err
	}
	in := t.item.quick.Input
	all := make([]existingEntity, len(entries))
	for i, entry := range entries {
		all[i] = existingEntity{
			id: entry.ID, name: entry.Name, createdBy: entry.CreatedBy,
			revision: entry.Revision, createdAt: entry.CreatedAt,
			matches: func() (bool, error) {
				want := in
				if entry.Shortcut == "" {
					owner, err := t.s.quickReplies.ShortcutOwnerTx(ctx, tx, want.Shortcut, entry.ID)
					if err != nil {
						return false, err
					}
					if owner != "" {
						want.Shortcut = ""
					}
				}
				return entry.SameContent(want), nil
			},
		}
	}
	if t.item.plain {
		return pickByDisplay(all, in.Name, in.CreatedBy)
	}
	for _, entity := range all {
		if entity.name == in.Name {
			same, err := entity.matches()
			if err != nil {
				return "", 0, "", false, false, err
			}
			return entity.found(same)
		}
	}
	return "", 0, "", false, false, nil
}

func (t *quickReplyTarget) copyCandidate(ctx context.Context, tx storage.Tx) (string, error) {
	entries, err := t.s.quickReplies.ListTx(ctx, tx)
	if err != nil {
		return "", err
	}
	return t.s.freeCopyName(t.item.quick.Name, func(candidate string) bool {
		return slices.ContainsFunc(entries, func(entry quickreply.QuickReply) bool { return entry.Name == candidate })
	})
}

func (t *quickReplyTarget) create(ctx context.Context, tx storage.Tx, name string) (string, string, error) {
	if err := t.freeShortcut(ctx, tx, ""); err != nil {
		return "", "", err
	}
	in := t.item.quick.Input
	in.Name = name
	entry, err := t.s.quickReplies.CreateNamedTx(ctx, tx, in)
	if err != nil {
		return "", "", err
	}
	return entry.ID, entry.Name, nil
}

func (t *quickReplyTarget) replace(ctx context.Context, tx storage.Tx, id string, revision int64) (string, string, error) {
	if err := t.freeShortcut(ctx, tx, id); err != nil {
		return "", "", err
	}
	entry, err := t.s.quickReplies.UpdateTx(ctx, tx, id, revision, t.item.quick.Input)
	if err != nil {
		return "", "", err
	}
	return entry.ID, entry.Name, nil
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
		item.plain = plainName(in.Name, in.CreatedDate)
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
		item.plain = plainName(in.Name, in.CreatedDate)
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
		item.plain = plainName(in.Name, "")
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
		item.plain = plainName(in.Name, "")
	case kindQuickReply:
		if s.quickReplies == nil {
			return preparedItem{}, apperr.NotConfigured("quick replies are not available")
		}
		var in quickreply.Input
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		prepared, err := s.quickReplies.PrepareImport(in)
		if err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		item.quick = &preparedQuick{Input: prepared}
		item.plain = plainName(in.Name, "")
	case kindConnection:
		if s.providers == nil {
			return preparedItem{}, apperr.NotConfigured("connections are not available")
		}
		var in provider.PortableConnection
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		prepared, err := s.providers.PrepareImport(context.Background(), in)
		if err != nil {
			return preparedItem{}, importItemError(index, err)
		}
		item.conn = &prepared
	default:
		return preparedItem{}, validateKind(kind)
	}
	return item, nil
}

// ImportBundle validates every bundle item before any write and applies the
// whole bundle in one transaction using the shared import decision contract.
func (s *Service) ImportBundle(ctx context.Context, b bundle.JSONBundle, mode library.Mode, src Source) (ImportResult, error) {
	if err := bundle.Validate(b, ""); err != nil {
		return ImportResult{}, err
	}
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return ImportResult{}, err
	}
	items, err := s.prepareBundleItems(b, src)
	if err != nil {
		return ImportResult{}, err
	}
	return s.runImport(ctx, items, mode)
}

// ImportConnection imports one connection. ownKey says that the stored secret it
// names came with the same file.
func (s *Service) ImportConnection(ctx context.Context, in provider.PortableConnection, mode library.Mode, ownKey bool) (ImportResult, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return ImportResult{}, err
	}
	if s.providers == nil {
		return ImportResult{}, apperr.NotConfigured("connections are not available")
	}
	prepared, err := s.providers.PrepareImport(ctx, in)
	if err != nil {
		return ImportResult{}, err
	}
	if ownKey {
		prepared = prepared.WithOwnKey()
	}
	return s.runImport(ctx, []preparedItem{{kind: kindConnection, conn: &prepared}}, mode)
}

func (s *Service) prepareBundleItems(b bundle.JSONBundle, src Source) ([]preparedItem, error) {
	items := make([]preparedItem, len(b.Items))
	for i, raw := range b.Items {
		item, err := s.prepareBundleItem(b.Kind, i, raw)
		if err != nil {
			return nil, err
		}
		item.source = src
		items[i] = item
	}
	return items, nil
}

// exportEntityItem builds the portable entity JSON item and name for kind/id.
func (s *Service) exportEntityItem(ctx context.Context, kind, id string) (item any, name string, err error) {
	if err := validateKind(kind); err != nil {
		return nil, "", err
	}
	switch kind {
	case kindQuickReply:
		if s.quickReplies == nil {
			return nil, "", apperr.NotConfigured("quick replies are not available")
		}
		entry, err := s.quickReplies.Get(ctx, id)
		if err != nil {
			return nil, "", err
		}
		return entry.Portable(), entry.Name, nil
	case kindConnection:
		if s.providers == nil {
			return nil, "", apperr.NotConfigured("connections are not available")
		}
		conn, err := s.providers.ExportConnection(ctx, id)
		if err != nil {
			return nil, "", err
		}
		return conn, conn.Name, nil
	}
	err = s.db.Read(ctx, func(tx storage.Tx) (err error) {
		item, name, err = s.exportEntityItemTx(ctx, tx, kind, id)
		return err
	})
	return item, name, err
}

// exportEntityItemTx is exportEntityItem for the kinds that have a source.
func (s *Service) exportEntityItemTx(ctx context.Context, tx storage.Tx, kind, id string) (any, string, error) {
	switch kind {
	case kindUniverse:
		card, err := s.universes.GetTx(ctx, tx, id)
		if err != nil {
			return nil, "", err
		}
		return universe.CardInput{
			Name: card.Name, CreatedDate: card.CreatedDate, CreatedBy: card.CreatedBy,
			Version: card.Version, Tags: card.Tags, Data: card.Data,
		}, card.Name, nil
	case kindCharacter:
		sheet, err := s.characters.GetTx(ctx, tx, id)
		if err != nil {
			return nil, "", err
		}
		return character.SheetInput{
			Name: sheet.Name, CreatedDate: sheet.CreatedDate, CreatedBy: sheet.CreatedBy,
			Version: sheet.Version, Tags: sheet.Tags, Persona: sheet.Persona, Data: sheet.Data,
		}, sheet.Name, nil
	case kindPromptbook:
		entry, err := s.promptbook.GetTx(ctx, tx, id)
		if err != nil {
			return nil, "", err
		}
		return promptbook.Input{
			Name: entry.Name, Placement: entry.Placement, Text: entry.Text, Scope: entry.Scope,
			CreatedBy: entry.CreatedBy, Version: entry.Version, Tags: entry.Tags, Note: entry.Note,
		}, entry.Name, nil
	case kindLorebook:
		book, err := s.lorebooks.GetBookTx(ctx, tx, id)
		if err != nil {
			return nil, "", err
		}
		records, err := s.lorebooks.ListEntriesTx(ctx, tx, book.ID)
		if err != nil {
			return nil, "", err
		}
		entries := make([]lorebook.EntryInput, len(records))
		for i, record := range records {
			pos := record.Position
			entries[i] = lorebook.EntryInput{ID: record.ID, Key: record.Key, Position: &pos, Spec: record.Spec}
		}
		return lorebook.BundleItem{
			Name: book.Name, CreatedBy: book.CreatedBy, Version: book.Version, Tags: book.Tags, Note: book.Note, Entries: entries,
		}, book.Name, nil
	}
	return nil, "", sourceKind(kind)
}

// ExportJSON exports one entity as a JSON bundle with its shared filename.
func (s *Service) ExportJSON(ctx context.Context, kind, id string) (bundle.JSONBundle, string, error) {
	item, name, err := s.exportEntityItem(ctx, kind, id)
	if err != nil {
		return bundle.JSONBundle{}, "", err
	}
	raw, err := marshalImportItem(item)
	if err != nil {
		return bundle.JSONBundle{}, "", err
	}
	out, err := bundle.EncodeJSON(kind, []json.RawMessage{raw})
	return out, library.ShareName(kind, name, ".json"), err
}
