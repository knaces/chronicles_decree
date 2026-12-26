package storage

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

// The score_match block goes from every entry, also those inside cards, and one
// that was switched off keeps matching phrases only.
func TestScoreMatchBecomesWordOrder(t *testing.T) {
	ctx := context.Background()
	raw, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "profile.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := raw.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE TABLE card (id INTEGER PRIMARY KEY, data_json TEXT NOT NULL)`)
	for i, tc := range []struct{ before, after string }{
		{`{"name":"plain"}`, `{"name":"plain"}`},
		{`{"text":"says \"score_match\" only"}`, `{"text":"says \"score_match\" only"}`},
		{`{"match":{"keyword":{"list":["a b"]},"score_match":{"enabled":true,"BM25":{"k":2}}}}`, `{"match":{"keyword":{"list":["a b"]}}}`},
		{`{"match":{"keyword":{"list":["a b"]},"score_match":{}}}`, `{"match":{"keyword":{"list":["a b"]}}}`},
		{
			`{"lorebook":[{"spec":{"match":{"keyword":{"list":["a b"]},"score_match":{"enabled":false}}}},{"spec":{"match":{"score_match":{"enabled":true}}}}],"characters":[{"notes":{"match":{"keyword":{"list":["c d"]},"score_match":{"enabled":false}}}}]}`,
			`{"lorebook":[{"spec":{"match":{"keyword":{"list":["a b"],"word_order":"phrase"}}}},{"spec":{"match":{}}}],"characters":[{"notes":{"match":{"keyword":{"list":["c d"],"word_order":"phrase"}}}}]}`,
		},
	} {
		exec(`INSERT INTO card VALUES (?, ?)`, i, tc.before)
		exec(scoreMatchToWordOrder("card", "data_json")[0])
		var got string
		if err := raw.QueryRowContext(ctx, `SELECT data_json FROM card WHERE id = ?`, i).Scan(&got); err != nil || got != tc.after {
			t.Errorf("%s\n got %s, %v\nwant %s", tc.before, got, err, tc.after)
		}
	}
}
