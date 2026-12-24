package identity_test

import (
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
)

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
		{"2100-01-01", "001"},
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
	loc := time.FixedZone("X", 3600)
	local := time.Date(2026, 11, 15, 0, 30, 0, 0, loc)
	if got := identity.DateCode(local); got != "7L6" {
		t.Errorf("DateCode(local) = %q, want 7L6", got)
	}
}

func TestCreatedAt(t *testing.T) {
	t.Parallel()
	for _, date := range []string{
		"2024-02-29", "2024-12-31", "2026-01-01", "2026-11-15", "2026-12-31", "2027-01-01",
	} {
		d, err := time.Parse("2006-01-02", date)
		if err != nil {
			t.Fatal(err)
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

func TestCreatedDateCodeParity(t *testing.T) {
	t.Parallel()
	for _, date := range []string{"2000-01-01", "2024-02-29", "2026-11-15", "2096-12-31", "2099-12-31"} {
		code, err := identity.CodeForDate(date)
		if err != nil {
			t.Fatalf("CodeForDate(%s): %v", date, err)
		}
		parsed, err := time.Parse("2006-01-02", date)
		if err != nil {
			t.Fatal(err)
		}
		if want := identity.DateCode(parsed); code != want {
			t.Fatalf("CodeForDate(%s) = %q, want %q", date, code, want)
		}
		name := identity.Canonical(code, "Mira")
		if got := identity.CreatedDate(name); got != date {
			t.Fatalf("CreatedDate(%s) = %q, want %q", name, got, date)
		}
	}
	if got := identity.CreatedDate("plain"); got != "" {
		t.Fatalf("CreatedDate(plain) = %q, want empty", got)
	}
	for _, bad := range []string{"", "2024-02-30", "2024-1-2", "2024/01/02", "1999-12-31", "2100-01-01", "not-a-date", "2024-13-01"} {
		if _, err := identity.CodeForDate(bad); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("CodeForDate(%q) = %v, want validation", bad, err)
		}
	}
}

func TestEnsureCanonicalOnAndUpdateCode(t *testing.T) {
	t.Parallel()
	now, err := time.Parse("2006-01-02", "2026-11-21")
	if err != nil {
		t.Fatal(err)
	}
	code, err := identity.CodeForDate("2025-01-02")
	if err != nil {
		t.Fatal(err)
	}
	name, display, err := identity.EnsureCanonicalOn(now, "Mira", "2025-01-02")
	if err != nil || name != code+"_Mira" || display != "Mira" {
		t.Fatalf("EnsureCanonicalOn = %q, %q, %v", name, display, err)
	}
	if name, display, err := identity.EnsureCanonicalOn(now, "7L7_Mira", "2025-01-02"); err != nil || name != "7L7_Mira" || display != "Mira" {
		t.Fatalf("EnsureCanonicalOn prefixed = %q, %q, %v", name, display, err)
	}
	if _, _, err := identity.EnsureCanonicalOn(now, "Mira", "2025-02-30"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("EnsureCanonicalOn invalid date = %v", err)
	}
	if got, err := identity.UpdateCode("7L7_Mira", "2025-01-02", now); err != nil || got != code {
		t.Fatalf("UpdateCode explicit = %q, %v", got, err)
	}
	if got, err := identity.UpdateCode("7L7_Mira", "", now); err != nil || got != "7L7" {
		t.Fatalf("UpdateCode keep = %q, %v", got, err)
	}
	if got, err := identity.UpdateCode("", "", now); err != nil || got != identity.Prefix(now) {
		t.Fatalf("UpdateCode fallback = %q, %v", got, err)
	}
	if _, err := identity.UpdateCode("7L7_Mira", "2025-02-30", now); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("UpdateCode invalid = %v", err)
	}
}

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
		{"The ABC_ Files", "The ABC_ Files", "", "", false},
		{"7L7A", "7L7A", "", "", false},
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
	for _, name := range []string{"", "   ", "7L7_Mira", "7L7A_Foo", "7L7@_Foo"} {
		if err := identity.ValidateDisplay(name); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("ValidateDisplay(%q) = %v, want validation", name, err)
		}
	}
	for _, name := range []string{"NPC_Bob", "SCP_173", "THE_END", "Mira", "The ABC_ Files", "CYOA 2", "Unicode"} {
		if err := identity.ValidateDisplay(name); err != nil {
			t.Errorf("ValidateDisplay(%q) = %v", name, err)
		}
	}
}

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
	if _, err := identity.Allocate("7L7", "Mira", isTaken); !apperr.Is(err, apperr.CodeConflict) {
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
			t.Errorf("CompareVersions(%q,%q) = %d,%v; want %d,%v", tc.a, tc.b, cmp, ok, tc.cmp, tc.ok)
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

func TestCanUpgrade(t *testing.T) {
	t.Parallel()
	cases := []struct {
		ic, iv, ec, ev string
		want           bool
	}{
		{"A", "2.0", "A", "1.0", true},
		{"A", "1.0", "A", "1.0", false},
		{" A ", "1.2", "A", "1.1", true},
		{"A", "2.0", "B", "1.0", false},
		{"", "2.0", "", "1.0", false},
		{"A", "draft", "A", "1.0", false},
		{"A", "1.0-beta", "A", "1.0", false},
	}
	for _, tc := range cases {
		if got := identity.CanUpgrade(tc.ic, tc.iv, tc.ec, tc.ev); got != tc.want {
			t.Errorf("CanUpgrade(%q,%q,%q,%q) = %v, want %v", tc.ic, tc.iv, tc.ec, tc.ev, got, tc.want)
		}
	}
}

func TestNormalizeVersion(t *testing.T) {
	t.Parallel()
	if got, err := identity.NormalizeVersion(""); err != nil || got != "1.0" {
		t.Fatalf("empty = %q, %v", got, err)
	}
	if got, err := identity.NormalizeVersion(" v1.2 "); err != nil || got != "v1.2" {
		t.Fatalf("v1.2 = %q, %v", got, err)
	}
	if _, err := identity.NormalizeVersion("draft"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("draft err = %v", err)
	}
}

func TestFingerprint(t *testing.T) {
	t.Parallel()
	a := map[string]any{"name": "Mira", "tags": []string{"scout"}, "n": 1}
	b := map[string]any{"n": 1, "tags": []string{"scout"}, "name": "Mira"}
	same, err := identity.Same(a, b)
	if err != nil || !same {
		t.Fatalf("Same(same content) = %v, %v", same, err)
	}
	c := map[string]any{"name": "Mira", "tags": []string{"scout"}, "n": 2}
	same, err = identity.Same(a, c)
	if err != nil || same {
		t.Fatalf("Same(changed content) = %v, %v", same, err)
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(`{ "n":1, "name":"Mira", "tags":["scout"] }`), &decoded); err != nil {
		t.Fatal(err)
	}
	same, err = identity.Same(a, decoded)
	if err != nil || !same {
		t.Fatalf("Same(round-trip) = %v, %v", same, err)
	}
}

func TestWordPrefixesAreNotDateCodes(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"SCP_173", "THE_END", "NPC_Bob", "BOB_Ross"} {
		if identity.HasPrefix(name) || identity.DisplayName(name) != name {
			t.Errorf("%q treated as prefixed", name)
		}
		if err := identity.ValidateDisplay(name); err != nil {
			t.Errorf("ValidateDisplay(%q) = %v", name, err)
		}
	}
}

