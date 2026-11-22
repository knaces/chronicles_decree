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
