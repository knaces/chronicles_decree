package themeid_test

import (
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/src/themeid"
)

func TestValid(t *testing.T) {
	valid := []string{
		"default",
		"react",
		"classic",
		"a",
		strings.Repeat("a", 31) + "9", // 32 chars
		"a-b_c9",
	}
	for _, id := range valid {
		if !themeid.Valid(id) {
			t.Errorf("Valid(%q) = false, want true", id)
		}
	}

	invalid := []string{
		"",
		"React",                 // uppercase
		"-a",                    // leading dash
		"_a",                    // leading underscore
		strings.Repeat("a", 33), // too long
		"a b",                   // space
		"a/b",                   // path separator
		"café",                  // unicode
	}
	for _, id := range invalid {
		if themeid.Valid(id) {
			t.Errorf("Valid(%q) = true, want false", id)
		}
	}

	// The grammar allows a leading digit.
	if !themeid.Valid("9lives") {
		t.Error(`Valid("9lives") = false, want true`)
	}
}

func TestReserved(t *testing.T) {
	for _, id := range themeid.ReservedSegments() {
		if !themeid.Reserved(id) {
			t.Errorf("Reserved(%q) = false, want true", id)
		}
	}

	free := []string{"default", "classic", "react", "a", "api", ""}
	for _, id := range free {
		if themeid.Reserved(id) {
			t.Errorf("Reserved(%q) = true, want false", id)
		}
	}
}

func TestReservedSegmentsExact(t *testing.T) {
	want := []string{
		// Route names.
		"account", "admin", "apis", "auth", "capabilities", "characters",
		"chats", "client-info", "connections", "defaults", "export",
		"generation", "guided", "healthz", "import", "jobs", "lorebook",
		"lorebooks", "profile", "promptbook", "providers", "quickreplies",
		"search", "secrets", "shared", "system", "tokens", "ui-state",
		"ui-version", "uis", "universes", "user", "users",
		// Build/source directory names.
		"app", "app-react", "classic-dev", "coverage", "node_modules",
		"scripts", "src",
	}
	slices.Sort(want)

	got := themeid.ReservedSegments()
	if !slices.Equal(got, want) {
		t.Errorf("ReservedSegments() = %v, want %v", got, want)
	}
}

func TestReservedSegmentsShape(t *testing.T) {
	got := themeid.ReservedSegments()

	if !slices.IsSorted(got) {
		t.Errorf("ReservedSegments() is not sorted: %v", got)
	}
	for i, id := range got {
		if i > 0 && got[i-1] == id {
			t.Errorf("ReservedSegments() contains duplicate %q", id)
		}
		if !themeid.Valid(id) {
			t.Errorf("reserved segment %q is not a valid id", id)
		}
	}

	// The result is a copy: mutating it must not change later results.
	if len(got) > 0 {
		got[0] = "mutated"
		if again := themeid.ReservedSegments(); slices.Contains(again, "mutated") {
			t.Error("ReservedSegments() exposed the internal set")
		}
	}
}
