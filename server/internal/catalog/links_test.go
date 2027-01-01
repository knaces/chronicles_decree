package catalog_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/universe"
)

// linkFixture serves files by address instead of the network.
func linkFixture(t *testing.T, files map[string]string) (*fixture, *catalog.Service) {
	t.Helper()
	f := newFixture(t, "", nil)
	svc, err := catalog.New(catalog.Deps{
		DB: f.db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
		Promptbook: f.promptbook, Clock: fixedClock,
		ReadLink: func(_ context.Context, rawURL string, _ int64) ([]byte, error) {
			body, ok := files[rawURL]
			if !ok {
				return nil, apperr.New(apperr.CodeUpstream, "gone", nil)
			}
			return []byte(body), nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return f, svc
}

func TestImportCheckAndUpdateFromALink(t *testing.T) {
	t.Parallel()
	const (
		foreign = "https://cards.example/mira.json"
		own     = "https://cards.example/own.json"
		written = "https://cards.example/own.jsonc"
		world   = "https://cards.example/atlas.json"
	)
	card := func(text string) string {
		return `{"spec":"chara_card_v2","spec_version":"2.0","data":{"name":"Mira","description":"` + text + `","first_mes":"Hello"}}`
	}
	bundled := func(note string) string {
		return `{"format":"chronicles-decree","version":1,"kind":"universe","items":[{"name":"Harbor","data":{"note":"` + note + `"}}]}`
	}
	for _, tc := range []struct{ name, url, before, after, kind string }{
		{"SillyTavern card", foreign, card("one"), card("two"), bundle.KindUniverse},
		{"own bundle", own, bundled("one"), bundled("two"), bundle.KindUniverse},
		{"own bundle with comments", written, "// mine\n" + bundled("one"), bundled("two"), bundle.KindUniverse},
		{"world info", world, `{"entries":{"0":{"key":["gate"],"content":"one"}}}`, `{"entries":{"0":{"key":["gate"],"content":"two"}}}`, bundle.KindLorebook},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			files := map[string]string{tc.url: tc.before}
			_, svc := linkFixture(t, files)
			res, err := svc.ImportLink(ctx, " "+tc.url+"#part", library.ModeSkip)
			if err != nil || len(res.Results) != 1 || res.Results[0].Action != library.ActionAdded {
				t.Fatalf("import = %+v, %v", res, err)
			}
			id := res.Results[0].ID
			got, err := svc.CheckLink(ctx, tc.kind, id)
			if err != nil || got.Origin != catalog.OriginLink || got.Name != tc.url || got.Newer || got.Edited {
				t.Fatalf("check of the same file = %+v, %v", got, err)
			}
			files[tc.url] = tc.after
			if got, err = svc.CheckLink(ctx, tc.kind, id); err != nil || !got.Newer || got.Edited {
				t.Fatalf("check of a new file = %+v, %v", got, err)
			}
			if got, err = svc.Source(ctx, tc.kind, id); err != nil || got.Newer {
				t.Errorf("the check was remembered: %+v, %v", got, err)
			}
			if _, err := svc.UpdateFromLink(ctx, tc.kind, id, 99); !apperr.Is(err, apperr.CodeConflict) {
				t.Errorf("update with an old revision = %v, want a conflict", err)
			}
			if got, err = svc.UpdateFromLink(ctx, tc.kind, id, 1); err != nil || got.Edited {
				t.Fatalf("update = %+v, %v", got, err)
			}
			if got, err = svc.CheckLink(ctx, tc.kind, id); err != nil || got.Newer {
				t.Errorf("check after the update = %+v, %v", got, err)
			}
			out, _, err := svc.ExportJSON(ctx, tc.kind, id)
			if err != nil || !strings.Contains(string(out.Items[0]), "two") || strings.Contains(string(out.Items[0]), "cards.example") {
				t.Errorf("export after the update = %s, %v", out.Items[0], err)
			}
			delete(files, tc.url)
			if _, err := svc.CheckLink(ctx, tc.kind, id); !apperr.Is(err, apperr.CodeUpstream) {
				t.Errorf("check of a dead link = %v", err)
			}
			if _, err := svc.ResetToSource(ctx, tc.kind, id, 2); err != nil {
				t.Errorf("reset needs no network: %v", err)
			}
		})
	}
}

// A promptbook file names no date, so the day of a check plays no part.
func TestCheckPromptbookLinkOnAnotherDay(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const link = "https://cards.example/prompts.json"
	entries := func(items string) string {
		return `{"format":"chronicles-decree","version":1,"kind":"promptbook","items":[` + items + `]}`
	}
	tone := `{"name":"Tone","placement":"instruction","text":"a"}`
	files := map[string]string{link: entries(tone)}
	f := newFixture(t, "", nil)
	now := testNow
	svc, err := catalog.New(catalog.Deps{
		DB: f.db, Universes: f.universes, Characters: f.characters, Lorebooks: f.lorebooks,
		Promptbook: promptbook.New(f.db, func() time.Time { return now }, promptbook.Hooks{}),
		Clock:      func() time.Time { return now },
		ReadLink:   func(_ context.Context, url string, _ int64) ([]byte, error) { return []byte(files[url]), nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	res, err := svc.ImportLink(ctx, link, library.ModeSkip)
	if err != nil {
		t.Fatal(err)
	}
	id := res.Results[0].ID
	now = now.Add(48 * time.Hour)
	if got, err := svc.CheckLink(ctx, bundle.KindPromptbook, id); err != nil || got.Newer {
		t.Errorf("the same file two days later = %+v, %v", got, err)
	}
	files[link] = entries(tone + `,{"name":"Pace","placement":"instruction","text":"b"}`)
	if got, err := svc.CheckLink(ctx, bundle.KindPromptbook, id); err != nil || got.Newer {
		t.Errorf("a second entry in the file = %+v, %v", got, err)
	}
}

func TestLinksThatAreNoCards(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f, svc := linkFixture(t, map[string]string{
		"https://cards.example/page":       "\n<!doctype html><html></html>",
		"https://cards.example/connection": `{"format":"chronicles-decree","version":1,"kind":"connection","items":[{"name":"x"}]}`,
		"https://cards.example/quick":      `{"format":"chronicles-decree","version":1,"kind":"quick_reply","items":[{"name":"x","text":"y"}]}`,
		"https://cards.example/text":       "hello",
	})
	for _, link := range []string{
		"", "file:///C:/cards/mira.json", "ftp://cards.example/a", "https://user:pw@cards.example/a",
		"https://cards.example/page", "https://cards.example/connection", "https://cards.example/quick",
		"https://cards.example/text", "https://cards.example/" + strings.Repeat("a", 2000),
	} {
		if _, err := svc.ImportLink(ctx, link, library.ModeSkip); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("ImportLink(%.60q) = %v, want a validation error", link, err)
		}
	}
	card, err := f.universes.Create(ctx, universe.CardInput{Name: "Mine"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CheckLink(ctx, bundle.KindUniverse, card.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Errorf("check of a card made here = %v, want a conflict", err)
	}
}
