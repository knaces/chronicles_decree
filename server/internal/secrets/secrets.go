// Package secrets owns profile secret encryption at rest: AES-256-GCM with a
// per-profile 32-byte key file (0600, auto-created). Listings expose only
// metadata; plaintext is decrypted explicitly at call time and never returned
// from metadata reads.
package secrets

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// ReferenceChecker reports whether any row still references a secret inside
// the caller's write transaction.
type ReferenceChecker interface {
	SecretReferencedTx(ctx context.Context, tx storage.Tx, name string) (bool, error)
}

// Manager stores and resolves encrypted secrets.
type Manager struct {
	db         *storage.DB
	aead       cipher.AEAD
	clock      func() time.Time
	References ReferenceChecker
	notify     func(name string)
}

// SetNotifier installs a nil-safe post-commit callback fired when a secret is
// created or its account label changes (provider identity impact).
func (m *Manager) SetNotifier(fn func(name string)) {
	if m != nil {
		m.notify = fn
	}
}

func (m *Manager) publishChange(name string) {
	if m != nil && m.notify != nil {
		m.notify(name)
	}
}

// SecretInfo is the non-sensitive metadata view of a stored secret.
type SecretInfo struct {
	Name      string `json:"name"`
	Account   string `json:"account"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
	Revision  int64  `json:"revision"`
}

// New loads or creates the 32-byte key file and builds the manager. A wrong
// sized or unreadable key file is a hard error.
func New(db *storage.DB, keyPath string, clock func() time.Time) (*Manager, error) {
	if db == nil {
		return nil, errors.New("secrets: database is required")
	}
	if clock == nil {
		clock = time.Now
	}
	key, err := loadOrCreateKey(keyPath)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("secrets: cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("secrets: gcm: %w", err)
	}
	return &Manager{db: db, aead: aead, clock: clock}, nil
}

func loadOrCreateKey(path string) ([]byte, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, errors.New("secrets: key path is required")
	}
	data, err := readVerifiedKeyFile(path)
	if err == nil {
		return data, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("secrets: create key directory: %w", err)
		}
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, fmt.Errorf("secrets: generate key: %w", err)
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return readExistingKey(path)
		}
		return nil, fmt.Errorf("secrets: create key file: %w", err)
	}
	if _, werr := file.Write(key); werr != nil {
		_ = file.Close()
		_ = os.Remove(path)
		return nil, fmt.Errorf("secrets: write key file: %w", werr)
	}
	if cerr := file.Close(); cerr != nil {
		// A failed close after a successful write can leave a poisoned
		// (unflushed) key file; remove it so the next start recreates it.
		_ = os.Remove(path)
		return nil, fmt.Errorf("secrets: close key file: %w (removed the partial key file)", cerr)
	}
	return key, nil
}

func readExistingKey(path string) ([]byte, error) {
	return readVerifiedKeyFile(path)
}

// readVerifiedKeyFile reads an existing key file after verifying it is a
// regular file and, on Unix, that no group/other permission bits are set.
// Errors wrap os.ErrNotExist when the file is absent.
func readVerifiedKeyFile(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("secrets: read key file %q: %w", path, os.ErrNotExist)
		}
		return nil, fmt.Errorf("secrets: read key file %q: %w", path, err)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("secrets: key file %q is not a regular file", path)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("secrets: key file %q has permissions %04o; must be 0600", path, info.Mode().Perm())
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("secrets: read key file %q: %w", path, err)
	}
	if len(data) != 32 {
		return nil, fmt.Errorf("secrets: key file %q has %d bytes, want 32", path, len(data))
	}
	return data, nil
}

// secretAAD binds ciphertext to the secret name and account label so a
// ciphertext moved between rows or labels fails authentication.
func secretAAD(name, account string) []byte {
	return []byte("cd-secret-v1|" + name + "\x00" + account)
}

// NormalizeAccount trims and lowercases an account label. Empty is allowed;
// any other value must be lowercase alphanumeric.
func NormalizeAccount(raw string) (string, error) {
	account := strings.ToLower(strings.TrimSpace(raw))
	for _, r := range account {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') {
			return "", apperr.Validation("account must be lowercase alphanumeric", "account")
		}
	}
	return account, nil
}

func normalizeName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", apperr.Validation("secret name is required", "name")
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return "", apperr.Validation("secret name contains invalid characters", "name")
		}
	}
	return name, nil
}

// Set encrypts and upserts a secret with a fresh random nonce and bumps the
// revision on overwrite.
func (m *Manager) Set(ctx context.Context, name, plaintext, account string) (SecretInfo, error) {
	name, err := normalizeName(name)
	if err != nil {
		return SecretInfo{}, err
	}
	account, err = NormalizeAccount(account)
	if err != nil {
		return SecretInfo{}, err
	}
	nonce := make([]byte, m.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return SecretInfo{}, fmt.Errorf("secrets: nonce: %w", err)
	}
	ciphertext := m.aead.Seal(nil, nonce, []byte(plaintext), secretAAD(name, account))
	now := m.clock().UTC().UnixMilli()
	var info SecretInfo
	accountChanged := false
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		var previousAccount string
		priorErr := tx.QueryRow(ctx, `SELECT account FROM secret WHERE name = ?`, name).Scan(&previousAccount)
		switch {
		case errors.Is(priorErr, storage.ErrNoRows):
			accountChanged = true
		case priorErr != nil:
			return priorErr
		default:
			accountChanged = previousAccount != account
		}
		if _, err := tx.Exec(ctx, `INSERT INTO secret
			(name, account, nonce, ciphertext, created_at, updated_at, revision)
			VALUES (?, ?, ?, ?, ?, ?, 1)
			ON CONFLICT(name) DO UPDATE SET
				account = excluded.account,
				nonce = excluded.nonce,
				ciphertext = excluded.ciphertext,
				updated_at = excluded.updated_at,
				revision = secret.revision + 1`,
			name, account, nonce, ciphertext, now, now); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT name, account, created_at, updated_at, revision
			FROM secret WHERE name = ?`, name).Scan(
			&info.Name, &info.Account, &info.CreatedAt, &info.UpdatedAt, &info.Revision)
	})
	if err != nil {
		return SecretInfo{}, err
	}
	if accountChanged {
		m.publishChange(name)
	}
	return info, nil
}

