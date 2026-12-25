package chat

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestSearchQueryValidationAndEscaping(t *testing.T) {
	if _, err := NormalizeSearchQuery("   "); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank q err = %v", err)
	}
	long := strings.Repeat("é", 300)
	got, err := NormalizeSearchQuery(long)
	if err != nil {
		t.Fatalf("long q: %v", err)
	}
	if len([]rune(got)) != 256 {
		t.Fatalf("truncated q runes = %d, want 256", len([]rune(got)))
	}
	match, err := buildFTSQuery(`alpha "beta" OR`)
	if err != nil {
		t.Fatalf("buildFTSQuery: %v", err)
	}
	if match != `"alpha" """beta""" "OR"` {
		t.Fatalf("match = %q", match)
	}

	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Search"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "alpha beta", Position: posPtr(0)})
	env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "OR operator", Position: posPtr(1000)})
	env.appendRow(chat.ID, RowInput{Role: "assistant", Text: `say "inside" word`, Position: posPtr(2000)})

	// "OR" is quoted as a literal, not an FTS operator.
	hits, err := env.mgr.SearchChat(ctx, chat.ID, "OR", 0)
	if err != nil {
		t.Fatalf("search OR: %v", err)
	}
	if len(hits) != 1 || hits[0].Row.Position != 1000 {
		t.Fatalf("search OR hits = %+v", hits)
	}
	// "alpha AND beta" requires the literal token AND, proving operator text is
	// not interpreted as raw FTS syntax.
	hits, err = env.mgr.SearchChat(ctx, chat.ID, "alpha AND beta", 0)
	if err != nil {
		t.Fatalf("search alpha AND beta: %v", err)
	}
	if len(hits) != 0 {
		t.Fatalf("raw operator leaked into FTS: %+v", hits)
	}
	// Quoted input does not error and matches its tokenized words.
	hits, err = env.mgr.SearchChat(ctx, chat.ID, `"inside"`, 0)
	if err != nil {
		t.Fatalf("search quoted token: %v", err)
	}
	if len(hits) != 1 || hits[0].Row.Position != 2000 {
		t.Fatalf("search quoted token hits = %+v", hits)
	}
	// Punctuation-only query must not panic; either validation or zero hits is
	// acceptable as long as the FTS syntax is not exposed.
	_, _ = env.mgr.SearchChat(ctx, chat.ID, "***", 0)

	// 300-char query is capped at 256 runes and still matches its first token.
	hits, err = env.mgr.SearchChat(ctx, chat.ID, "alpha "+strings.Repeat("x", 300), 0)
	if err != nil {
		t.Fatalf("long search: %v", err)
	}
	if len(hits) != 0 {
		t.Fatalf("long token should not match: %+v", hits)
	}
}

