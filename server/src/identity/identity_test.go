package identity_test

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
)

// TestDateCode pins the documented vectors. The code is one per UTC day:
// base36((YY*366)+dayOfYear).
func TestDateCode(t *testing.T) {
	t.Parallel()
	cases := []struct {
		date string
		want string
	}{
		{"2026-01-01", "7CD"},
		{"2026-11-15", "7L7"},
		{"2026-12-31", "7MH"},
		{"2027-01-01", "7MJ"},
		{"2030-06-15", "8LM"},
		{"2100-01-01", "001"}, // YY rollover: zero-padded, never shorter
	}
	for _, tc := range cases {
		d, err := time.Parse("2006-01-02", tc.date)
		if err != nil {
			t.Fatalf("parse %s: %v", tc.date, err)
		}
		if got := identity.DateCode(d); got != tc.want {
			t.Errorf("DateCode(%s) = %q, want %q", tc.date, got, tc.want)
		}
	}
	// UTC, not local: 00:30 at +01:00 is still the previous UTC day.
	loc := time.FixedZone("X", 3600)
	local := time.Date(2026, 11, 15, 0, 30, 0, 0, loc)
	if got := identity.DateCode(local); got != "7L6" {
		t.Errorf("DateCode(local) = %q, want UTC 7L6 (previous UTC day)", got)
	}
}

// TestCreatedAt pins the reverse mapping of the date code, including the
// duplicate slot and the day-366 leap rollover.
func TestCreatedAt(t *testing.T) {
	t.Parallel()
	for _, date := range []string{
		"2024-02-29", "2024-12-31", "2026-01-01", "2026-11-15", "2026-12-31", "2027-01-01",
	} {
		d, err := time.Parse("2006-01-02", date)
		if err != nil {
			t.Fatalf("parse %s: %v", date, err)
		}
		name := identity.Canonical(identity.DateCode(d), "Mira")
		got, ok := identity.CreatedAt(name)
		if !ok || got.Format("2006-01-02") != date {
			t.Errorf("CreatedAt(%q) = %s, %v; want %s", name, got.Format("2006-01-02"), ok, date)
		}
	}
	if got, ok := identity.CreatedAt("7L70_Mira"); !ok || got.Format("2006-01-02") != "2026-11-15" {
		t.Fatalf("slot name = %s, %v", got.Format("2006-01-02"), ok)
	}
	if _, ok := identity.CreatedAt("Mira"); ok {
		t.Fatal("plain name reported a date")
	}
	if _, ok := identity.CreatedAt("7MI_Mira"); ok {
		t.Fatal("day-366 code for a non-leap year reported a date")
	}
}

// TestEnsureCanonical pins the import rule: a prefixed name keeps its code,
// a plain name takes the day prefix, and the display is always stripped.
func TestEnsureCanonical(t *testing.T) {
	t.Parallel()
	now, err := time.Parse("2006-01-02", "2026-11-21")
	if err != nil {
		t.Fatal(err)
	}
	code := identity.Prefix(now)
	if name, display := identity.EnsureCanonical(now, "Mira"); name != code+"_Mira" || display != "Mira" {
		t.Fatalf("plain = %q, %q", name, display)
	}
	if name, display := identity.EnsureCanonical(now, "7L7_Mira"); name != "7L7_Mira" || display != "Mira" {
		t.Fatalf("prefixed = %q, %q", name, display)
	}
	if got := identity.KeepCode("7L7", now); got != "7L7" {
		t.Fatalf("KeepCode(existing) = %q", got)
	}
	if got := identity.KeepCode("", now); got != code {
		t.Fatalf("KeepCode(empty) = %q, want %q", got, code)
	}
}

func TestDisplayAndPrefix(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, display, prefix, code string
		has                         bool
	}{
		{"7L7_Mira", "Mira", "7L7_", "7L7", true},
		{"7L70_Mira", "Mira", "7L70_", "7L70", true},
		{"7L7@_Mira", "Mira", "7L7@_", "7L7@", true},
		{"7MH_CYOA", "CYOA", "7MH_", "7MH", true},
		{"Mira", "Mira", "", "", false},
		// Anchored: a mid-string token is not a prefix.
		{"The ABC_ Files", "The ABC_ Files", "", "", false},
		{"7L7A", "7L7A", "", "", false}, // no separator
	}
	for _, tc := range cases {
		if got := identity.DisplayName(tc.name); got != tc.display {
			t.Errorf("DisplayName(%q) = %q, want %q", tc.name, got, tc.display)
		}
		if got := identity.PrefixOf(tc.name); got != tc.prefix {
			t.Errorf("PrefixOf(%q) = %q, want %q", tc.name, got, tc.prefix)
		}
		if got := identity.CodeOf(tc.name); got != tc.code {
			t.Errorf("CodeOf(%q) = %q, want %q", tc.name, got, tc.code)
		}
		if got := identity.HasPrefix(tc.name); got != tc.has {
			t.Errorf("HasPrefix(%q) = %v, want %v", tc.name, got, tc.has)
		}
	}
}