// List returns metadata only (never plaintext), sorted by name.
func (m *Manager) List(ctx context.Context) ([]SecretInfo, error) {
	out := []SecretInfo{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT name, account, created_at, updated_at, revision
			FROM secret ORDER BY name`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var info SecretInfo
			if err := rows.Scan(&info.Name, &info.Account, &info.CreatedAt, &info.UpdatedAt, &info.Revision); err != nil {
				return err
			}
			out = append(out, info)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Get returns metadata for one secret; missing is not_found.
func (m *Manager) Get(ctx context.Context, name string) (SecretInfo, error) {
	name, err := normalizeName(name)
	if err != nil {
		return SecretInfo{}, err
	}
	var info SecretInfo
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		var getErr error
		info, getErr = m.GetTx(ctx, tx, name)
		return getErr
	})
	if err != nil {
		return SecretInfo{}, err
	}
	return info, nil
}

// GetTx returns metadata for one secret inside the caller's transaction.
// Missing is an explicit not_found error.
func (m *Manager) GetTx(ctx context.Context, tx storage.Tx, name string) (SecretInfo, error) {
	name, err := normalizeName(name)
	if err != nil {
		return SecretInfo{}, err
	}
	var info SecretInfo
	rowErr := tx.QueryRow(ctx, `SELECT name, account, created_at, updated_at, revision
		FROM secret WHERE name = ?`, name).Scan(
		&info.Name, &info.Account, &info.CreatedAt, &info.UpdatedAt, &info.Revision)
	if errors.Is(rowErr, storage.ErrNoRows) {
		return SecretInfo{}, apperr.NotFound("secret not found")
	}
	if rowErr != nil {
		return SecretInfo{}, rowErr
	}
	return info, nil
}

// Decrypt returns the plaintext and account label for a secret. Missing is
// not_found; tampered ciphertext or a wrong key is an explicit not_configured
// decrypt error, never garbage.
func (m *Manager) Decrypt(ctx context.Context, name string) (string, string, error) {
	name, err := normalizeName(name)
	if err != nil {
		return "", "", err
	}
	var account string
	var nonce, ciphertext []byte
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		rowErr := tx.QueryRow(ctx, `SELECT account, nonce, ciphertext FROM secret WHERE name = ?`, name).
			Scan(&account, &nonce, &ciphertext)
		if errors.Is(rowErr, storage.ErrNoRows) {
			return apperr.NotFound("secret not found")
		}
		return rowErr
	})
	if err != nil {
		return "", "", err
	}
	if len(nonce) != m.aead.NonceSize() {
		return "", "", apperr.NotConfigured(fmt.Sprintf("secret %q could not be decrypted", name))
	}
	plaintext, openErr := m.aead.Open(nil, nonce, ciphertext, secretAAD(name, account))
	if openErr != nil {
		return "", "", apperr.NotConfigured(fmt.Sprintf("secret %q could not be decrypted", name))
	}
	return string(plaintext), account, nil
}

// ResetTx deletes every stored secret owned by the manager inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	_, err := tx.Exec(ctx, `DELETE FROM secret`)
	return err
}

// Delete removes a secret unless the reference checker reports it in use.
// Existence, reference check, and deletion run in one write transaction so a
// concurrent reference write cannot leave a dangling API secret reference.
func (m *Manager) Delete(ctx context.Context, name string, refs ReferenceChecker) error {
	name, err := normalizeName(name)
	if err != nil {
		return err
	}
	if refs == nil {
		refs = m.References
	}
	return m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := m.GetTx(ctx, tx, name); err != nil {
			return err
		}
		if refs != nil {
			referenced, err := refs.SecretReferencedTx(ctx, tx, name)
			if err != nil {
				return err
			}
			if referenced {
				return apperr.Conflict("secret is referenced by an API configuration", nil)
			}
		}
		res, err := tx.Exec(ctx, `DELETE FROM secret WHERE name = ?`, name)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return apperr.NotFound("secret not found")
		}
		return nil
	})
}
