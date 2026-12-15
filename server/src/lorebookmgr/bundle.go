package lorebookmgr

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/storage"
)

// BookBundle is the shareable JSON shape of one user lorebook: identity
// metadata plus the entry map. Chat/universe books stay entity-owned and are
// never exported this way.
type BookBundle struct {
	Name      string                    `json:"name"`
	Note      string                    `json:"note,omitempty"`
	CreatedBy string                    `json:"created_by,omitempty"`
	Version   string                    `json:"version,omitempty"`
	Entries   map[string]lorebooks.Spec `json:"entries"`
}

func (b BookBundle) fingerprint() (string, error) {
	type content struct {
		Note      string
		CreatedBy string
		Version   string
		Entries   map[string]lorebooks.Spec
	}
	return identity.Fingerprint(content{b.Note, b.CreatedBy, b.Version, b.Entries})
}

// ExportBook returns one user book as a bundle.
func (m *Manager) ExportBook(ctx context.Context, name string) (BookBundle, error) {
	detail, err := m.Book(ctx, Target{Type: TypeUser, ID: name})
	if err != nil {
		return BookBundle{}, err
	}
	rec, err := m.store.GetLorebookBook(ctx, string(TypeUser), detail.ID)
	if err != nil {
		return BookBundle{}, err
	}
	return BookBundle{
		Name: detail.ID, Note: rec.Note, CreatedBy: rec.CreatedBy,
		Version: rec.Version, Entries: detail.Entries,
	}, nil
}

// ImportBook applies the shared promptbook rules to one user book: identical
// content is a duplicate, same creator + higher version updates in place,
// otherwise skip/overwrite/copy (copy allocates the next identity slot).
func (m *Manager) ImportBook(ctx context.Context, bundle BookBundle, mode library.Mode) (BookBundle, library.Action, error) {
	name := strings.TrimSpace(bundle.Name)
	if name == "" {
		return BookBundle{}, "", fmt.Errorf("%w: lorebook name is required", apperr.ErrValidation)
	}
	resolved, err := m.canonicalBookName(ctx, name)
	if err != nil {
		return BookBundle{}, "", err
	}
	existing, exists, err := m.userBookBundle(ctx, resolved)
	if err != nil {
		return BookBundle{}, "", err
	}
	same := false
	if exists {
		a, err := existing.fingerprint()
		if err != nil {
			return BookBundle{}, "", err
		}
		b, err := bundle.fingerprint()
		if err != nil {
			return BookBundle{}, "", err
		}
		same = a == b
	}
	upgrade := exists &&
		identity.CanUpgrade(bundle.CreatedBy, bundle.Version, existing.CreatedBy, existing.Version)
	decision, err := library.Resolve(exists, same, upgrade, mode, func() (string, error) {
		return identity.Allocate(identity.Prefix(m.nowTime()),
			identity.DisplayName(resolved), m.bookNameTaken(ctx))
	})
	if err != nil {
		return BookBundle{}, "", err
	}
	switch decision.Action {
	case library.ActionDuplicate, library.ActionSkipped:
		return existing, decision.Action, nil
	}
	target := resolved
	if decision.Action == library.ActionRenamed {
		target = decision.Name
	}
	if _, err := m.PutBook(ctx, Target{Type: TypeUser, ID: target}, bundle.Entries, ""); err != nil {
		return BookBundle{}, "", err
	}
	if _, err := m.store.PutLorebookBook(ctx, storage.LorebookBookRecord{
		Scope: string(TypeUser), Name: target, Note: bundle.Note,
		CreatedBy: bundle.CreatedBy, Version: bundle.Version,
	}); err != nil {
		return BookBundle{}, "", err
	}
	bundle.Name = target
	return bundle, decision.Action, nil
}

// userBookBundle loads one user book with its stored metadata.
func (m *Manager) userBookBundle(ctx context.Context, name string) (BookBundle, bool, error) {
	detail, err := m.Book(ctx, Target{Type: TypeUser, ID: name})
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return BookBundle{}, false, nil
		}
		return BookBundle{}, false, err
	}
	rec, err := m.store.GetLorebookBook(ctx, string(TypeUser), detail.ID)
	if err != nil {
		return BookBundle{}, false, err
	}
	return BookBundle{
		Name: detail.ID, Note: rec.Note, CreatedBy: rec.CreatedBy,
		Version: rec.Version, Entries: detail.Entries,
	}, true, nil
}

// bookNameTaken reports whether a canonical user book name is used.
func (m *Manager) bookNameTaken(ctx context.Context) func(string) bool {
	recs, _ := m.store.ListLorebookBooks(ctx, string(TypeUser))
	taken := make(map[string]bool, len(recs))
	for _, rec := range recs {
		taken[rec.Name] = true
	}
	return func(candidate string) bool { return taken[candidate] }
}
