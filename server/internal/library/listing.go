package library

import (
	"cmp"
	"net/url"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// ListQuery is the shared filter and sort of the library entity lists.
type ListQuery struct {
	Favorite bool     // only favorites
	Tags     []string // every tag must be present (case-insensitive)
	Sort     string   // "" (manager order), name, created, updated, favorite
	Desc     bool
}

// ListKey is what a list item exposes to filtering and sorting.
type ListKey struct {
	ID      string
	Name    string
	Tags    []string
	Created int64
	Updated int64
}

// ParseListQuery reads favorite=true|false, tag (repeatable), sort, and order.
func ParseListQuery(v url.Values) (ListQuery, error) {
	q := ListQuery{Tags: CleanTags(v["tag"]), Sort: v.Get("sort")}
	switch v.Get("favorite") {
	case "", "false":
	case "true":
		q.Favorite = true
	default:
		return q, apperr.Validation("invalid list query", "favorite must be true or false")
	}
	switch q.Sort {
	case "", "name", "created", "updated", "favorite":
	default:
		return q, apperr.Validation("invalid list query", "sort must be name, created, updated, or favorite")
	}
	switch v.Get("order") {
	case "", "asc":
	case "desc":
		q.Desc = true
	default:
		return q, apperr.Validation("invalid list query", "order must be asc or desc")
	}
	return q, nil
}

// ApplyList filters and sorts items and returns them with the ids of the
// favorites among them. favorite sorts favorites first, then by name; desc
// reverses the sorted (or manager) order.
func ApplyList[T any](items []T, q ListQuery, favorites map[string]bool, key func(T) ListKey) ([]T, []string) {
	out := make([]T, 0, len(items))
	for _, item := range items {
		k := key(item)
		if q.Favorite && !favorites[k.ID] {
			continue
		}
		if slices.ContainsFunc(q.Tags, func(want string) bool {
			return !slices.ContainsFunc(k.Tags, func(have string) bool { return strings.EqualFold(have, want) })
		}) {
			continue
		}
		out = append(out, item)
	}
	if q.Sort != "" {
		slices.SortStableFunc(out, func(a, b T) int {
			x, y := key(a), key(b)
			byName := cmp.Compare(strings.ToLower(x.Name), strings.ToLower(y.Name))
			switch q.Sort {
			case "created":
				return cmp.Or(cmp.Compare(x.Created, y.Created), byName)
			case "updated":
				return cmp.Or(cmp.Compare(x.Updated, y.Updated), byName)
			case "favorite":
				if favorites[x.ID] != favorites[y.ID] {
					if favorites[x.ID] {
						return -1
					}
					return 1
				}
			}
			return byName
		})
	}
	if q.Desc {
		slices.Reverse(out)
	}
	var ids []string
	for _, item := range out {
		if id := key(item).ID; favorites[id] {
			ids = append(ids, id)
		}
	}
	return out, ids
}
