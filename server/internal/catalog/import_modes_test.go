package catalog_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/library"
)

// TestImportModesForEveryKind runs the import decisions over every kind that
// has a library name: an overwrite and a newer version keep the entity's id
// and take the new content, a copy leaves the first one alone.
func TestImportModesForEveryKind(t *testing.T) {
	t.Parallel()
	items := map[string]string{
		bundle.KindUniverse:   `{"name":"Mira","created_by":"Alice","version":"VERSION","data":{"note":"TEXT"}}`,
		bundle.KindCharacter:  `{"name":"Mira","created_by":"Alice","version":"VERSION","data":{"description":{"description":"TEXT"}}}`,
		bundle.KindPromptbook: `{"name":"Mira","created_by":"Alice","version":"VERSION","placement":"instruction","text":"TEXT"}`,
		bundle.KindLorebook:   `{"name":"Mira","created_by":"Alice","version":"VERSION","entries":[{"key":"k","position":0,"spec":{"description":"TEXT"}}]}`,
		bundle.KindQuickReply: `{"name":"Mira","created_by":"Alice","version":"VERSION","text":"TEXT","shortcut":"/mira"}`,
	}
	for kind, template := range items {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			s := newPortableSpace(t)
			bring := func(text, version string, mode library.Mode, want library.Action) (id, name string) {
				t.Helper()
				raw := strings.NewReplacer("TEXT", text, "VERSION", version).Replace(template)
				b, err := bundle.EncodeJSON(kind, []json.RawMessage{json.RawMessage(raw)})
				if err != nil {
					t.Fatal(err)
				}
				res := importOne(t, s, b, mode)
				if len(res.Results) != 1 || res.Results[0].Action != want {
					t.Fatalf("%s %s: %+v, want %s", mode, text, res.Results, want)
				}
				return res.Results[0].ID, res.Results[0].Name
			}
			wantText := func(id, text string) {
				t.Helper()
				out, _, err := s.catalog.ExportJSON(ctx, kind, id)
				if err != nil {
					t.Fatal(err)
				}
				if !strings.Contains(string(out.Items[0]), text) {
					t.Fatalf("%s: %s does not hold %q", id, out.Items[0], text)
				}
			}

			first, name := bring("first text", "1.0", library.ModeSkip, library.ActionAdded)
			bring("second text", "1.0", library.ModeSkip, library.ActionSkipped)
			wantText(first, "first text")

			copied, copyName := bring("second text", "1.0", library.ModeCopy, library.ActionRenamed)
			if copied == first || copyName == name {
				t.Fatalf("copy = %s %q, original %s %q", copied, copyName, first, name)
			}
			wantText(copied, "second text")
			wantText(first, "first text")

			replaced, replacedName := bring("third text", "1.0", library.ModeOverwrite, library.ActionOverwritten)
			if replaced != first || replacedName != name {
				t.Fatalf("overwrite = %s %q, want %s %q", replaced, replacedName, first, name)
			}
			wantText(first, "third text")
			wantText(copied, "second text")

			// A higher version changes nothing: what is here may be edited.
			bring("fourth text", "2.0", library.ModeSkip, library.ActionSkipped)
			wantText(first, "third text")
			bring("fourth text", "2.0", library.ModeCopy, library.ActionRenamed)
			wantText(first, "third text")
			bring("fourth text", "2.0", library.ModeOverwrite, library.ActionOverwritten)
			wantText(first, "fourth text")
		})
	}
}