func TestValidateDisplay(t *testing.T) {
	t.Parallel()
	bad := []string{"", "   ", "NPC_Bob", "7L7_Mira", "7L7A_Foo", "7L7@_Foo"}
	for _, name := range bad {
		if err := identity.ValidateDisplay(name); !errors.Is(err, apperr.ErrValidation) {
			t.Errorf("ValidateDisplay(%q) = %v, want validation error", name, err)
		}
	}
	good := []string{"Mira", "The ABC_ Files", "CYOA 2", "Ünïcode"}
	for _, name := range good {
		if err := identity.ValidateDisplay(name); err != nil {
			t.Errorf("ValidateDisplay(%q) = %v, want nil", name, err)
		}
	}
}

// TestAllocate walks the slot order: plain code first, then 0-9, @, A-Z.
func TestAllocate(t *testing.T) {
	t.Parallel()
	taken := map[string]bool{}
	isTaken := func(name string) bool { return taken[name] }

	first, err := identity.Allocate("7L7", "Mira", isTaken)
	if err != nil || first != "7L7_Mira" {
		t.Fatalf("first = %q, %v", first, err)
	}
	taken[first] = true

	next, err := identity.Allocate("7L7", "Mira", isTaken)
	if err != nil || next != "7L70_Mira" {
		t.Fatalf("second = %q, %v", next, err)
	}
	taken[next] = true

	// Walk the rest of the alphabet and pin the '@' slot transition.
	symbols := "0123456789@ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	for _, sym := range symbols[1:] {
		name, err := identity.Allocate("7L7", "Mira", isTaken)
		if err != nil {
			t.Fatalf("allocate after %q: %v", sym, err)
		}
		want := "7L7" + string(sym) + "_Mira"
		if name != want {
			t.Fatalf("allocated %q, want %q", name, want)
		}
		taken[name] = true
	}

	if _, err := identity.Allocate("7L7", "Mira", isTaken); !errors.Is(err, apperr.ErrConflict) {
		t.Fatalf("exhausted Allocate = %v, want conflict", err)
	}
}

func TestCompareVersions(t *testing.T) {
	t.Parallel()
	cases := []struct {
		a, b string
		cmp  int
		ok   bool
	}{
		{"1.2.10", "1.2.9", 1, true},
		{"1.2", "1.2.0", 0, true},
		{"v1.0", "1.0", 0, true},
		{"0.9", "1", -1, true},
		{"1.0-beta", "1.0", 0, false},
		{"", "", 0, false},
	}
	for _, tc := range cases {
		cmp, ok := identity.CompareVersions(tc.a, tc.b)
		if cmp != tc.cmp || ok != tc.ok {
			t.Errorf("CompareVersions(%q,%q) = %d,%v; want %d,%v",
				tc.a, tc.b, cmp, ok, tc.cmp, tc.ok)
		}
	}
}

func TestNextVersion(t *testing.T) {
	t.Parallel()
	cases := []struct {
		in, want string
		ok       bool
	}{
		{"1.2", "1.3", true},
		{"1.2.0", "1.2.1", true},
		{"v2", "v3", true},
		{" 1.0 ", "1.1", true},
		{"draft", "draft", false},
		{"1.0-beta", "1.0-beta", false},
		{"", "", false},
	}
	for _, tc := range cases {
		got, ok := identity.NextVersion(tc.in)
		if got != tc.want || ok != tc.ok {
			t.Errorf("NextVersion(%q) = %q,%v; want %q,%v", tc.in, got, ok, tc.want, tc.ok)
		}
	}
}

func TestFingerprint(t *testing.T) {
	t.Parallel()
	a := map[string]any{"name": "Mira", "tags": []string{"scout"}, "n": 1}
	b := map[string]any{"n": 1, "tags": []string{"scout"}, "name": "Mira"} // different insertion order
	same, err := identity.Same(a, b)
	if err != nil || !same {
		t.Fatalf("Same(same content) = %v, %v", same, err)
	}
	c := map[string]any{"name": "Mira", "tags": []string{"scout"}, "n": 2}
	same, err = identity.Same(a, c)
	if err != nil || same {
		t.Fatalf("Same(changed content) = %v, %v", same, err)
	}
	// Round-tripped JSON with different whitespace must match.
	var decoded map[string]any
	if err := json.Unmarshal([]byte(`{ "n":1, "name":"Mira", "tags":["scout"] }`), &decoded); err != nil {
		t.Fatal(err)
	}
	same, err = identity.Same(a, decoded)
	if err != nil || !same {
		t.Fatalf("Same(round-trip) = %v, %v", same, err)
	}
}
