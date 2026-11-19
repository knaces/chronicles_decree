package library_test

import (
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/library"
)

func TestParseMode(t *testing.T) {
	cases := map[string]library.Mode{
		"": library.ModeSkip, " SKIP ": library.ModeSkip,
		"overwrite": library.ModeOverwrite, "COPY": library.ModeCopy,
	}
	for raw, want := range cases {
		got, err := library.ParseMode(raw)
		if err != nil || got != want {
			t.Errorf("ParseMode(%q) = %q, %v", raw, got, err)
		}
	}
	if _, err := library.ParseMode("nope"); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid mode err = %v", err)
	}
}

func TestResolve(t *testing.T) {
	noCopy := func() (string, error) { return "copy-name", nil }
	cases := []struct {
		name               string
		exists, same, upgr bool
		mode               library.Mode
		want               library.Action
		wantName           string
	}{
		{"new", false, false, false, library.ModeSkip, library.ActionAdded, ""},
		{"duplicate wins", true, true, false, library.ModeCopy, library.ActionDuplicate, ""},
		{"upgrade wins in skip", true, false, true, library.ModeSkip, library.ActionUpdated, ""},
		{"skip", true, false, false, library.ModeSkip, library.ActionSkipped, ""},
		{"overwrite", true, false, false, library.ModeOverwrite, library.ActionOverwritten, ""},
		{"copy", true, false, false, library.ModeCopy, library.ActionRenamed, "copy-name"},
	}
	for _, tc := range cases {
		got, err := library.Resolve(tc.exists, tc.same, tc.upgr, tc.mode, noCopy)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if got.Action != tc.want || got.Name != tc.wantName {
			t.Errorf("%s: got %+v, want %s %q", tc.name, got, tc.want, tc.wantName)
		}
	}
	if _, err := library.Resolve(true, false, false, library.Mode("bad"), noCopy); !errors.Is(err, apperr.ErrConflict) {
		t.Fatalf("unknown mode err = %v", err)
	}
	if _, err := library.Resolve(true, false, false, library.ModeCopy, nil); !errors.Is(err, apperr.ErrConflict) {
		t.Fatalf("missing allocator err = %v", err)
	}
}

func TestUnique(t *testing.T) {
	taken := map[string]bool{"Style": true, "Style (2)": true}
	got := library.Unique(" Style ", func(name string) bool { return taken[name] })
	if got != "Style (3)" {
		t.Fatalf("Unique = %q", got)
	}
	free := library.Unique("New", func(string) bool { return false })
	if free != "New (2)" {
		t.Fatalf("free Unique = %q", free)
	}
}

func TestTally(t *testing.T) {
	var tally library.Tally
	for _, a := range []library.Action{
		library.ActionAdded, library.ActionRenamed, library.ActionOverwritten,
		library.ActionUpdated, library.ActionSkipped, library.ActionDuplicate,
		library.Action("unknown"),
	} {
		tally.Add(a)
	}
	if tally.Imported() != 4 || tally.Skipped != 1 || tally.Duplicate != 1 {
		t.Fatalf("tally = %+v", tally)
	}
}

func TestSlug(t *testing.T) {
	if got := library.Slug("7L7 Mira / Scout", "character"); got != "7L7-Mira-_-Scout" {
		t.Fatalf("Slug = %q", got)
	}
	if got := library.Slug("   ", "character"); got != "character" {
		t.Fatalf("empty Slug = %q", got)
	}
}
