package refs_test

import (
	"reflect"
	"testing"

	"chronicles-decree/server/src/refs"
)

func TestNormalize(t *testing.T) {
	got := refs.Normalize([]string{" Mira ", "", "Jax", "Mira", "  "})
	want := []string{"Mira", "Jax"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Normalize = %#v, want %#v", got, want)
	}
}

func TestNormalizeFold(t *testing.T) {
	got := refs.NormalizeFold([]string{"Style", "style", "Lore"})
	want := []string{"Style", "Lore"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("NormalizeFold = %#v, want %#v", got, want)
	}
}

func TestMerge(t *testing.T) {
	got := refs.Merge([]string{"profile", "shared"}, nil, []string{" shared ", "chat"})
	want := []string{"profile", "shared", "chat"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Merge = %#v, want %#v", got, want)
	}
}
