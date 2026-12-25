package backup

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// databaseCheckTimeout bounds the check of one database: a running check holds
// back the idle close and the WAL checkpoint of that database.
const databaseCheckTimeout = 10 * time.Second

// Integrity is the outcome of a database check.
type Integrity string

const (
	IntegrityOK      Integrity = "ok"
	IntegrityCorrupt Integrity = "corrupt"
	// IntegrityUnknown means the check could not run or finish.
	IntegrityUnknown Integrity = "unknown"
)

// Database is one live SQLite database. Integrity is set only by a check.
type Database struct {
	Path      string       `json:"path"`
	Tier      storage.Tier `json:"tier"`
	AccountID string       `json:"account_id,omitempty"`
	Bytes     int64        `json:"bytes"`
	WALBytes  int64        `json:"wal_bytes"`
	Integrity Integrity    `json:"integrity,omitempty"`
	Problems  []string     `json:"problems,omitempty"`
}

// DatabaseSummary lists the live databases. Bytes includes the WAL files.
// Integrity is the worst database result and CheckedAt the check time (ms);
// both are set only by a check.
type DatabaseSummary struct {
	Databases []Database `json:"databases"`
	Bytes     int64      `json:"bytes"`
	Integrity Integrity  `json:"integrity,omitempty"`
	CheckedAt int64      `json:"checked_at,omitempty"`
}

// Databases reports the live databases from file sizes alone. With check it
// also runs SQLite's quick check on each, one after another, on connections of
// their own so writes continue. A second check while one runs reports Busy.
func (m *Manager) Databases(ctx context.Context, check bool) (DatabaseSummary, error) {
	if check {
		if !m.checkMu.TryLock() {
			return DatabaseSummary{}, apperr.Busy("a database check is already running")
		}
		defer m.checkMu.Unlock()
	}
	out := DatabaseSummary{Databases: []Database{}}
	paths, err := m.liveDatabasePaths()
	if err != nil {
		return DatabaseSummary{}, internalErr(err)
	}
	if check {
		out.Integrity = IntegrityOK
		out.CheckedAt = m.clock().UnixMilli()
	}
	for _, rel := range paths {
		tier, ok := classifyDBTier(rel)
		if !ok {
			continue
		}
		full := filepath.Join(m.dataDir, filepath.FromSlash(rel))
		info, err := os.Lstat(full)
		if errors.Is(err, os.ErrNotExist) {
			continue // deleted since the listing
		}
		if err != nil {
			return DatabaseSummary{}, internalErr(err)
		}
		if !info.Mode().IsRegular() {
			continue
		}
		db := Database{Path: rel, Tier: tier, Bytes: info.Size()}
		if wal, err := os.Lstat(full + "-wal"); err == nil {
			db.WALBytes = wal.Size()
		}
		if tier != storage.System {
			db.AccountID = strings.Split(rel, "/")[1]
		}
		if check {
			problems, err := m.checkDatabase(ctx, db, full)
			switch {
			case ctx.Err() != nil:
				return DatabaseSummary{}, ctx.Err()
			case errors.Is(err, fs.ErrNotExist):
				continue
			case err != nil:
				db.Integrity = IntegrityUnknown
				db.Problems = []string{err.Error()}
				if errors.Is(err, context.DeadlineExceeded) {
					db.Problems = []string{"the check took too long"}
				}
			case len(problems) > 0:
				db.Integrity = IntegrityCorrupt
				db.Problems = problems
			default:
				db.Integrity = IntegrityOK
			}
			if db.Integrity == IntegrityCorrupt || out.Integrity == IntegrityOK {
				out.Integrity = db.Integrity
			}
		}
		out.Bytes += db.Bytes + db.WALBytes
		out.Databases = append(out.Databases, db)
	}
	return out, nil
}

func (m *Manager) checkDatabase(ctx context.Context, db Database, full string) (problems []string, err error) {
	ctx, cancel := context.WithTimeout(ctx, databaseCheckTimeout)
	defer cancel()
	switch {
	case db.Tier == storage.System && m.systemDB != nil:
		problems, err = m.systemDB.QuickCheck(ctx)
	case db.Tier != storage.System && m.opts.DatabaseCheck != nil:
		problems, err = m.opts.DatabaseCheck(ctx, db.AccountID, full)
	default:
		problems, err = storage.QuickCheckFile(ctx, full)
	}
	if err != nil && ctx.Err() != nil {
		err = ctx.Err() // the driver reports its own interrupt error
	}
	return problems, err
}

// liveDatabasePaths lists the slash paths of the databases a backup covers:
// system first, then each account's profile and chats.
func (m *Manager) liveDatabasePaths() ([]string, error) {
	out := []string{systemFile}
	accounts, err := os.ReadDir(filepath.Join(m.dataDir, "users"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	for _, account := range accounts {
		if !account.IsDir() {
			continue
		}
		base := "users/" + account.Name()
		out = append(out, base+"/profile.db")
		chats, err := os.ReadDir(filepath.Join(m.dataDir, "users", account.Name(), "chats"))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		for _, chat := range chats {
			if strings.HasPrefix(chat.Name(), "Chat_") && isDBFilename(chat.Name()) {
				out = append(out, base+"/chats/"+chat.Name())
			}
		}
	}
	return out, nil
}
