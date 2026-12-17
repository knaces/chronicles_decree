package secrets

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestExistingKeyFilePermissionsVerified(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix permission bits are not enforced on Windows")
	}
	db := openProfileDB(t)
	keyPath := filepath.Join(t.TempDir(), "secret.key")
	if _, err := New(db, keyPath, nil); err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := os.Chmod(keyPath, 0o644); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	if _, err := New(db, keyPath, nil); err == nil || !strings.Contains(err.Error(), "0600") {
		t.Fatalf("overly open key file err = %v, want 0600 failure", err)
	}
	if err := os.Chmod(keyPath, 0o600); err != nil {
		t.Fatalf("chmod back: %v", err)
	}
	if _, err := New(db, keyPath, nil); err != nil {
		t.Fatalf("0600 key file rejected: %v", err)
	}
}

func TestCiphertextBoundToNameAndAccount(t *testing.T) {
	ctx := context.Background()
	db := openProfileDB(t)
	m, _ := newSecretsManager(t, db, nil)
	if _, err := m.Set(ctx, "k", "value", "alpha"); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if plain, account, err := m.Decrypt(ctx, "k"); err != nil || plain != "value" || account != "alpha" {
		t.Fatalf("Decrypt = %q %q %v", plain, account, err)
	}
	// Account label changed under the same ciphertext must fail GCM auth.
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE secret SET account = 'beta' WHERE name = 'k'`)
		return err
	}); err != nil {
		t.Fatalf("update account: %v", err)
	}
	if plain, _, err := m.Decrypt(ctx, "k"); !apperr.Is(err, apperr.CodeNotConfigured) || plain != "" {
		t.Fatalf("account tamper decrypt = %q %v, want not_configured", plain, err)
	}
	// Copying ciphertext/nonce to a different name must fail GCM auth.
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE secret SET account = 'alpha' WHERE name = 'k'`)
		if err != nil {
			return err
		}
		var nonce, ct []byte
		if err := tx.QueryRow(ctx, `SELECT nonce, ciphertext FROM secret WHERE name = 'k'`).Scan(&nonce, &ct); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO secret (name, account, nonce, ciphertext, created_at, updated_at, revision) VALUES ('other', 'alpha', ?, ?, 1, 1, 1)`, nonce, ct)
		return err
	}); err != nil {
		t.Fatalf("copy secret: %v", err)
	}
	if plain, _, err := m.Decrypt(ctx, "other"); !apperr.Is(err, apperr.CodeNotConfigured) || plain != "" {
		t.Fatalf("name swap decrypt = %q %v, want not_configured", plain, err)
	}
	// Legacy ciphertext sealed without AAD fails explicitly (pre-1.0 reset).
	if err := db.Write(ctx, func(tx storage.Tx) error {
		nonce := make([]byte, m.aead.NonceSize())
		legacy := m.aead.Seal(nil, nonce, []byte("legacy"), nil)
		_, err := tx.Exec(ctx, `INSERT INTO secret (name, account, nonce, ciphertext, created_at, updated_at, revision) VALUES ('legacy', '', ?, ?, 1, 1, 1)`, nonce, legacy)
		return err
	}); err != nil {
		t.Fatalf("insert legacy: %v", err)
	}
	if plain, _, err := m.Decrypt(ctx, "legacy"); !apperr.Is(err, apperr.CodeNotConfigured) || plain != "" {
		t.Fatalf("legacy no-AAD decrypt = %q %v, want not_configured", plain, err)
	}
}
