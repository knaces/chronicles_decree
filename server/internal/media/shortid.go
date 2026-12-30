package media

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

var shortIDPattern = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$`)

// CleanShortID is a typed id in the form it is stored: lower case, "-" for a
// space. It is empty for text that is no id.
func CleanShortID(raw string) string {
	id := strings.Join(strings.Fields(strings.ToLower(raw)), "-")
	if !shortIDPattern.MatchString(id) {
		return ""
	}
	return id
}

// ParseShortID is CleanShortID for an id somebody typed. An empty one is no
// error and means no change.
func ParseShortID(raw string) (string, error) {
	id := CleanShortID(raw)
	if id == "" && strings.TrimSpace(raw) != "" {
		return "", apperr.Validation("invalid picture id", "use up to 64 letters, digits, - and _, starting with a letter or digit")
	}
	return id, nil
}

// TakenShortID refuses an id that another picture beside it has.
func TakenShortID(id string) error {
	return apperr.Validation("invalid picture id", fmt.Sprintf("another picture here is called %q", id))
}

// NewShortID numbers a picture or track after its first tag that says something, such as
// "harbor-2", and adds the id to taken. The number keeps an id apart from the
// tag itself, which may stand for several pictures.
func NewShortID(taken map[string]bool, tags []string, track bool) string {
	base := "picture"
	if track {
		base = "track"
	}
	for _, tag := range tags {
		tag = tag[strings.LastIndex(tag, ":")+1:] // "expression:joy" is a joy
		if clean := CleanShortID(truncateRunes(tag, 48)); clean != "" && clean != "generated" {
			base = clean
			break
		}
	}
	for n := 1; ; n++ {
		if id := fmt.Sprintf("%s-%d", base, n); !taken[id] {
			taken[id] = true
			return id
		}
	}
}

func shortIDsTx(ctx context.Context, tx storage.Tx, kind, id string) (map[string]bool, error) {
	rows, err := tx.Query(ctx, `SELECT short_id FROM entity_media WHERE entity_kind = ? AND entity_id = ?`, kind, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	taken := map[string]bool{}
	for rows.Next() {
		var held string
		if err := rows.Scan(&held); err != nil {
			return nil, err
		}
		taken[held] = true
	}
	return taken, rows.Err()
}
