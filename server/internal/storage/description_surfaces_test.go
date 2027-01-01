package storage

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

// The surfaces a save used to fill in leave the stored descriptions; any others
// were someone's choice and stay, as does everything beside them.
func TestStoredDescriptionsReachEveryReply(t *testing.T) {
	ctx := context.Background()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "profile.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sheet := func(surfaces string) string {
		return `{"note":"a < b","description":{"description":"x"` + surfaces + `},"entries":[{"key":"k","spec":{"surfaces":["user","party"]}}]}`
	}
	for _, tc := range []struct{ had, want string }{
		{`,"surfaces":["user","party"]`, ``},
		{`,"surfaces":["user"]`, `,"surfaces":["user"]`},
		{`,"surfaces":["party","universe"]`, `,"surfaces":["party","universe"]`},
		{``, ``},
	} {
		var got string
		if err := db.QueryRowContext(ctx, `SELECT `+descriptionForAll("d.j")+` FROM (SELECT ? AS j) AS d`, sheet(tc.had)).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != sheet(tc.want) {
			t.Errorf("character %s = %s", tc.had, got)
		}
		card := func(surfaces string) string {
			return `{"characters":[{"key":"b","data":` + sheet(surfaces) + `},{"key":"a","data":` + sheet("") + `}],"scenarios":[]}`
		}
		if err := db.QueryRowContext(ctx, `SELECT `+castOf("d.j", descriptionForAll)+` FROM (SELECT ? AS j) AS d`, card(tc.had)).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != card(tc.want) {
			t.Errorf("card %s = %s", tc.had, got)
		}
	}
}
