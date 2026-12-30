package media

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// How much the media of a profile take, and the limit an administrator may set
// (server/docs/media-limit.md).

// Owner is what a file belongs to: a chat or the gallery of a card.
type Owner struct {
	// Kind is the folder of the store: images, audio, gallery/character or
	// gallery/universe.
	Kind string
	ID   string
}

// Usage is the bytes of a store by owner.
type Usage map[Owner]int64

// Total is the bytes of all owners.
func (u Usage) Total() int64 {
	var total int64
	for _, bytes := range u {
		total += bytes
	}
	return total
}

// OwnerSize is the space one owner takes.
type OwnerSize struct {
	Owner
	Bytes int64
}

// Largest lists the owners that take the most, at most n.
func (u Usage) Largest(n int) []OwnerSize {
	out := make([]OwnerSize, 0, len(u))
	for owner, bytes := range u {
		if bytes > 0 {
			out = append(out, OwnerSize{owner, bytes})
		}
	}
	slices.SortFunc(out, func(a, b OwnerSize) int {
		return cmp.Or(cmp.Compare(b.Bytes, a.Bytes), cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.ID, b.ID))
	})
	return out[:min(n, len(out))]
}

func ownerOf(rel string) Owner {
	kind, rest, _ := strings.Cut(rel, "/")
	if kind == "gallery" {
		sub, after, _ := strings.Cut(rest, "/")
		kind, rest = kind+"/"+sub, after
	}
	id, _, _ := strings.Cut(rest, "/")
	id, _, _ = strings.Cut(id, ".") // a character inside a card counts with the card
	return Owner{Kind: kind, ID: id}
}

// Measure counts the files below a media folder. A folder that does not exist
// holds nothing.
func Measure(ctx context.Context, root string) (Usage, error) {
	out := Usage{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err == nil {
			err = ctx.Err()
		}
		if err == nil && d.Type().IsRegular() {
			var info fs.FileInfo
			if info, err = d.Info(); err == nil {
				var rel string
				if rel, err = filepath.Rel(root, path); err == nil {
					out[ownerOf(filepath.ToSlash(rel))] += info.Size()
				}
			}
		}
		if errors.Is(err, fs.ErrNotExist) {
			return nil // deleted since the listing
		}
		return err
	})
	return out, err
}

// SetLimit sets where the store learns the most bytes it may hold; 0 is no
// limit. It is read again for every check, so a change counts at once.
func (s *Store) SetLimit(limit func(ctx context.Context) (int64, error)) { s.limit = limit }

// Usage returns a copy of what the store holds.
func (s *Store) Usage(ctx context.Context) (Usage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	used, err := s.usedLocked(ctx)
	out := make(Usage, len(used))
	for owner, bytes := range used {
		out[owner] = bytes
	}
	return out, err
}

func (s *Store) usedLocked(ctx context.Context) (Usage, error) {
	if s.used == nil {
		used, err := Measure(ctx, s.root)
		if err != nil {
			return nil, err
		}
		s.used = used
	}
	return s.used, nil
}

// Room refuses when the limit is reached. Ask it before paying for a file, and
// save that file with WriteAdmitted.
func (s *Store) Room(ctx context.Context) error { return s.Fits(ctx, 1, 0) }

// Fits refuses when add more bytes would pass the limit once freed bytes are
// gone.
func (s *Store) Fits(ctx context.Context, add, freed int64) error {
	if s == nil {
		return nil // saving says that there is no store
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fitsLocked(ctx, add, freed)
}

func (s *Store) fitsLocked(ctx context.Context, add, freed int64) error {
	if s.limit == nil {
		return nil
	}
	limit, err := s.limit(ctx)
	if err != nil || limit <= 0 {
		return err
	}
	used, err := s.usedLocked(ctx)
	if err != nil {
		return err
	}
	total := used.Total()
	if total-freed+add <= limit {
		return nil
	}
	message := fmt.Sprintf("The media limit of this profile is reached (%s of %s used).", sizeText(total), sizeText(limit))
	if total < limit {
		message = fmt.Sprintf("Not enough room for %s: this profile uses %s of its media limit of %s.", sizeText(add), sizeText(total), sizeText(limit))
	}
	return apperr.New(apperr.CodeMediaLimit, message+" Delete pictures or chats you no longer need, or ask an administrator for more.",
		map[string]any{"limit_bytes": limit, "used_bytes": total})
}

func sizeText(bytes int64) string {
	value, unit := float64(bytes)/(1<<10), "KB"
	for _, next := range []string{"MB", "GB"} {
		if value >= 1024 {
			value, unit = value/1024, next
		}
	}
	if value < 10 && value != float64(int64(value)) {
		return fmt.Sprintf("%.1f %s", value, unit)
	}
	return fmt.Sprintf("%.0f %s", value, unit)
}

// changedLocked notes that a file grew by delta bytes. A failed change may have
// left anything, so the next question counts again.
func (s *Store) changedLocked(rel string, delta int64, err error) {
	if err != nil {
		s.used = nil
	}
	if s.used == nil {
		return
	}
	owner := ownerOf(rel)
	if s.used[owner] += delta; s.used[owner] <= 0 {
		delete(s.used, owner)
	}
}
