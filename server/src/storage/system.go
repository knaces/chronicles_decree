package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// HasTable reports whether a SQLite file contains a table. Tooling and
// the one-time single-user migration use it before choosing a schema.
func HasTable(path, table string) (bool, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return false, err
	}
	defer func() { _ = db.Close() }()
	var name string
	err = db.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`, table).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// SystemStore owns the small global App_Core.db: accounts, sessions, and
// system configuration. Per-user data lives under data/users/<id>/profile.db.
type SystemStore struct {
	db      *sql.DB
	dataDir string
}

// AccountRecord is one global account row.
type AccountRecord struct {
	ID           int64
	Username     string
	PasswordHash string
	Role         string
	CreatedAt    int64
	UpdatedAt    int64
	LastLoginAt  int64
}

// InvitationRecord is one pending account invitation. Only the token hash
// is stored; the raw token exists only in the admin response.
type InvitationRecord struct {
	TokenHash string
	UserID    int64
	CreatedAt int64
	ExpiresAt int64
}

// OpenSystem opens/creates the global system database with the default
// SQLite synchronous mode (normal).
func OpenSystem(dataDir string) (*SystemStore, error) {
	return OpenSystemWithOptions(dataDir, Options{})
}

// OpenSystemWithOptions is OpenSystem with explicit SQLite settings.
func OpenSystemWithOptions(dataDir string, opts Options) (*SystemStore, error) {
	opts, err := normalizeOptions(opts)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("storage: create data dir %q: %w", dataDir, err)
	}
	db, err := openSQLite(filepath.Join(dataDir, SystemFile), opts)
	if err != nil {
		return nil, fmt.Errorf("storage: open %s: %w", SystemFile, err)
	}
	if err := execSchema(db, systemStatements); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("storage: %s schema: %w", SystemFile, err)
	}
	if err := migrateDatabase(context.Background(), db, systemMigrations); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("storage: %s migration: %w", SystemFile, err)
	}
	return &SystemStore{db: db, dataDir: dataDir}, nil
}

// Close closes the system database.
func (s *SystemStore) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// DB exposes the system handle for tooling.
func (s *SystemStore) DB() *sql.DB { return s.db }

// DataDir reports the owning data directory.
func (s *SystemStore) DataDir() string { return s.dataDir }

// CountUsers reports the number of accounts.
func (s *SystemStore) CountUsers(ctx context.Context) (int, error) {
	var n int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&n); err != nil {
		return 0, fmt.Errorf("storage: count users: %w", err)
	}
	return n, nil
}

// CountUsersWithoutPassword reports accounts that cannot log in yet.
func (s *SystemStore) CountUsersWithoutPassword(ctx context.Context) (int, error) {
	var n int
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM users WHERE password_hash = ''`).Scan(&n); err != nil {
		return 0, fmt.Errorf("storage: count passwordless users: %w", err)
	}
	return n, nil
}

// CountAdmins reports the number of admin accounts.
func (s *SystemStore) CountAdmins(ctx context.Context) (int, error) {
	var n int
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&n); err != nil {
		return 0, fmt.Errorf("storage: count admins: %w", err)
	}
	return n, nil
}

// CountPasswordlessAdmins reports admin rows that cannot log in yet.
func (s *SystemStore) CountPasswordlessAdmins(ctx context.Context) (int, error) {
	var n int
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM users WHERE role = 'admin' AND password_hash = ''`).Scan(&n); err != nil {
		return 0, fmt.Errorf("storage: count passwordless admins: %w", err)
	}
	return n, nil
}

// CreateUser inserts an account.
func (s *SystemStore) CreateUser(ctx context.Context, username, passwordHash, role string) (AccountRecord, error) {
	now := time.Now().Unix()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO users (username, password_hash, role, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?)`,
		username, passwordHash, role, now, now)
	if err != nil {
		return AccountRecord{}, fmt.Errorf("storage: create user %q: %w", username, err)
	}
	id, _ := res.LastInsertId()
	return s.GetUserByID(ctx, id)
}

// GetUserByID returns one account.
func (s *SystemStore) GetUserByID(ctx context.Context, id int64) (AccountRecord, error) {
	return s.scanUser(s.db.QueryRowContext(ctx,
		`SELECT id, username, password_hash, role, created_at, updated_at, last_login_at
		 FROM users WHERE id = ?`, id))
}

// GetUserByUsername returns one account by case-insensitive username.
func (s *SystemStore) GetUserByUsername(ctx context.Context, username string) (AccountRecord, error) {
	return s.scanUser(s.db.QueryRowContext(ctx,
		`SELECT id, username, password_hash, role, created_at, updated_at, last_login_at
		 FROM users WHERE username = ?`, username))
}

func (s *SystemStore) scanUser(row *sql.Row) (AccountRecord, error) {
	var a AccountRecord
	err := row.Scan(&a.ID, &a.Username, &a.PasswordHash, &a.Role, &a.CreatedAt, &a.UpdatedAt, &a.LastLoginAt)
	if errors.Is(err, sql.ErrNoRows) {
		return AccountRecord{}, fmt.Errorf("storage: user: %w", ErrNotFound)
	}
	if err != nil {
		return AccountRecord{}, fmt.Errorf("storage: get user: %w", err)
	}
	return a, nil
}

