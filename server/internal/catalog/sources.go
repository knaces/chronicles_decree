package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"path"
	"strings"
	"unicode"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/storage"
)

// A source is where a library entity came from. It belongs to the library, not
// to the entity: no export, version or fingerprint carries it. The catalog is
// the only writer of entity_source; storage triggers drop rows with their
// entity.

// Origin is the kind of place an entity came from.
type Origin = string

const (
	OriginShipped  Origin = "shipped"
	OriginFile     Origin = "file"
	OriginUniverse Origin = "universe" // a character bundled with a universe
	OriginLink     Origin = "link"
)

// Source names the place an import reads from: the template, the file, the
// universe, or the link. The zero Source records nothing.
type Source struct {
	Origin Origin
	Name   string
}

const maxSourceName = 200

// FileSource is the source of an uploaded or shared file; without a name there
// is none.
func FileSource(name string) Source {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(path.Base(strings.ReplaceAll(name, `\`, "/")))
	if name == "" || name == "." || name == "/" {
		return Source{}
	}
	if runes := []rune(name); len(runes) > maxSourceName {
		name = string(runes[:maxSourceName])
	}
	return Source{Origin: OriginFile, Name: name}
}

// EntitySource is what the library knows about where an entity came from.
type EntitySource struct {
	// Origin is empty for an entity that was made here.
	Origin Origin `json:"origin"`
	Name   string `json:"name"`
	// BroughtAt is when its content last came from there.
	BroughtAt int64 `json:"brought_at,omitempty"`
	// Edited: the entity differs from what came in. Newer: the app ships
	// another version than the one that came in, or a check of the link found
	// one; nothing remembers that answer.
	Edited bool `json:"edited"`
	Newer  bool `json:"newer"`
	// Resettable: the content to go back to is there.
	Resettable bool `json:"resettable"`
}

// sourceRow is one stored source.
type sourceRow struct {
	Source
	// fingerprint is that of the entity right after its content came in.
	fingerprint string
	// original is the entity as it came in; empty for a shipped one, which goes
	// back to its template.
	original  string
	broughtAt int64
}

func hasSource(kind string) bool {
	switch kind {
	case kindUniverse, kindCharacter, kindLorebook, kindPromptbook:
		return true
	}
	return false
}

func sourceKind(kind string) error {
	if !hasSource(kind) {
		return apperr.Validation("invalid library kind", "kind must be universe|character|lorebook|promptbook")
	}
	return nil
}

func readSourceTx(ctx context.Context, tx storage.Tx, kind, id string) (sourceRow, error) {
	var row sourceRow
	err := tx.QueryRow(ctx, `SELECT origin, name, fingerprint, original_json, brought_at
		FROM entity_source WHERE kind = ? AND entity_id = ?`, kind, id,
	).Scan(&row.Origin, &row.Name, &row.fingerprint, &row.original, &row.broughtAt)
	if errors.Is(err, storage.ErrNoRows) {
		return sourceRow{}, nil
	}
	return row, err
}

// recordSourceTx notes that the entity as it is now came from src.
func (s *Service) recordSourceTx(ctx context.Context, tx storage.Tx, kind, id string, src Source) error {
	if src.Origin == "" || !hasSource(kind) {
		return nil
	}
	fingerprint, _, err := s.storedTx(ctx, tx, kind, id)
	if err != nil {
		return err
	}
	original := ""
	if src.Origin != OriginShipped {
		item, _, err := s.exportEntityItemTx(ctx, tx, kind, id)
		if err != nil {
			return err
		}
		raw, err := marshalImportItem(item)
		if err != nil {
			return err
		}
		original = string(raw)
	}
	_, err = tx.Exec(ctx, `INSERT OR REPLACE INTO entity_source
		(kind, entity_id, origin, name, fingerprint, original_json, brought_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		kind, id, src.Origin, src.Name, fingerprint, original, s.now().UnixMilli())
	return err
}

// storedTx returns the fingerprint and canonical name of a library entity.
func (s *Service) storedTx(ctx context.Context, tx storage.Tx, kind, id string) (fingerprint, name string, err error) {
	switch kind {
	case kindUniverse:
		card, err := s.universes.GetTx(ctx, tx, id)
		return card.Fingerprint, card.Name, err
	case kindCharacter:
		sheet, err := s.characters.GetTx(ctx, tx, id)
		return sheet.Fingerprint, sheet.Name, err
	case kindPromptbook:
		entry, err := s.promptbook.GetTx(ctx, tx, id)
		return entry.Fingerprint, entry.Name, err
	case kindLorebook:
		book, err := s.lorebooks.GetBookTx(ctx, tx, id)
		if err != nil {
			return "", "", err
		}
		fingerprint, err := s.lorebooks.FingerprintExisting(ctx, tx, book)
		return fingerprint, book.Name, err
	}
	return "", "", sourceKind(kind)
}

// untouchedTx reports whether an existing entity came from the same place as
// the incoming one and is still what came in, so replacing it loses no work of
// the user. Of anything else nobody knows that.
func (s *Service) untouchedTx(ctx context.Context, tx storage.Tx, item preparedItem, id string) (bool, error) {
	if item.source.Origin == "" || id == "" || !hasSource(item.kind) {
		return false, nil
	}
	row, err := readSourceTx(ctx, tx, item.kind, id)
	if err != nil || row.Source != item.source {
		return false, err
	}
	fingerprint, _, err := s.storedTx(ctx, tx, item.kind, id)
	return fingerprint == row.fingerprint, err
}

// template returns the shipped template a source names, if it still ships.
func (s *Service) template(kind string, src Source) (templateItem, bool) {
	if src.Origin == OriginShipped {
		for _, tpl := range s.templates {
			if tpl.kind == kind && tpl.name == src.Name {
				return tpl, true
			}
		}
	}
	return templateItem{}, false
}

// templateFingerprint is the fingerprint an entity called name has when its
// content is the template's. The entity keeps its own date code.
func (s *Service) templateFingerprint(tpl templateItem, name string) (string, error) {
	name = identity.Canonical(identity.CodeOf(name), tpl.display)
	switch tpl.kind {
	case kindUniverse:
		return s.universes.FingerprintAs(tpl.universe, name)
	case kindLorebook:
		return s.lorebooks.FingerprintAs(tpl.lorebook, name)
	}
	return s.characters.FingerprintAs(tpl.character, name)
}

// sourceTx compares an entity with what came in from its source.
func (s *Service) sourceTx(ctx context.Context, tx storage.Tx, kind, id string) (EntitySource, error) {
	stored, name, err := s.storedTx(ctx, tx, kind, id)
	if err != nil {
		return EntitySource{}, err
	}
	row, err := readSourceTx(ctx, tx, kind, id)
	if err != nil || row.Origin == "" {
		return EntitySource{}, err
	}
	out := EntitySource{
		Origin: row.Origin, Name: row.Name, BroughtAt: row.broughtAt,
		Edited: stored != row.fingerprint, Resettable: row.original != "",
	}
	if tpl, ok := s.template(kind, row.Source); ok {
		shipped, err := s.templateFingerprint(tpl, name)
		if err != nil {
			return EntitySource{}, err
		}
		out.Name, out.Resettable = tpl.display, true
		if stored == shipped {
			out.Edited = false
		} else {
			before, err := s.templateFingerprint(tpl.withFormerSurfaces(), name)
			if err != nil {
				return EntitySource{}, err
			}
			out.Newer = row.fingerprint != shipped && row.fingerprint != before
		}
	}
	return out, nil
}

// source reads the stored source of an entity that exists.
func (s *Service) source(ctx context.Context, kind, id string) (row sourceRow, err error) {
	if err := sourceKind(kind); err != nil {
		return row, err
	}
	err = s.db.Read(ctx, func(tx storage.Tx) (err error) {
		if _, _, err = s.storedTx(ctx, tx, kind, id); err == nil {
			row, err = readSourceTx(ctx, tx, kind, id)
		}
		return err
	})
	return row, err
}

// Source reports where a library entity came from.
func (s *Service) Source(ctx context.Context, kind, id string) (EntitySource, error) {
	if err := sourceKind(kind); err != nil {
		return EntitySource{}, err
	}
	var out EntitySource
	err := s.db.Read(ctx, func(tx storage.Tx) (err error) {
		out, err = s.sourceTx(ctx, tx, kind, id)
		return err
	})
	return out, err
}

// ResetToSource replaces the content of an entity with what came in, or for a
// shipped one with the template as it ships now. Its id, date and gallery stay.
func (s *Service) ResetToSource(ctx context.Context, kind, id string, expectedRevision int64) (EntitySource, error) {
	row, err := s.source(ctx, kind, id)
	if err != nil {
		return EntitySource{}, err
	}
	var item preparedItem
	if tpl, ok := s.template(kind, row.Source); ok {
		item = tpl.item(0)
	} else if row.original != "" {
		if item, err = s.prepareBundleItem(kind, 0, json.RawMessage(row.original)); err != nil {
			return EntitySource{}, err
		}
	} else {
		return EntitySource{}, apperr.Conflict("There is no original to go back to.", nil)
	}
	return s.replaceFromSource(ctx, item, row.Source, id, expectedRevision)
}

func (s *Service) replaceFromSource(ctx context.Context, item preparedItem, src Source, id string, expectedRevision int64) (EntitySource, error) {
	var out EntitySource
	err := s.db.Write(ctx, func(tx storage.Tx) error {
		if _, _, err := s.targetFor(item).replace(ctx, tx, id, expectedRevision); err != nil {
			return err
		}
		if err := s.recordSourceTx(ctx, tx, item.kind, id, src); err != nil {
			return err
		}
		var err error
		out, err = s.sourceTx(ctx, tx, item.kind, id)
		return err
	})
	if err != nil {
		return EntitySource{}, err
	}
	s.publishItem(item.kind, id)
	return out, nil
}
