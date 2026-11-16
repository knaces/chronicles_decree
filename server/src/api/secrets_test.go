package api_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/api"
)

// fakeChecker implements api.SecretChecker.
type fakeChecker struct {
	known map[string]bool
}

func (f fakeChecker) Exists(_ context.Context, name string) (bool, error) {
	return f.known[name], nil
}

// TestSecretReferenceValidation pins the strict policy: create/update
// reject unknown secret_name only when a checker is wired.
func TestSecretReferenceValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	// No checker: references accepted (validation disabled).
	if _, err := m.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://x/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "missing"},
	}); err != nil {
		t.Fatalf("without checker create should pass: %v", err)
	}

	// With checker: unknown rejected, known accepted.
	m.SecretChecker = fakeChecker{known: map[string]bool{"openai": true}}
	if _, err := m.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://y/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "missing"},
	}); err == nil {
		t.Fatal("create with unknown secret should fail")
	}
	created, err := m.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://z/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "openai"},
	})
	if err != nil {
		t.Fatalf("create with known secret: %v", err)
	}

	// Update to an unknown secret is rejected too.
	if _, err := m.UpdateAPI(ctx, created.ID, api.API{
		Config: &api.APIConfig{SecretName: "missing"},
	}); err == nil {
		t.Fatal("update with unknown secret should fail")
	}

	// SecretReferenced finds the reference.
	ref, err := m.SecretReferenced(ctx, "openai")
	if err != nil || !ref {
		t.Fatalf("SecretReferenced = %v, %v; want true", ref, err)
	}
	ref, err = m.SecretReferenced(ctx, "nope")
	if err != nil || ref {
		t.Fatalf("SecretReferenced(nope) = %v, %v; want false", ref, err)
	}
}

// TestListConnectionsForAPI pins the api_id filter.
func TestListConnectionsForAPI(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	a1 := newTestAPI(t, m, "chat")
	a2 := newTestAPI(t, m, "chat")
	if _, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "one", APIID: a1.ID,
	}); err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if _, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "two", APIID: a2.ID,
	}); err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	forAPI, err := m.ListConnectionsForAPI(ctx, a1.ID)
	if err != nil {
		t.Fatalf("ListConnectionsForAPI: %v", err)
	}
	if len(forAPI) != 1 || forAPI[0].Name != "one" {
		t.Fatalf("filtered list wrong: %+v", forAPI)
	}
}
