package chatsettings_test

import (
	"encoding/json"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
)

type samplePatch struct {
	Enabled *bool    `json:"enabled,omitempty"`
	Count   *int     `json:"count,omitempty"`
	Text    *string  `json:"text,omitempty"`
	Clear   []string `json:"clear,omitempty"`
}

func TestKeysFromTags(t *testing.T) {
	t.Parallel()
	keys := chatsettings.Keys(samplePatch{})
	for _, want := range []string{"enabled", "count", "text"} {
		if !keys[want] {
			t.Fatalf("missing key %q in %v", want, keys)
		}
	}
	if keys["clear"] {
		t.Fatal("clear must not be a value key")
	}
}

func TestMergeSparseKeepsEarlierFields(t *testing.T) {
	t.Parallel()
	enabled := true
	count := 3
	stored, err := chatsettings.MergeJSON("", samplePatch{Enabled: &enabled}, nil)
	if err != nil {
		t.Fatalf("first merge: %v", err)
	}
	// A later sparse patch must not drop the earlier enabled flag.
	stored, err = chatsettings.MergeJSON(stored, samplePatch{Count: &count}, nil)
	if err != nil {
		t.Fatalf("second merge: %v", err)
	}
	merged, err := chatsettings.MergeJSON(stored, samplePatch{Text: strPtr("note")}, nil)
	if err != nil {
		t.Fatalf("third merge: %v", err)
	}
	got, err := decode(merged)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got["enabled"] != true || got["count"] != float64(3) || got["text"] != "note" {
		t.Fatalf("merged = %v", got)
	}
}

func TestMergeNilPatchCopiesStored(t *testing.T) {
	t.Parallel()
	stored := map[string]any{"enabled": true}
	got, err := chatsettings.Merge(stored, nil, nil)
	if err != nil {
		t.Fatalf("merge nil: %v", err)
	}
	got["enabled"] = false
	if stored["enabled"] != true {
		t.Fatalf("merge mutated stored map: %v", stored)
	}
}

func TestMergeUnknownKeyPaths(t *testing.T) {
	t.Parallel()
	if _, err := chatsettings.Merge(nil, samplePatch{Text: strPtr("x")}, []string{"bogus"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown clear = %v", err)
	}
	if _, err := chatsettings.Merge(nil, map[string]any{"bogus": 1}, nil); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown value = %v", err)
	}
}

func TestMergeClearWins(t *testing.T) {
	t.Parallel()
	enabled := true
	count := 3
	stored, err := chatsettings.MergeJSON("", samplePatch{Enabled: &enabled, Count: &count}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	// clear wins even when the same patch carries a value.
	stored, err = chatsettings.MergeJSON(stored, samplePatch{Count: &count, Clear: []string{"enabled", "count"}}, []string{"enabled", "count"})
	if err != nil {
		t.Fatalf("clear merge: %v", err)
	}
	got, err := decode(stored)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if _, ok := got["enabled"]; ok {
		t.Fatalf("enabled should be cleared: %v", got)
	}
	if _, ok := got["count"]; ok {
		t.Fatalf("count should be cleared: %v", got)
	}
}

func TestMergeRejectsUnknownKeys(t *testing.T) {
	t.Parallel()
	if _, err := chatsettings.MergeJSON("", samplePatch{}, []string{"nope"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown clear key = %v, want validation", err)
	}
	if _, err := chatsettings.MergeJSON(`{"legacy":1}`, samplePatch{Text: strPtr("x")}, nil); err != nil {
		t.Fatalf("stored unknown keys must be tolerated: %v", err)
	}
	if _, err := chatsettings.MergeJSON(`not json`, samplePatch{}, nil); err == nil {
		t.Fatal("corrupt stored override should error")
	}
}

func TestMergePreservesUnrelatedStoredKeys(t *testing.T) {
	t.Parallel()
	stored, err := chatsettings.MergeJSON(`{"legacy":1}`, samplePatch{Text: strPtr("x")}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	got, err := decode(stored)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got["legacy"] != float64(1) || got["text"] != "x" {
		t.Fatalf("merged = %v", got)
	}
}

func strPtr(s string) *string { return &s }

func decode(raw string) (map[string]any, error) {
	var out map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, err
	}
	return out, nil
}
