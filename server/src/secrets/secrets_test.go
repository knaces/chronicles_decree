package secrets_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/secrets"
	"chronicles-decree/server/src/storage"
)

func newStack(t *testing.T) (*secrets.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	m, err := secrets.New(store, filepath.Join(t.TempDir(), "secret.key"))
	if err != nil {
		t.Fatalf("secrets.New: %v", err)
	}
	return m, store
}

// TestSecretRoundTrip pins encrypt/decrypt/list/delete.
func TestSecretRoundTrip(t *testing.T) {
	t.Parallel()
	m, store := newStack(t)
	ctx := context.Background()

	if err := m.Set(ctx, "openai", "sk-test-123", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}
	got, err := m.Get(ctx, "openai")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got != "sk-test-123" {
		t.Fatalf("Get = %q", got)
	}
	// Accounts are normalized to lowercase alphanumeric.
	if err := m.Set(ctx, "work", "sk-work", "WorkEU"); err != nil {
		t.Fatalf("Set account: %v", err)
	}
	if acct, err := m.Account(ctx, "work"); err != nil || acct != "workeu" {
		t.Fatalf("account = %q, %v", acct, err)
	}
	if err := m.Set(ctx, "bad", "x", "work-eu"); err == nil {
		t.Fatal("invalid account should fail")
	}

	// Ciphertext at rest is not the plaintext.
	rec, err := store.GetSecret(ctx, "openai")
	if err != nil {
		t.Fatalf("storage GetSecret: %v", err)
	}
	if rec.Secret == "sk-test-123" || rec.Salt == "" {
		t.Fatalf("secret stored in plaintext: %+v", rec)
	}

	// List returns names only.
	names, err := m.List(ctx)
	if err != nil || len(names) != 2 || names[0].Name != "openai" || names[0].Account != "" ||
		names[1].Name != "work" || names[1].Account != "workeu" {
		t.Fatalf("List = %v, %v", names, err)
	}

	// Overwrite (rotation) works.
	if err := m.Set(ctx, "openai", "sk-new-456", ""); err != nil {
		t.Fatalf("Set rotate: %v", err)
	}
	if got, _ := m.Get(ctx, "openai"); got != "sk-new-456" {
		t.Fatalf("rotated Get = %q", got)
	}

	// Delete, then missing.
	if err := m.Delete(ctx, "openai"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := m.Get(ctx, "openai"); !errors.Is(err, secrets.ErrNotFound) {
		t.Fatalf("Get after delete = %v, want ErrNotFound", err)
	}
}

// TestWrongKeyFails pins that a different master key cannot decrypt.
func TestWrongKeyFails(t *testing.T) {
	t.Parallel()
	m, store := newStack(t)
	ctx := context.Background()
	if err := m.Set(ctx, "k", "value", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}

	other, err := secrets.New(store, filepath.Join(t.TempDir(), "other.key"))
	if err != nil {
		t.Fatalf("New other: %v", err)
	}
	if _, err := other.Get(ctx, "k"); !errors.Is(err, secrets.ErrDecrypt) {
		t.Fatalf("wrong key Get = %v, want ErrDecrypt", err)
	}
}

// TestTamperedBlobFails pins GCM integrity.
func TestTamperedBlobFails(t *testing.T) {
	t.Parallel()
	m, store := newStack(t)
	ctx := context.Background()
	if err := m.Set(ctx, "k", "value", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}
	rec, err := store.GetSecret(ctx, "k")
	if err != nil {
		t.Fatalf("GetSecret: %v", err)
	}
	if err := store.PutSecret(ctx, "k", rec.Account, rec.Secret[:len(rec.Secret)-4]+"AAAA", rec.Salt); err != nil {
		t.Fatalf("tamper: %v", err)
	}
	if _, err := m.Get(ctx, "k"); !errors.Is(err, secrets.ErrDecrypt) {
		t.Fatalf("tampered Get = %v, want ErrDecrypt", err)
	}
}

// TestDeleteGuard pins the reference guard.
func TestDeleteGuard(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	ctx := context.Background()
	if err := m.Set(ctx, "k", "value", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}
	m.References = fakeRefs{referenced: true}
	if err := m.Delete(ctx, "k"); !errors.Is(err, secrets.ErrInUse) {
		t.Fatalf("guarded Delete = %v, want ErrInUse", err)
	}
	m.References = fakeRefs{referenced: false}
	if err := m.Delete(ctx, "k"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
}

// TestStrictReferencePolicy is the integration pin: an api created
// against a real secret cannot be left dangling by deleting it.
func TestStrictReferencePolicy(t *testing.T) {
	t.Parallel()
	m, store := newStack(t)
	ctx := context.Background()
	apis := api.New(store)
	apis.SecretChecker = m
	m.References = apis

	if _, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://api.openai.com/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "openai"},
	}); err == nil {
		t.Fatal("CreateAPI with unknown secret should fail")
	}

	if err := m.Set(ctx, "openai", "sk-1", ""); err != nil {
		t.Fatalf("Set: %v", err)
	}
	created, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://api.openai.com/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "openai"},
	})
	if err != nil {
		t.Fatalf("CreateAPI with secret: %v", err)
	}

	if err := m.Delete(ctx, "openai"); !errors.Is(err, secrets.ErrInUse) {
		t.Fatalf("Delete referenced secret = %v, want ErrInUse", err)
	}

	// Drop the reference, then delete succeeds.
	if _, err := apis.UpdateAPI(ctx, created.ID, api.API{
		Config: &api.APIConfig{},
	}); err != nil {
		t.Fatalf("UpdateAPI: %v", err)
	}
	if err := m.Delete(ctx, "openai"); err != nil {
		t.Fatalf("Delete after unlink: %v", err)
	}
}

// fakeRefs implements secrets.ReferenceChecker.
type fakeRefs struct{ referenced bool }

func (f fakeRefs) SecretReferenced(context.Context, string) (bool, error) {
	return f.referenced, nil
}
