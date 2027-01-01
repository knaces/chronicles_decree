package compress

import (
	"context"
	"sort"
	"time"
	"unicode/utf8"

	"chronicles-decree/server/internal/storage"
)

// Candidate is one chat row considered for compression.
type Candidate struct {
	TurnID         string
	Role           string
	Position       int
	Text           string
	CompressedText string
	Leased         bool
	Before         []string // text of the rows before it, oldest first
}

// ScanPolicy controls which rows a scan selects. KeepTurns skips the newest N
// rows of the input; MinChars skips rows whose text is shorter than that many
// runes; Skip leaves out rows by their text (nil skips none); Only limits the
// scan to these turn ids (nil allows all); MaxPerScan caps the selected rows
// (<= 0 is unlimited). Before is how many earlier rows each candidate carries.
type ScanPolicy struct {
	KeepTurns  int
	MinChars   int
	MaxPerScan int
	Skip       func(text string) bool
	Only       map[string]bool
	Before     int
}

// SelectScan applies the scan policy to rows in any order and returns the
// selected rows oldest-first (position asc, turn ID asc). KeepTurns counts
// the newest rows from the full ordered input before other filters apply.
func SelectScan(rows []Candidate, policy ScanPolicy) []Candidate {
	ordered := append([]Candidate(nil), rows...)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Position != ordered[j].Position {
			return ordered[i].Position < ordered[j].Position
		}
		return ordered[i].TurnID < ordered[j].TurnID
	})

	limit := len(ordered)
	if policy.KeepTurns > 0 {
		if policy.KeepTurns >= limit {
			return nil
		}
		limit -= policy.KeepTurns
	}

	selected := make([]Candidate, 0, limit)
	for i, row := range ordered[:limit] {
		if policy.Only != nil && !policy.Only[row.TurnID] {
			continue
		}
		if utf8.RuneCountInString(row.Text) < policy.MinChars {
			continue
		}
		if row.CompressedText != "" || row.Leased || (policy.Skip != nil && policy.Skip(row.Text)) {
			continue
		}
		for _, earlier := range ordered[max(i-policy.Before, 0):i] {
			row.Before = append(row.Before, earlier.Text)
		}
		selected = append(selected, row)
		if policy.MaxPerScan > 0 && len(selected) >= policy.MaxPerScan {
			break
		}
	}
	return selected
}

// Scan reads compressible chat rows (user and assistant roles, not hidden from
// the prompt) with active lease state joined in, then applies the scan policy.
// It runs in a read-only transaction and never mutates rows or leases.
func Scan(ctx context.Context, db *storage.DB, policy ScanPolicy, now time.Time) ([]Candidate, error) {
	nowMs := now.UnixMilli()
	var rows []Candidate
	err := db.Read(ctx, func(tx storage.Tx) error {
		q, err := tx.Query(ctx,
			`SELECT r.id, r.role, r.position, r.text, CASE WHEN r.compressed_at = 0 THEN '' ELSE r.compressed_text END,
			        CASE WHEN l.turn_id IS NOT NULL AND l.expires_at > ? THEN 1 ELSE 0 END
			 FROM chat_row r
			 LEFT JOIN compression_lease l ON l.turn_id = r.id
			 WHERE r.role IN ('user', 'assistant') AND COALESCE(json_extract(r.meta_json, '$.hidden'), 0) = 0
			 ORDER BY r.position ASC, r.id ASC`, nowMs)
		if err != nil {
			return err
		}
		defer q.Close()
		for q.Next() {
			var c Candidate
			var leased int
			if err := q.Scan(&c.TurnID, &c.Role, &c.Position, &c.Text, &c.CompressedText, &leased); err != nil {
				return err
			}
			c.Leased = leased != 0
			rows = append(rows, c)
		}
		return q.Err()
	})
	if err != nil {
		return nil, err
	}
	return SelectScan(rows, policy), nil
}