func TestSearchChatDerivationLimitsAndReadOnly(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Many"})
	var firstUser, firstAssistant Row
	for i := 0; i < 101; i++ {
		role := "assistant"
		text := "needle hay" // equal lengths tie on rank
		if i == 0 {
			role = "user"
			text = "needle boundary"
		}
		if i == 1 {
			text = "needle reply"
		}
		r := env.appendRow(chat.ID, RowInput{Role: role, Text: text, Meta: rowPhase(role)})
		if i == 0 {
			firstUser = r
		}
		if i == 1 {
			firstAssistant = r
		}
	}
	before := env.state(chat.ID, 200)

	hits, err := env.mgr.SearchChat(ctx, chat.ID, "needle", 0)
	if err != nil {
		t.Fatalf("SearchChat default limit: %v", err)
	}
	if len(hits) != 50 {
		t.Fatalf("default limit hits = %d, want 50", len(hits))
	}
	if hits[0].Row.ID != firstUser.ID || hits[0].ChatID != chat.ID {
		t.Fatalf("first hit = %+v", hits[0])
	}
	if hits[0].Row.Parent != "" || hits[0].Row.TurnOrdinal != 0 {
		t.Fatalf("boundary hit derivation = %+v", hits[0].Row)
	}
	if hits[1].Row.Parent != firstUser.ID || hits[1].Row.TurnOrdinal != 0 {
		t.Fatalf("assistant hit derivation = %+v", hits[1].Row)
	}
	// Hits are ordered by (position, id).
	for i := 1; i < len(hits); i++ {
		a, b := hits[i-1].Row, hits[i].Row
		if !(a.Position < b.Position || (a.Position == b.Position && a.ID <= b.ID)) {
			t.Fatalf("hits out of order at %d: %d %s then %d %s", i, a.Position, a.ID, b.Position, b.ID)
		}
	}
	hits, _ = env.mgr.SearchChat(ctx, chat.ID, "needle", 1000)
	if len(hits) != 100 {
		t.Fatalf("max limit hits = %d, want 100", len(hits))
	}
	hits, _ = env.mgr.SearchChat(ctx, chat.ID, "needle", 2)
	if len(hits) != 2 || hits[0].Row.ID != firstUser.ID || hits[1].Row.ID != firstAssistant.ID {
		t.Fatalf("limit 2 hits = %+v", hits)
	}

	// Search never mutates state.
	after := env.state(chat.ID, 200)
	if after.Settings.Revision != before.Settings.Revision || len(after.Rows) != len(before.Rows) {
		t.Fatal("search mutated state")
	}
	for i := range before.Rows {
		if before.Rows[i].Revision != after.Rows[i].Revision || before.Rows[i].Text != after.Rows[i].Text {
			t.Fatalf("search mutated row %d", i)
		}
	}
}

func rowPhase(role string) RowMeta {
	if role == "assistant" {
		return RowMeta{Phase: "reply"}
	}
	return RowMeta{}
}

func TestSearchProfileIsolationAndOrdering(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	a := env.createChat(CreateInput{Name: "A"})
	env.clock.Advance(time.Millisecond)
	b := env.createChat(CreateInput{Name: "B"})
	env.clock.Advance(time.Millisecond)
	c := env.createChat(CreateInput{Name: "C"})

	env.appendRow(a.ID, RowInput{Role: "user", Text: "shared alpha", Position: posPtr(0)})
	env.appendRow(a.ID, RowInput{Role: "assistant", Text: "shared beta", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	env.appendRow(b.ID, RowInput{Role: "user", Text: "other gamma shared", Position: posPtr(0)})
	env.appendRow(c.ID, RowInput{Role: "user", Text: "shared hidden", Position: posPtr(0)})

	// Delete C's chat DB file while leaving the registry row: profile search
	// must skip it and must not materialize an empty database.
	if err := env.store.Delete(ctx, c.ID); err != nil {
		t.Fatalf("store.Delete C: %v", err)
	}
	// Make A newest so ordering is A then B.
	env.clock.Advance(time.Millisecond)
	if _, err := env.mgr.Update(ctx, a.ID, 1, "A2"); err != nil {
		t.Fatalf("Update A: %v", err)
	}
	hits, err := env.mgr.SearchProfile(ctx, "shared", 0)
	if err != nil {
		t.Fatalf("SearchProfile: %v", err)
	}
	if len(hits) != 3 {
		t.Fatalf("profile hits = %d (%+v), want 3", len(hits), hits)
	}
	if hits[0].ChatID != a.ID || hits[0].Row.Text != "shared alpha" ||
		hits[1].ChatID != a.ID || hits[1].Row.Text != "shared beta" ||
		hits[2].ChatID != b.ID || hits[2].Row.Text != "other gamma shared" {
		t.Fatalf("profile hits order = %+v", hits)
	}
	if hits[1].Row.Parent != hits[0].Row.ID || hits[1].Row.TurnOrdinal != 0 {
		t.Fatalf("profile hit derivation = %+v", hits[1].Row)
	}
	if path, _ := env.store.Path(c.ID); fileExists(path) {
		t.Fatal("profile search materialized missing chat C database")
	}
	if _, err := env.mgr.SearchChat(ctx, c.ID, "shared", 0); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("SearchChat missing file err = %v", err)
	}
	// Global limit stops early and preserves ordering.
	hits, _ = env.mgr.SearchProfile(ctx, "shared", 1)
	if len(hits) != 1 || hits[0].ChatID != a.ID || hits[0].Row.Text != "shared alpha" {
		t.Fatalf("profile limit 1 hits = %+v", hits)
	}
	// Now make B newest; ordering flips.
	env.clock.Advance(time.Millisecond)
	if _, err := env.mgr.Update(ctx, b.ID, 1, "B2"); err != nil {
		t.Fatalf("Update B: %v", err)
	}
	hits, _ = env.mgr.SearchProfile(ctx, "shared", 0)
	if len(hits) != 3 || hits[0].ChatID != b.ID || hits[1].ChatID != a.ID || hits[2].ChatID != a.ID {
		t.Fatalf("profile hits after B update = %+v", hits)
	}
	// Isolated chat search only returns that chat.
	hits, _ = env.mgr.SearchChat(ctx, b.ID, "shared", 0)
	if len(hits) != 1 || hits[0].ChatID != b.ID || hits[0].Row.Text != "other gamma shared" {
		t.Fatalf("chat b search = %+v", hits)
	}
	if _, err := env.mgr.SearchChat(ctx, "missing", "x", 0); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown chat search err = %v", err)
	}
}

