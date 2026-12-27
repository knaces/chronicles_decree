package library_test

import (
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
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
	if _, err := library.ParseMode("nope"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid mode err = %v", err)
	}
}

func TestResolve(t *testing.T) {
	noCopy := func() (string, error) { return "copy-name", nil }
	cases := []struct {
		name                    string
		exists, same, untouched bool
		mode                    library.Mode
		want                    library.Action
		wantName                string
	}{
		{"new", false, false, false, library.ModeSkip, library.ActionAdded, ""},
		{"duplicate wins", true, true, false, library.ModeCopy, library.ActionDuplicate, ""},
		{"untouched in skip", true, false, true, library.ModeSkip, library.ActionUpdated, ""},
		{"untouched in copy", true, false, true, library.ModeCopy, library.ActionRenamed, "copy-name"},
		{"skip", true, false, false, library.ModeSkip, library.ActionSkipped, ""},
		{"overwrite", true, false, false, library.ModeOverwrite, library.ActionOverwritten, ""},
		{"copy", true, false, false, library.ModeCopy, library.ActionRenamed, "copy-name"},
	}
	for _, tc := range cases {
		got, err := library.Resolve(tc.exists, tc.same, tc.untouched, tc.mode, noCopy)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if got.Action != tc.want || got.Name != tc.wantName {
			t.Errorf("%s: got %+v, want %s %q", tc.name, got, tc.want, tc.wantName)
		}
	}
	if _, err := library.Resolve(true, false, false, library.Mode("bad"), noCopy); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("unknown mode err = %v", err)
	}
	if _, err := library.Resolve(true, false, false, library.ModeCopy, nil); !apperr.Is(err, apperr.CodeConflict) {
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

func TestDecodeStrictJSON(t *testing.T) {
	var dst struct {
		Name string `json:"name"`
	}
	if err := library.DecodeStrictJSON([]byte(`{"name":"ok"}`), &dst); err != nil || dst.Name != "ok" {
		t.Fatalf("strict = %v %+v", err, dst)
	}
	if err := library.DecodeStrictJSON([]byte(`{"name":"ok","extra":1}`), &dst); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown field = %v", err)
	}
	if err := library.DecodeStrictJSON([]byte(`[]`), &dst); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("array = %v", err)
	}
	if err := library.DecodeStrictJSON([]byte(`{"name":"a"}{"name":"b"}`), &dst); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("trailing = %v", err)
	}
}
