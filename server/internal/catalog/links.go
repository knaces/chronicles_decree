package catalog

import (
	"bytes"
	"context"
	"encoding/json"
	"net/url"
	"path"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/sillytavern"
	"chronicles-decree/server/internal/webfetch"
)

// Import from a link: a direct address of a card file. What it answers is
// untrusted and takes the way of an uploaded file. Nothing is fetched unless
// the user asks: on import, on a check, and on an update.

const (
	maxLinkLength = 2000
	maxLinkBytes  = bundle.MaxArchiveBytes
)

// linkSource is the source of a link, without its fragment.
func linkSource(raw string) (Source, *url.URL, error) {
	u, err := webfetch.ParseURL(raw)
	if err != nil {
		return Source{}, nil, apperr.Validation("This address cannot be read: "+err.Error(), "url")
	}
	u.Fragment, u.RawFragment = "", ""
	link := u.String()
	if len(link) > maxLinkLength {
		return Source{}, nil, apperr.Validation("This address cannot be read: it is too long", "url")
	}
	return Source{Origin: OriginLink, Name: link}, u, nil
}

// ImportLink downloads a card file and imports it like an uploaded one.
func (s *Service) ImportLink(ctx context.Context, rawURL string, mode library.Mode) (SillyTavernImportResult, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return SillyTavernImportResult{}, err
	}
	items, warnings, err := s.readLinkItems(ctx, rawURL)
	if err != nil {
		return SillyTavernImportResult{}, err
	}
	return s.importForeign(ctx, items, warnings, mode)
}

// readLinkItems downloads a link and prepares what it holds. The bytes decide
// what the file is, not its name or content type.
func (s *Service) readLinkItems(ctx context.Context, rawURL string) ([]preparedItem, []string, error) {
	src, u, err := linkSource(rawURL)
	if err != nil {
		return nil, nil, err
	}
	raw, err := s.readLink(ctx, src.Name, maxLinkBytes)
	if err != nil {
		return nil, nil, err
	}
	if bundle.IsArchive(raw) {
		archive, err := s.readArchive(raw, bundle.DefaultLimits())
		if err != nil {
			return nil, nil, err
		}
		if !hasSource(archive.Kind) {
			return nil, nil, notACard(archive.Kind)
		}
		item, err := s.prepareArchiveItem(archive, src)
		return []preparedItem{item}, nil, err
	}
	text := bytes.TrimSpace(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf")))
	if bytes.HasPrefix(text, []byte("<")) {
		return nil, nil, apperr.Validation("This link leads to a web page, not to a card file. Use the address of the download itself.", "url")
	}
	if own, err := ownBundle(text); err != nil {
		return nil, nil, err
	} else if own != nil {
		if !hasSource(own.Kind) {
			return nil, nil, notACard(own.Kind)
		}
		items, err := s.prepareBundleItems(*own, src)
		return items, nil, err
	}
	name, _, _ := strings.Cut(path.Base(u.Path), ".")
	if json.Valid(text) { // without a byte order mark
		raw = text
	}
	parsed, items, err := s.prepareSillyTavern(raw, sillytavern.Options{NameHint: name}, src)
	return items, parsed.Warnings, err
}

func notACard(kind string) error {
	return apperr.Validation("This link does not lead to a card, lorebook or promptbook entry.", "kind "+kind)
}

// ownBundle decodes a bundle of this app, also one written with comments; nil
// for any other file.
func ownBundle(raw []byte) (*bundle.JSONBundle, error) {
	var head struct {
		Format json.RawMessage `json:"format"`
	}
	if json.Valid(raw) {
		if json.Unmarshal(raw, &head) != nil || string(head.Format) != `"`+bundle.JSONFormat+`"` {
			return nil, nil
		}
	} else if !bytes.HasPrefix(raw, []byte("{")) && !bytes.HasPrefix(raw, []byte("/")) {
		return nil, nil
	}
	b, err := bundle.DecodeFile(raw)
	if err != nil {
		return nil, err
	}
	return &b, nil
}

// linkedItem downloads the link of an entity again and returns what stands for
// it now, beside what came in from there.
func (s *Service) linkedItem(ctx context.Context, kind, id string) (next, original preparedItem, err error) {
	row, err := s.source(ctx, kind, id)
	if err != nil {
		return next, original, err
	}
	if row.Origin != OriginLink {
		return next, original, apperr.Conflict("This was not imported from a link.", nil)
	}
	if original, err = s.prepareBundleItem(kind, 0, json.RawMessage(row.original)); err != nil {
		return next, original, err
	}
	items, _, err := s.readLinkItems(ctx, row.Name)
	if err != nil {
		return next, original, err
	}
	var same []preparedItem
	for _, item := range items {
		if item.kind == kind {
			same = append(same, item)
		}
	}
	if len(same) > 1 {
		named := same[:0]
		for _, item := range same {
			if item.display() == original.display() {
				named = append(named, item)
			}
		}
		same = named
	}
	if len(same) != 1 {
		return next, original, apperr.Conflict("The file behind the link no longer holds this entry.", nil)
	}
	return same[0], original, nil
}

// CheckLink reports in Newer whether the file behind the link of an entity has
// other content than the one that came in. It changes nothing.
func (s *Service) CheckLink(ctx context.Context, kind, id string) (EntitySource, error) {
	next, original, err := s.linkedItem(ctx, kind, id)
	if err != nil {
		return EntitySource{}, err
	}
	was, err := s.contentFingerprint(original)
	if err != nil {
		return EntitySource{}, err
	}
	now, err := s.contentFingerprint(next)
	if err != nil {
		return EntitySource{}, err
	}
	out, err := s.Source(ctx, kind, id)
	out.Newer = was != now
	return out, err
}

// UpdateFromLink replaces the content of an entity with the file behind its
// link as it is now. Its id, date and gallery stay.
func (s *Service) UpdateFromLink(ctx context.Context, kind, id string, expectedRevision int64) (EntitySource, error) {
	next, _, err := s.linkedItem(ctx, kind, id)
	if err != nil {
		return EntitySource{}, err
	}
	return s.replaceFromSource(ctx, next, next.source, id, expectedRevision)
}

// display is the name without its date code.
func (item preparedItem) display() string {
	switch item.kind {
	case kindUniverse:
		return item.universe.Display
	case kindCharacter:
		return item.character.Display
	case kindLorebook:
		return identity.DisplayName(item.lorebook.Item.Name)
	case kindPromptbook:
		return identity.DisplayName(item.prompt.Input.Name)
	}
	return ""
}

// contentFingerprint covers an item without its date code, which for a foreign
// card is only the day of its import.
func (s *Service) contentFingerprint(item preparedItem) (string, error) {
	switch item.kind {
	case kindUniverse:
		return s.universes.FingerprintAs(*item.universe, item.display())
	case kindCharacter:
		return s.characters.FingerprintAs(*item.character, item.display())
	case kindLorebook:
		return s.lorebooks.FingerprintAs(*item.lorebook, item.display())
	case kindPromptbook:
		return promptbook.FingerprintAs(*item.prompt, item.display())
	}
	return "", sourceKind(item.kind)
}
