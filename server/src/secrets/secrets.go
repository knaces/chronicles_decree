// Package secrets owns API-key storage at rest: AES-256-GCM with a
// master key file, no plaintext ever returned by list operations.
//
// Key management: the master key is a 32-byte file (default
// <data>/secret.key), auto-generated on first boot with 0600 perms.
// Losing the key file makes existing secrets unreadable (explicit
// error, never silent garbage).
//
// Reference safety is consumer-wired: the api package satisfies
// ReferenceChecker so a referenced secret cannot be deleted.
package secrets

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// Errors surfaced to callers.
var (
	// ErrNotFound reports a missing secret (re-exported from storage).
	ErrNotFound = storage.ErrNotFound
	// ErrInUse reports a secret still referenced by an api config.
	ErrInUse = storage.ErrInUse
	// ErrDecrypt reports a tampered blob or a wrong master key.
	ErrDecrypt = errors.New("secrets: decrypt failed")
)

// ReferenceChecker reports whether an api config references a secret.
// Implemented by api.Manager and wired by main (no import cycle).
type ReferenceChecker interface {
	SecretReferenced(ctx context.Context, name string) (bool, error)
}

// Manager stores and resolves secrets.
type Manager struct {
	store *storage.Manager
	aead  cipher.AEAD
	// References guards deletes; nil = no guard.
	References ReferenceChecker
}

// New loads (or creates) the master key file and builds the manager.
func New(store *storage.Manager, keyPath string) (*Manager, error) {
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
	return &Manager{store: store, aead: aead}, nil
}

// loadOrCreateKey reads the 32-byte master key, creating it on first
// boot. A wrong-sized or unreadable file is a hard error.
func loadOrCreateKey(path string) ([]byte, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("secrets: key path is required")
	}
	b, err := os.ReadFile(path)
	if err == nil {
		if len(b) != 32 {
			return nil, fmt.Errorf("secrets: key file %q has %d bytes, want 32", path, len(b))
		}
		return b, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("secrets: read key file %q: %w", path, err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("secrets: create key dir: %w", err)
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, fmt.Errorf("secrets: generate key: %w", err)
	}
	if err := os.WriteFile(path, key, 0o600); err != nil {
		return nil, fmt.Errorf("secrets: write key file: %w", err)
	}
	return key, nil
}

// SecretInfo is the non-sensitive view of one stored secret.
type SecretInfo struct {
	Name    string `json:"name"`
	Account string `json:"account"`
}

// NormalizeAccount trims and lowercases an account label. Empty is
// allowed; any other value must be a-z0-9 only.
func NormalizeAccount(raw string) (string, error) {
	account := strings.ToLower(strings.TrimSpace(raw))
	for _, r := range account {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') {
			return "", fmt.Errorf("%w: account must be lowercase alphanumeric", apperr.ErrValidation)
		}
	}
	return account, nil
}

// Set encrypts and upserts a secret.
func (m *Manager) Set(ctx context.Context, name, plaintext, account string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("%w: name is required", apperr.ErrValidation)
	}
	account, err := NormalizeAccount(account)
	if err != nil {
		return err
	}
	nonce := make([]byte, m.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("secrets: nonce: %w", err)
	}
	ct := m.aead.Seal(nil, nonce, []byte(plaintext), nil)
	return m.store.PutSecret(ctx, name, account,
		base64.StdEncoding.EncodeToString(ct),
		base64.StdEncoding.EncodeToString(nonce),
	)
}

// Get decrypts and returns a secret.
func (m *Manager) Get(ctx context.Context, name string) (string, error) {
	rec, err := m.store.GetSecret(ctx, name)
	if err != nil {
		return "", err
	}
	nonce, err := base64.StdEncoding.DecodeString(rec.Salt)
	if err != nil {
		return "", fmt.Errorf("%w: secret %q has a bad nonce", ErrDecrypt, name)
	}
	ct, err := base64.StdEncoding.DecodeString(rec.Secret)
	if err != nil {
		return "", fmt.Errorf("%w: secret %q has a bad ciphertext", ErrDecrypt, name)
	}
	pt, err := m.aead.Open(nil, nonce, ct, nil)
	if err != nil {
		return "", fmt.Errorf("%w: secret %q (wrong master key or tampered blob)", ErrDecrypt, name)
	}
	return string(pt), nil
}

// Account returns the normalized account label for a secret.
func (m *Manager) Account(ctx context.Context, name string) (string, error) {
	rec, err := m.store.GetSecret(ctx, name)
	if err != nil {
		return "", err
	}
	return rec.Account, nil
}

// List returns secret names/accounts only — never plaintext.
func (m *Manager) List(ctx context.Context) ([]SecretInfo, error) {
	recs, err := m.store.ListSecretRecords(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]SecretInfo, 0, len(recs))
	for _, r := range recs {
		out = append(out, SecretInfo{Name: r.Name, Account: r.Account})
	}
	return out, nil
}

// Exists reports whether a secret is stored (satisfies api.SecretChecker).
func (m *Manager) Exists(ctx context.Context, name string) (bool, error) {
	_, err := m.store.GetSecret(ctx, name)
	if errors.Is(err, storage.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// Delete removes a secret unless an api config still references it.
func (m *Manager) Delete(ctx context.Context, name string) error {
	if m.References != nil {
		referenced, err := m.References.SecretReferenced(ctx, name)
		if err != nil {
			return err
		}
		if referenced {
			return fmt.Errorf("secrets: %q is referenced by an api config: %w", name, ErrInUse)
		}
	}
	return m.store.DeleteSecret(ctx, name)
}
