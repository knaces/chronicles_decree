package values

import (
	"encoding/json"
	"math"
	"reflect"
	"testing"
)

func TestCloneSliceAndMapPolicies(t *testing.T) {
	if got := CloneSlice([]string(nil)); got != nil {
		t.Fatalf("CloneSlice(nil) = %#v, want nil", got)
	}
	inSlice := []string{"a", "b"}
	gotSlice := CloneSlice(inSlice)
	if !reflect.DeepEqual(gotSlice, inSlice) {
		t.Fatalf("CloneSlice = %#v", gotSlice)
	}
	gotSlice[0] = "x"
	if inSlice[0] != "a" {
		t.Fatal("CloneSlice aliased input")
	}

	nonNilSlice := CloneSliceNonNil([]string(nil))
	if nonNilSlice == nil || len(nonNilSlice) != 0 {
		t.Fatalf("CloneSliceNonNil(nil) = %#v, want empty non-nil", nonNilSlice)
	}

	if got := CloneMap(map[string]bool(nil)); got != nil {
		t.Fatalf("CloneMap(nil) = %#v, want nil", got)
	}
	inMap := map[string]bool{"a": true}
	gotMap := CloneMap(inMap)
	if !reflect.DeepEqual(gotMap, inMap) {
		t.Fatalf("CloneMap = %#v", gotMap)
	}
	gotMap["a"] = false
	if !inMap["a"] {
		t.Fatal("CloneMap aliased input")
	}

	nonNilMap := CloneMapNonNil(map[string]bool(nil))
	if nonNilMap == nil || len(nonNilMap) != 0 {
		t.Fatalf("CloneMapNonNil(nil) = %#v, want empty non-nil", nonNilMap)
	}
}

func TestCloneJSONVariants(t *testing.T) {
	if got := CloneJSONMap(nil); got != nil {
		t.Fatalf("CloneJSONMap(nil) = %#v, want nil", got)
	}
	if got := CloneJSONMapNonNil(nil); got == nil || len(got) != 0 {
		t.Fatalf("CloneJSONMapNonNil(nil) = %#v, want empty non-nil", got)
	}

	src := map[string]any{
		"nested": map[string]any{"k": "v"},
		"list":   []any{map[string]any{"n": 1.0}, "s"},
		"scalar": 42,
	}
	cloned := CloneJSONMap(src)
	if !reflect.DeepEqual(cloned, src) {
		t.Fatalf("CloneJSONMap = %#v, want %#v", cloned, src)
	}
	cloned["nested"].(map[string]any)["k"] = "changed"
	cloned["list"].([]any)[0].(map[string]any)["n"] = 2.0
	cloned["list"].([]any)[1] = "changed"
	if src["nested"].(map[string]any)["k"] != "v" ||
		src["list"].([]any)[0].(map[string]any)["n"] != 1.0 ||
		src["list"].([]any)[1] != "s" {
		t.Fatalf("CloneJSONMap aliased nested input: %#v", src)
	}
	if got, ok := CloneJSONValue("scalar").(string); !ok || got != "scalar" {
		t.Fatalf("CloneJSONValue(scalar) = %#v", got)
	}
}

func TestIntValue(t *testing.T) {
	good := []struct {
		in   any
		want int
	}{
		{int(7), 7},
		{int8(-3), -3},
		{int16(4), 4},
		{int32(-5), -5},
		{int64(9), 9},
		{uint(2), 2},
		{uint8(3), 3},
		{uint16(4), 4},
		{uint32(5), 5},
		{uint64(6), 6},
		{float32(8), 8},
		{float64(-9), -9},
		{json.Number("4096"), 4096},
		{json.Number("12.0"), 12},
	}
	for _, tc := range good {
		got, ok := IntValue(tc.in)
		if !ok || got != tc.want {
			t.Fatalf("IntValue(%#v) = %d, %v; want %d, true", tc.in, got, ok, tc.want)
		}
	}
	bad := []any{
		"1", true, nil, struct{}{},
		float64(1.5), float32(1.5),
		math.NaN(), math.Inf(1),
		uint64(math.MaxUint64),
		json.Number("bad"), json.Number("1.5"),
	}
	for _, in := range bad {
		if got, ok := IntValue(in); ok {
			t.Fatalf("IntValue(%#v) = %d, true; want false", in, got)
		}
	}
}

func TestStringSliceValue(t *testing.T) {
	if got := StringSliceValue([]string{"a"}); !reflect.DeepEqual(got, []string{"a"}) {
		t.Fatalf("StringSliceValue([]string) = %#v", got)
	}
	if got := StringSliceValue([]any{"a", "b"}); !reflect.DeepEqual(got, []string{"a", "b"}) {
		t.Fatalf("StringSliceValue([]any) = %#v", got)
	}
	if got := StringSliceValue([]any{}); got == nil || len(got) != 0 {
		t.Fatalf("StringSliceValue(empty) = %#v, want empty non-nil", got)
	}
	if got := StringSliceValue([]any{"a", 1}); got != nil {
		t.Fatalf("StringSliceValue(mixed) = %#v, want nil", got)
	}
	for _, in := range []any{nil, "a", 1, map[string]any{}} {
		if got := StringSliceValue(in); got != nil {
			t.Fatalf("StringSliceValue(%#v) = %#v, want nil", in, got)
		}
	}
}

func TestNormalizeAndMergeRefs(t *testing.T) {
	got := NormalizeRefs([]string{" a ", "", "b", "a", "  "})
	if want := []string{"a", "b"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("NormalizeRefs = %#v, want %#v", got, want)
	}
	if got := NormalizeRefs(nil); got == nil || len(got) != 0 {
		t.Fatalf("NormalizeRefs(nil) = %#v, want empty non-nil", got)
	}
	merged := MergeRefs([]string{" p1 ", "p2", ""}, []string{"p2", " p3 ", "p1"})
	if want := []string{"p1", "p2", "p3"}; !reflect.DeepEqual(merged, want) {
		t.Fatalf("MergeRefs = %#v, want %#v", merged, want)
	}
	if got := MergeRefs(nil, nil); got == nil || len(got) != 0 {
		t.Fatalf("MergeRefs(nil, nil) = %#v, want empty non-nil", got)
	}
}
