package lore_test

import (
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func rawSpec(t *testing.T, s lore.Spec) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func decodeSpec(t *testing.T, raw json.RawMessage) lore.Spec {
	t.Helper()
	var s lore.Spec
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestCompressionTextSelectsEntries(t *testing.T) {
	off := false
	for name, tc := range map[string]struct {
		spec lore.Spec
		want bool
	}{
		"eligible":   {lore.Spec{Description: "a long enough text"}, true},
		"short":      {lore.Spec{Description: "short"}, false},
		"disabled":   {lore.Spec{Description: "a long enough text", Enabled: &off}, false},
		"compressed": {lore.Spec{Description: "a long enough text", Compressed: "text"}, false},
		"macro":      {lore.Spec{Description: "a long text about {{self}}"}, false},
	} {
		if _, ok := lore.CompressionText(rawSpec(t, tc.spec), 10); ok != tc.want {
			t.Errorf("%s: eligible = %v, want %v", name, ok, tc.want)
		}
	}
}

func TestCompressedTextFollowsDescription(t *testing.T) {
	stored := rawSpec(t, lore.Spec{Description: "the original"})
	if _, ok, err := lore.SetCompressed(stored, "another text", "short", "m", 5); ok || err != nil {
		t.Fatalf("stale source: ok=%v err=%v", ok, err)
	}
	stored, ok, err := lore.SetCompressed(stored, "the original", "short", "m", 5)
	if !ok || err != nil {
		t.Fatalf("write: ok=%v err=%v", ok, err)
	}
	priority := 3
	kept, err := lore.CarryCompressed(stored, rawSpec(t, lore.Spec{Description: "the original", Priority: &priority}))
	if s := decodeSpec(t, kept); err != nil || s.Compressed != "short" || s.CompressedAt != 5 || s.CompressedModel != "m" || *s.Priority != 3 {
		t.Fatalf("same description: %+v, %v", s, err)
	}
	cleared, err := lore.CarryCompressed(stored, rawSpec(t, lore.Spec{Description: "edited", Compressed: "short", CompressedAt: 5, CompressedModel: "m"}))
	if s := decodeSpec(t, cleared); err != nil || s.Compressed != "" || s.CompressedAt != 0 || s.CompressedModel != "" {
		t.Fatalf("edited description: %+v, %v", s, err)
	}
	if got := string(lore.WithoutCompressed(stored)); got != string(rawSpec(t, lore.Spec{Description: "the original"})) {
		t.Fatalf("without compressed = %s", got)
	}
}
