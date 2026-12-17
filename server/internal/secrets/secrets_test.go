package secrets

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

type fakeClock struct {
	now time.Time
}

func (c *fakeClock) Now() time.Time { return c.now }
func (c *fakeClock) Advance(d time.Duration) {
	c.now = c.now.Add(d)
}

func openProfileDB(t *testing.T) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("db.Close: %v", err)
		}
	})
	return db
}

func newSecretsManager(t *testing.T, db *storage.DB, clock func() time.Time) (*Manager, string) {
	t.Helper()
	keyPath := filepath.Join(t.TempDir(), "secret.key")
	m, err := New(db, keyPath, clock)
	if err != nil {
		t.Fatalf("secrets.New: %v", err)
	}
	return m, keyPath
}

func TestKeyFileCreationAndValidation(t *testing.T) {
	t.Parallel()
	keyPath := filepath.Join(t.TempDir(), "nested", "secret.key")
	_, err := New(openProfileDB(t), keyPath, nil)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	info, err := os.Stat(keyPath)
	if err != nil {
		t.Fatalf("stat key: %v", err)
	}
	data, err := os.ReadFile(keyPath)
	if err != nil || len(data) != 32 {
		t.Fatalf("key file length = %d, err=%v", len(data), err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("key file mode = %o, want 0600", info.Mode().Perm())
	}

	// Wrong sized key fails explicitly.
	badPath := filepath.Join(t.TempDir(), "bad.key")
	if err := os.WriteFile(badPath, []byte("short"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := New(openProfileDB(t), badPath, nil); err == nil || !strings.Contains(err.Error(), "want 32") {
		t.Fatalf("wrong-size key err = %v", err)
	}
	if _, err := New(openProfileDB(t), "", nil); err == nil {
		t.Fatal("empty key path accepted")
	}
}

func TestSecretsRoundTripListAndRevision(t *testing.T) {
	t.Parallel()
	db := openProfileDB(t)
	clock := &fakeClock{now: time.UnixMilli(1700000000000).UTC()}
	m, _ := newSecretsManager(t, db, clock.Now)
	ctx := context.Background()

	first, err := m.Set(ctx, "  openai ", "sk-test-123", " WorkEU ")
	if err != nil {
		t.Fatalf("Set: %v", err)
	}
	if first.Name != "openai" || first.Account != "workeu" || first.Revision != 1 ||
		first.CreatedAt != clock.now.UnixMilli() || first.UpdatedAt != first.CreatedAt {
		t.Fatalf("first info = %+v", first)
	}
	plain, account, err := m.Decrypt(ctx, "openai")
	if err != nil || plain != "sk-test-123" || account != "workeu" {
		t.Fatalf("Decrypt = %q %q %v", plain, account, err)
	}
	if _, err := m.Set(ctx, "bad", "x", "work-eu"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid account err = %v", err)
	}
	if _, err := m.Set(ctx, "   ", "x", ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty name err = %v", err)
	}

	// Stored ciphertext and nonce are not plaintext.
	var nonce, ciphertext []byte
	err = db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT nonce, ciphertext FROM secret WHERE name = ?`, "openai").Scan(&nonce, &ciphertext)
	})
	if err != nil {
		t.Fatalf("read secret bytes: %v", err)
	}
	if string(ciphertext) == "sk-test-123" || strings.Contains(string(ciphertext), "sk-test") || len(nonce) == 0 {
		t.Fatalf("secret stored in plaintext: nonce=%d ciphertext=%q", len(nonce), ciphertext)
	}

	clock.Advance(time.Minute)
	second, err := m.Set(ctx, "openai", "sk-rotated", "workeu")
	if err != nil {
		t.Fatalf("Set rotate: %v", err)
	}
	if second.Revision != 2 || second.CreatedAt != first.CreatedAt || second.UpdatedAt != clock.now.UnixMilli() {
		t.Fatalf("second info = %+v", second)
	}
	if got, _, err := m.Decrypt(ctx, "openai"); err != nil || got != "sk-rotated" {
		t.Fatalf("rotated decrypt = %q %v", got, err)
	}

	list, err := m.List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("List = %+v %v", list, err)
	}
	if list[0] != second {
		t.Fatalf("list[0] = %+v, want %+v", list[0], second)
	}
	info, err := m.Get(ctx, "openai")
	if err != nil || info != second {
		t.Fatalf("Get = %+v %v", info, err)
	}
	if _, err := m.Get(ctx, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing Get err = %v", err)
	}
	if _, _, err := m.Decrypt(ctx, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing Decrypt err = %v", err)
	}
}

func TestTamperAndWrongKeyFailExplicitly(t *testing.T) {
	t.Parallel()
	db := openProfileDB(t)
	ctx := context.Background()
	m, _ := newSecretsManager(t, db, nil)
	if _, err := m.Set(ctx, "k", "value", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}
	// Wrong key cannot decrypt stored value.
	other, err := New(db, filepath.Join(t.TempDir(), "other.key"), nil)
	if err != nil {
		t.Fatalf("New other: %v", err)
	}
	if _, _, err := other.Decrypt(ctx, "k"); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("wrong-key decrypt err = %v, want not_configured", err)
	}
	// Tampered ciphertext fails with explicit not_configured.
	err = db.Write(ctx, func(tx storage.Tx) error {
		var ct []byte
		if err := tx.QueryRow(ctx, `SELECT ciphertext FROM secret WHERE name = ?`, "k").Scan(&ct); err != nil {
			return err
		}
		ct[len(ct)-1] ^= 0xff
		_, err := tx.Exec(ctx, `UPDATE secret SET ciphertext = ? WHERE name = ?`, ct, "k")
		return err
	})
	if err != nil {
		t.Fatalf("tamper update: %v", err)
	}
	if plain, _, err := m.Decrypt(ctx, "k"); !apperr.Is(err, apperr.CodeNotConfigured) || plain != "" {
		t.Fatalf("tampered decrypt = %q %v, want not_configured", plain, err)
	}
}

type refChecker struct {
	referenced bool
	calls      int
}

func (r *refChecker) SecretReferencedTx(_ context.Context, _ storage.Tx, _ string) (bool, error) {
	r.calls++
	return r.referenced, nil
}

func TestDeleteReferenceGuard(t *testing.T) {
	t.Parallel()
	db := openProfileDB(t)
	ctx := context.Background()
	m, _ := newSecretsManager(t, db, nil)
	if _, err := m.Set(ctx, "k", "value", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}
	checker := &refChecker{referenced: true}
	if err := m.Delete(ctx, "k", checker); !apperr.Is(err, apperr.CodeConflict) || checker.calls != 1 {
		t.Fatalf("referenced delete err = %v calls=%d", err, checker.calls)
	}
	if _, _, err := m.Decrypt(ctx, "k"); err != nil {
		t.Fatalf("secret lost after blocked delete: %v", err)
	}
	checker.referenced = false
	if err := m.Delete(ctx, "k", checker); err != nil {
		t.Fatalf("unreferenced delete: %v", err)
	}
	if err := m.Delete(ctx, "k", checker); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing delete err = %v", err)
	}
	// References field is used when refs arg is nil.
	if _, err := m.Set(ctx, "k2", "value", ""); err != nil {
		t.Fatalf("Set k2: %v", err)
	}
	m.References = &refChecker{referenced: true}
	if err := m.Delete(ctx, "k2", nil); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("wired reference delete err = %v", err)
	}
}

func TestSetAccountChangeNotifier(t *testing.T) {
	t.Parallel()
	db := openProfileDB(t)
	ctx := context.Background()
	m, _ := newSecretsManager(t, db, nil)
	var events []string
	m.SetNotifier(func(name string) { events = append(events, name) })

	// First create notifies once.
	if _, err := m.Set(ctx, "acct", "one", "alpha"); err != nil {
		t.Fatalf("Set create: %v", err)
	}
	if len(events) != 1 || events[0] != "acct" {
		t.Fatalf("create events = %v", events)
	}
	// Value rotation with the same account label keeps provider identity.
	if _, err := m.Set(ctx, "acct", "two", "alpha"); err != nil {
		t.Fatalf("Set rotate: %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("same-account rotation notified: %v", events)
	}
	// Account label change notifies.
	if _, err := m.Set(ctx, "acct", "two", "beta"); err != nil {
		t.Fatalf("Set account change: %v", err)
	}
	if len(events) != 2 || events[1] != "acct" {
		t.Fatalf("account change events = %v", events)
	}
}

func TestDeleteGuardRunsInsideTransaction(t *testing.T) {
	t.Parallel()
	db := openProfileDB(t)
	ctx := context.Background()
	m, _ := newSecretsManager(t, db, nil)
	if _, err := m.Set(ctx, "k", "v", ""); err != nil {
		t.Fatal(err)
	}
	// The checker runs within the write transaction: a checker that writes
	// through the same DB would deadlock, while a tx-using checker observes the
	// secret row before delete.
	checker := &txRefChecker{}
	if err := m.Delete(ctx, "k", checker); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if !checker.called {
		t.Fatal("reference checker was not called")
	}
}

type txRefChecker struct {
	called bool
}

func (c *txRefChecker) SecretReferencedTx(ctx context.Context, tx storage.Tx, name string) (bool, error) {
	c.called = true
	var one int
	if err := tx.QueryRow(ctx, `SELECT 1 FROM secret WHERE name = ?`, name).Scan(&one); err != nil {
		return false, err
	}
	return false, nil
}