func TestSearchRankingAndSnippet(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	c := env.createChat(CreateInput{Name: "A"})
	env.appendRow(c.ID, RowInput{Role: "user", Text: "ember among many other unrelated words in a long line", Position: posPtr(0)})
	best := env.appendRow(c.ID, RowInput{Role: "user", Text: "ember ember", Position: posPtr(1000)})

	hits, err := env.mgr.SearchChat(ctx, c.ID, "ember", 1)
	if err != nil || len(hits) != 1 || hits[0].Row.ID != best.ID {
		t.Fatalf("ranked hits = %+v err %v", hits, err)
	}
	want := []SnippetPart{{Text: "ember", Match: true}, {Text: " "}, {Text: "ember", Match: true}}
	if !reflect.DeepEqual(hits[0].Snippet, want) {
		t.Fatalf("snippet = %+v", hits[0].Snippet)
	}
	if _, err := env.mgr.Search(ctx, c.ID, "ember", "abc", 0); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("cursor with q err = %v", err)
	}
}

func TestSearchBrowsePaging(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	a := env.createChat(CreateInput{Name: "A"})
	env.clock.Advance(time.Millisecond)
	env.createChat(CreateInput{Name: "empty"})
	env.clock.Advance(time.Millisecond)
	b := env.createChat(CreateInput{Name: "B"})
	env.appendRow(a.ID, RowInput{Role: "user", Text: "a0", Position: posPtr(0)})
	env.appendRow(a.ID, RowInput{Role: "assistant", Text: "a1", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	env.clock.Advance(time.Millisecond)
	env.appendRow(b.ID, RowInput{Role: "user", Text: "b0", Position: posPtr(0)})
	env.appendRow(b.ID, RowInput{Role: "user", Text: "b1", Position: posPtr(1000)})

	walk := func(chatID string, limit int) string {
		var texts []string
		cursor := ""
		for range 10 {
			page, err := env.mgr.Search(ctx, chatID, "", cursor, limit)
			if err != nil {
				t.Fatalf("browse: %v", err)
			}
			for _, h := range page.Hits {
				texts = append(texts, h.Row.Text)
			}
			if cursor = page.NextCursor; cursor == "" {
				break
			}
			if len(page.Hits) != limit {
				t.Fatalf("short page with cursor: %+v", page)
			}
		}
		return strings.Join(texts, " ")
	}
	for _, limit := range []int{1, 2, 3, 4, 50} {
		if got := walk("", limit); got != "b1 b0 a1 a0" {
			t.Fatalf("profile browse limit %d = %q", limit, got)
		}
	}
	if got := walk(a.ID, 1); got != "a1 a0" {
		t.Fatalf("chat browse = %q", got)
	}
	if _, err := env.mgr.Search(ctx, "", "", "!!", 0); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad cursor err = %v", err)
	}
}