// ListUsers returns accounts ordered by username.
func (s *SystemStore) ListUsers(ctx context.Context) ([]AccountRecord, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, username, password_hash, role, created_at, updated_at, last_login_at
		 FROM users ORDER BY username`)
	if err != nil {
		return nil, fmt.Errorf("storage: list users: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []AccountRecord
	for rows.Next() {
		var a AccountRecord
		if err := rows.Scan(&a.ID, &a.Username, &a.PasswordHash, &a.Role, &a.CreatedAt, &a.UpdatedAt, &a.LastLoginAt); err != nil {
			return nil, fmt.Errorf("storage: scan user: %w", err)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// UpdatePassword sets a new password hash.
func (s *SystemStore) UpdatePassword(ctx context.Context, id int64, hash string) error {
	res, err := s.db.ExecContext(ctx,
		`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`,
		hash, time.Now().Unix(), id)
	if err != nil {
		return fmt.Errorf("storage: update password: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("storage: user %d: %w", id, ErrNotFound)
	}
	return nil
}

// SetRole updates one account role.
func (s *SystemStore) SetRole(ctx context.Context, id int64, role string) error {
	res, err := s.db.ExecContext(ctx,
		`UPDATE users SET role = ?, updated_at = ? WHERE id = ?`,
		role, time.Now().Unix(), id)
	if err != nil {
		return fmt.Errorf("storage: set role: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("storage: user %d: %w", id, ErrNotFound)
	}
	return nil
}

// TouchLogin records a successful login.
func (s *SystemStore) TouchLogin(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?`,
		time.Now().Unix(), time.Now().Unix(), id)
	return err
}

// DeleteUser removes an account and its sessions.
func (s *SystemStore) DeleteUser(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("storage: delete user: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("storage: user %d: %w", id, ErrNotFound)
	}
	return nil
}

// UpsertInvitation stores one pending invitation per account, replacing
// any previous invite for that user.
func (s *SystemStore) UpsertInvitation(ctx context.Context, tokenHash string, userID int64, expiresAt int64) error {
	tx, err := beginWrite(ctx, s.db)
	if err != nil {
		return fmt.Errorf("storage: invitation transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM invitations WHERE user_id = ?`, userID); err != nil {
		return fmt.Errorf("storage: replace invitation: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO invitations (token_hash, user_id, created_at, expires_at)
		 VALUES (?, ?, ?, ?)`, tokenHash, userID, time.Now().Unix(), expiresAt); err != nil {
		return fmt.Errorf("storage: create invitation: %w", err)
	}
	return tx.Commit()
}

// GetInvitation returns one invitation by token hash.
func (s *SystemStore) GetInvitation(ctx context.Context, tokenHash string) (InvitationRecord, error) {
	var rec InvitationRecord
	err := s.db.QueryRowContext(ctx,
		`SELECT token_hash, user_id, created_at, expires_at
		 FROM invitations WHERE token_hash = ?`, tokenHash).
		Scan(&rec.TokenHash, &rec.UserID, &rec.CreatedAt, &rec.ExpiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return InvitationRecord{}, fmt.Errorf("storage: invitation: %w", ErrNotFound)
	}
	if err != nil {
		return InvitationRecord{}, fmt.Errorf("storage: get invitation: %w", err)
	}
	return rec, nil
}

// DeleteInvitation removes one invite by token hash.
func (s *SystemStore) DeleteInvitation(ctx context.Context, tokenHash string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM invitations WHERE token_hash = ?`, tokenHash)
	return err
}

// DeleteInvitationByUser removes an account's pending invite.
func (s *SystemStore) DeleteInvitationByUser(ctx context.Context, userID int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM invitations WHERE user_id = ?`, userID)
	return err
}

// ListInvitationUserIDs returns user ids with a pending invite.
func (s *SystemStore) ListInvitationUserIDs(ctx context.Context) (map[int64]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT user_id FROM invitations WHERE expires_at > ?`, time.Now().Unix())
	if err != nil {
		return nil, fmt.Errorf("storage: list invitations: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("storage: scan invitation: %w", err)
		}
		out[id] = true
	}
	return out, rows.Err()
}

// DeleteExpiredInvitations prunes expired pending invites.
func (s *SystemStore) DeleteExpiredInvitations(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM invitations WHERE expires_at <= ?`, time.Now().Unix())
	return err
}

// GetConfig returns one system config value.
func (s *SystemStore) GetConfig(ctx context.Context, key string) (string, error) {
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM system_config WHERE key = ?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("storage: get config %q: %w", key, err)
	}
	return value, nil
}

// SetConfig upserts one system config value.
func (s *SystemStore) SetConfig(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO system_config (key, value) VALUES (?, ?)
		 ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value)
	if err != nil {
		return fmt.Errorf("storage: set config %q: %w", key, err)
	}
	return nil
}

// BeginRead starts a read-only snapshot on the system database.
func (s *SystemStore) BeginRead(ctx context.Context) (*ReadTx, error) {
	return beginRead(ctx, s.db)
}
