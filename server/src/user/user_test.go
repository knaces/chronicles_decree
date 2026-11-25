package user_test

import (
	"context"
	"fmt"
	"sync"
	"testing"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

func newStack(t *testing.T) (*user.Manager, *storage.Manager) {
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
	return user.New(store), store
}

// TestProfileRoundTrip pins update -> get with config JSON.
func TestProfileRoundTrip(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	ctx := context.Background()

	// First boot: empty profile, no error.
	empty, err := m.Get(ctx)
	if err != nil {
		t.Fatalf("Get (empty): %v", err)
	}
	if empty.Name != "" {
		t.Fatalf("empty profile name = %q", empty.Name)
	}

	updated, err := m.Update(ctx, user.Profile{
		Name: "  Knace  ",
		Note: "meta only",
		Config: map[string]any{
			"promptbook": []any{"core-style"},
		},
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Name != "Knace" {
		t.Fatalf("name not trimmed: %q", updated.Name)
	}
	if updated.Config["promptbook"] == nil {
		t.Fatalf("config lost: %+v", updated.Config)
	}

	got, err := m.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got.Name != "Knace" || got.Note != "meta only" {
		t.Fatalf("round-trip wrong: %+v", got)
	}
	if refs, ok := got.Config["promptbook"].([]any); !ok || len(refs) != 1 {
		t.Fatalf("config round-trip wrong: %#v", got.Config)
	}
}

// TestPatchSparse pins the shared sparse policy: new config domains are
// tolerated, but a clear-name typo is rejected and clear removes the key.
func TestPatchSparse(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	ctx := context.Background()
	if _, err := m.Update(ctx, user.Profile{
		Name: "Knace",
		Config: map[string]any{
			"ui": map[string]any{"radius": 6},
		},
	}); err != nil {
		t.Fatalf("Update: %v", err)
	}
	got, err := m.Patch(ctx, user.ProfilePatch{Config: map[string]any{"future": 1}})
	if err != nil {
		t.Fatalf("Patch new domain: %v", err)
	}
	if got.Config["future"] != float64(1) && got.Config["future"] != 1 {
		t.Fatalf("new domain not stored: %#v", got.Config)
	}
	if _, err := m.Patch(ctx, user.ProfilePatch{Clear: []string{"typo"}}); err == nil {
		t.Fatal("clear typo should fail")
	}
	got, err = m.Patch(ctx, user.ProfilePatch{Clear: []string{"ui"}})
	if err != nil {
		t.Fatalf("Patch clear ui: %v", err)
	}
	if _, ok := got.Config["ui"]; ok {
		t.Fatalf("ui not cleared: %#v", got.Config)
	}
}

// TestUpdateValidation pins the name requirement.
func TestUpdateValidation(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	if _, err := m.Update(context.Background(), user.Profile{Name: "   "}); err == nil {
		t.Fatal("empty name should fail")
	}
}

// TestConcurrentPatchKeepsAllDomains pins B-06: parallel sparse patches of
// different config domains all survive because each read/merge/write runs in
// one transaction.
func TestConcurrentPatchKeepsAllDomains(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	ctx := context.Background()
	if _, err := m.Update(ctx, user.Profile{Name: "Knace"}); err != nil {
		t.Fatalf("Update: %v", err)
	}
	const writers = 8
	var wg sync.WaitGroup
	errs := make(chan error, writers)
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			domain := fmt.Sprintf("domain%d", i)
			if _, err := m.Patch(ctx, user.ProfilePatch{
				Config: map[string]any{domain: map[string]any{"writer": i}},
			}); err != nil {
				errs <- fmt.Errorf("patch %s: %w", domain, err)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	got, err := m.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	for i := 0; i < writers; i++ {
		domain := fmt.Sprintf("domain%d", i)
		if _, ok := got.Config[domain]; !ok {
			t.Errorf("domain %s dropped: %#v", domain, got.Config)
		}
	}
}

// TestPatchMergesDomainLeaves pins the profile write contract: a partial domain
// patch keeps its siblings (materialized seeds must survive one-field writes),
// a dotted clear removes one leaf, and a null deletes a leaf.
func TestPatchMergesDomainLeaves(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	ctx := context.Background()
	if _, err := m.Update(ctx, user.Profile{
		Name: "User",
		Config: map[string]any{
			"image": map[string]any{
				"image_width": float64(1024), "image_height": float64(1024),
				"image_steps": float64(28),
			},
		},
	}); err != nil {
		t.Fatalf("Update: %v", err)
	}

	got, err := m.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_steps": float64(40)},
	}})
	if err != nil {
		t.Fatalf("Patch: %v", err)
	}
	image := got.Config["image"].(map[string]any)
	if image["image_width"] != float64(1024) || image["image_height"] != float64(1024) {
		t.Fatalf("siblings dropped: %#v", image)
	}
	if image["image_steps"] != float64(40) {
		t.Fatalf("leaf not written: %#v", image)
	}

	got, err = m.Patch(ctx, user.ProfilePatch{Clear: []string{"image.image_steps"}})
	if err != nil {
		t.Fatalf("Patch clear leaf: %v", err)
	}
	image = got.Config["image"].(map[string]any)
	if _, ok := image["image_steps"]; ok {
		t.Fatalf("dotted clear failed: %#v", image)
	}
	if image["image_width"] != float64(1024) {
		t.Fatalf("clear dropped siblings: %#v", image)
	}

	got, err = m.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_height": nil},
	}})
	if err != nil {
		t.Fatalf("Patch null: %v", err)
	}
	image = got.Config["image"].(map[string]any)
	if _, ok := image["image_height"]; ok {
		t.Fatalf("null did not delete: %#v", image)
	}
	if _, ok := got.Config["image"]; !ok {
		t.Fatalf("domain dropped: %#v", got.Config)
	}
}