func TestUpdateKeepsDuplicateSlot(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)
	got, err := identity.UpdateCode("7L70_Bob", "2026-11-15", now)
	if err != nil || got != "7L70" {
		t.Fatalf("UpdateCode = %q, %v", got, err)
	}
}

func TestStampAndUpdateDisplayKeepNames(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)
	if name, display := identity.Stamp(now, "7L7_Typed"); name != "7L7_7L7_Typed" || display != "7L7_Typed" {
		t.Fatalf("Stamp = %q, %q", name, display)
	}
	// Echo of the stored code strips; an unchanged display is kept.
	if got, err := identity.UpdateDisplay("7L7_Mira", "7L7_Rowan"); err != nil || got != "Rowan" {
		t.Fatalf("echo = %q, %v", got, err)
	}
	if got, err := identity.UpdateDisplay("7L7_7L7_Typed", "7L7_Typed"); err != nil || got != "7L7_Typed" {
		t.Fatalf("unchanged = %q, %v", got, err)
	}
}

func TestCodeLikeDisplayBehindACodeIsKept(t *testing.T) {
	t.Parallel()
	const name, display = "7L7_2077_City", "2077_City"
	if got, err := identity.UpdateDisplay(name, name); err != nil || got != display {
		t.Fatalf("canonical echo = %q, %v", got, err)
	}
	if err := identity.ValidateIncoming(name, display); err != nil {
		t.Fatalf("incoming = %v", err)
	}
	if err := identity.ValidateIncoming("7L7_", ""); err == nil {
		t.Fatal("empty display accepted")
	}
}
