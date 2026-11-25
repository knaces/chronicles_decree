package sparse_test

import (
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/sparse"
)

func TestMergeTyped(t *testing.T) {
	t.Parallel()
	known := map[string]bool{"a": true, "b": true}
	got, err := sparse.Merge(map[string]any{"a": 1, "b": 2}, map[string]any{"a": 3}, []string{"b"}, known, known)
	if err != nil {
		t.Fatalf("Merge: %v", err)
	}
	if got["a"] != 3 {
		t.Fatalf("a = %v", got["a"])
	}
	if _, ok := got["b"]; ok {
		t.Fatalf("clear did not remove b: %+v", got)
	}
	if _, err := sparse.Merge(nil, map[string]any{"x": 1}, nil, known, known); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown value = %v", err)
	}
	if _, err := sparse.Merge(nil, nil, []string{"x"}, known, known); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown clear = %v", err)
	}
}

func TestMergeUntyped(t *testing.T) {
	t.Parallel()
	known := map[string]bool{"ui": true}
	// A new domain is allowed (the profile config is an escape hatch) but its
	// clear name is still validated against the known list.
	got, err := sparse.Merge(map[string]any{"ui": 1}, map[string]any{"future": 2}, nil, nil, known)
	if err != nil {
		t.Fatalf("untyped merge: %v", err)
	}
	if got["future"] != 2 {
		t.Fatalf("future = %v", got["future"])
	}
	if _, err := sparse.Merge(nil, nil, []string{"typo"}, nil, known); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("untyped clear typo = %v", err)
	}
}

func TestMergeClearWinsOverValue(t *testing.T) {
	t.Parallel()
	known := map[string]bool{"a": true}
	got, err := sparse.Merge(map[string]any{"a": 1}, map[string]any{"a": 2}, []string{"a"}, known, known)
	if err != nil {
		t.Fatalf("Merge: %v", err)
	}
	if _, ok := got["a"]; ok {
		t.Fatalf("clear should win: %+v", got)
	}
}

// TestMergeDeepObjectsMerge pins the profile write rule: a partial domain patch
// keeps every sibling, including nested objects, so a materialized seed value
// is never erased by a one-field write.
func TestMergeDeepObjectsMerge(t *testing.T) {
	t.Parallel()
	stored := map[string]any{
		"image": map[string]any{"image_width": 1024, "image_height": 1024, "image_steps": 28},
		"generation": map[string]any{
			"global_queue_max": 32,
			"adaptive":         map[string]any{"enabled": true, "pool_max": 32},
		},
	}
	got, err := sparse.MergeDeep(stored, map[string]any{
		"image":      map[string]any{"image_steps": 40},
		"generation": map[string]any{"adaptive": map[string]any{"pool_max": 16}},
	}, nil, nil, nil)
	if err != nil {
		t.Fatalf("MergeDeep: %v", err)
	}
	image := got["image"].(map[string]any)
	if image["image_width"] != 1024 || image["image_height"] != 1024 || image["image_steps"] != 40 {
		t.Fatalf("image = %#v", image)
	}
	adaptive := got["generation"].(map[string]any)["adaptive"].(map[string]any)
	if adaptive["enabled"] != true || adaptive["pool_max"] != 16 {
		t.Fatalf("adaptive = %#v", adaptive)
	}
	// The stored map must not alias the result.
	stored["image"].(map[string]any)["image_width"] = 1
	if image["image_width"] != 1024 {
		t.Fatalf("result aliases stored: %#v", image)
	}
}

// TestMergeDeepReplaceAndDelete pins null-deletes and array/scalar replacement.
func TestMergeDeepReplaceAndDelete(t *testing.T) {
	t.Parallel()
	stored := map[string]any{
		"characters": []any{"a", "b"},
		"image":      map[string]any{"image_width": 1024, "focus": "free"},
	}
	got, err := sparse.MergeDeep(stored, map[string]any{
		"characters": []any{"c"},
		"image":      map[string]any{"image_width": nil},
	}, nil, nil, nil)
	if err != nil {
		t.Fatalf("MergeDeep: %v", err)
	}
	if list, ok := got["characters"].([]any); !ok || len(list) != 1 || list[0] != "c" {
		t.Fatalf("characters = %#v", got["characters"])
	}
	image := got["image"].(map[string]any)
	if _, ok := image["image_width"]; ok {
		t.Fatalf("null did not delete: %#v", image)
	}
	if image["focus"] != "free" {
		t.Fatalf("sibling dropped: %#v", image)
	}
}

// TestMergeDeepClear pins top-level and dotted clear, including clear-wins.
func TestMergeDeepClear(t *testing.T) {
	t.Parallel()
	known := map[string]bool{"image": true}
	stored := map[string]any{
		"image": map[string]any{"image_width": 1024, "image_steps": 28},
		"party": map[string]any{"chain_limit": 4},
	}
	got, err := sparse.MergeDeep(stored, map[string]any{
		"image": map[string]any{"image_steps": 40},
	}, []string{"image.image_steps"}, nil, known)
	if err != nil {
		t.Fatalf("MergeDeep: %v", err)
	}
	image := got["image"].(map[string]any)
	if _, ok := image["image_steps"]; ok {
		t.Fatalf("dotted clear lost to value patch: %#v", image)
	}
	if image["image_width"] != 1024 {
		t.Fatalf("sibling dropped: %#v", image)
	}
	if _, ok := got["party"]; !ok {
		t.Fatalf("top-level sibling dropped: %#v", got)
	}

	got, err = sparse.MergeDeep(stored, nil, []string{"image"}, nil, known)
	if err != nil {
		t.Fatalf("top-level clear: %v", err)
	}
	if _, ok := got["image"]; ok {
		t.Fatalf("top-level clear failed: %#v", got)
	}

	if _, err := sparse.MergeDeep(stored, nil, []string{"nope"}, nil, known); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown clear = %v", err)
	}
	if _, err := sparse.MergeDeep(stored, nil, []string{"nope.leaf"}, nil, known); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown dotted clear = %v", err)
	}
}
