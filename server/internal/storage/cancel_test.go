package storage

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A cancel that lands on COMMIT must not report a committed write as failed.
func TestCancelDuringCommitReportsTheCommit(t *testing.T) {
	db, err := Open(context.Background(), filepath.Join(t.TempDir(), "a.db"), Chat)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	bg := context.Background()
	big := strings.Repeat("x", 1500000)
	falseFail, hooks, trials := 0, 0, 90
	for i := 0; i < trials; i++ {
		ctx, cancel := context.WithCancel(bg)
		id := "k" + time.Now().Format("150405.000000000")
		werr := db.Write(ctx, func(tx Tx) error {
			tx.(CommitHooks).AfterRollback(func() { hooks++ })
			if _, err := tx.Exec(ctx, `INSERT INTO replaced_row VALUES (?, '', 0,'','','','',0,'','','','',0,0,0,'',0)`, id); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE replaced_row SET text=? WHERE id=?`, big, id); err != nil {
				return err
			}
			go func() { time.Sleep(time.Duration(i%30) * 50 * time.Microsecond); cancel() }()
			return nil
		})
		cancel()
		var n int
		if rerr := db.Read(bg, func(tx Tx) error {
			return tx.QueryRow(bg, `SELECT COUNT(*) FROM replaced_row WHERE id=?`, id).Scan(&n)
		}); rerr != nil {
			t.Fatalf("handle broken after trial %d: %v (write err %v)", i, rerr, werr)
		}
		if werr != nil && n == 1 {
			falseFail++
			if falseFail == 1 {
				t.Logf("first: %v isCanceled=%v", werr, errors.Is(werr, context.Canceled))
			}
		}
	}
	t.Logf("committed but reported failed: %d/%d, rollback hooks run %d", falseFail, trials, hooks)
	if falseFail > 0 {
		t.Fail()
	}
}

func TestCancelDuringBeginKeepsHandle(t *testing.T) {
	db, err := Open(context.Background(), filepath.Join(t.TempDir(), "a.db"), Chat)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	bg := context.Background()
	for i := 0; i < 20000; i++ {
		ctx, cancel := context.WithCancel(bg)
		go func() {
			for j := 0; j < i%400; j++ {
				_ = ctx.Err()
			}
			cancel()
		}()
		_ = db.Read(ctx, func(tx Tx) error { return nil })
		cancel()
		if rerr := db.Read(bg, func(tx Tx) error { return nil }); rerr != nil {
			rerr2 := db.Read(bg, func(tx Tx) error { return nil })
			werr := db.Write(bg, func(tx Tx) error { return nil })
			t.Fatalf("handle broken after trial %d: read=%v read2=%v write=%v", i, rerr, rerr2, werr)
		}
	}
}
