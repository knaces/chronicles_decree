package lore

import (
	"fmt"
	"strings"
	"testing"
)

func TestKeywordsMatchWholeWords(t *testing.T) {
	cases := []struct {
		keyword, text string
		fuzzy         bool
		order         string
		want          bool
	}{
		{keyword: "ring", text: "during the night", want: false},
		{keyword: "Ann", text: "I cannot go", want: false},
		{keyword: "art", text: "we start now", want: false},
		{keyword: "elf", text: "see for yourself", want: false},
		{keyword: "sword", text: "Two Swords.", want: true},
		{keyword: "swords", text: "a sword", want: true},
		{keyword: "city", text: "both cities", want: true},
		{keyword: "wolf", text: "the wolves' den", want: true},
		{keyword: "torch", text: "lit torches", want: true},
		{keyword: "Mara", text: "Mara's boat", want: true},
		{keyword: "Mara", text: "Mara’s boat", want: true},
		{keyword: "not", text: "she took notes", want: false},
		{keyword: "Jean-Luc", text: "jean luc waits", want: true},
		{keyword: "blade", text: "a blade-smith", want: true},
		{keyword: "C++", text: "written in c++.", want: true},
		{keyword: "C++", text: "grade c", want: false},
		{keyword: "#42", text: "room #421", want: false},
		{keyword: "iron swords", text: "an iron sword", order: WordsPhrase, want: true},
		{keyword: "Order of the Rose", text: "the order of the rose", order: WordsPhrase, want: true},
		{keyword: "Order of the Rose", text: "a rose by order", order: WordsAnyOrder, want: true},
		{keyword: "Order of the Rose", text: "a rose by order", order: WordsInOrder, want: false},
		// Close spellings: one letter from five, two from ten, never the first.
		{keyword: "Marra", text: "Mara waves", fuzzy: true, want: true},
		{keyword: "Mara", text: "Marra waves", fuzzy: true, want: false},
		{keyword: "sword", text: "a swrod", fuzzy: true, want: false},
		{keyword: "sword", text: "a swort", fuzzy: true, want: true},
		{keyword: "sword", text: "kind words", fuzzy: true, want: false},
		{keyword: "house", text: "a mouse", fuzzy: true, want: false},
		{keyword: "lighthouse", text: "the lighthuose", fuzzy: true, want: true},
		{keyword: "harbour", text: "the harbor", fuzzy: true, want: true},
		{keyword: "harbour", text: "the harbor", want: false},
		{keyword: "крепость", text: "в крепости", fuzzy: true, want: true},
		{keyword: "замок", text: "замочная скважина", want: false},
		// Scripts written without spaces.
		{keyword: "王国", text: "这个王国很大", want: true},
		{keyword: "王国", text: "国王来了", want: false},
		{keyword: "東京", text: "私は東京へ行く", want: true},
		{keyword: "เมือง", text: "ในเมืองหลวง", want: true},
		{keyword: "Alice", text: "これはAliceの本", want: true},
		{keyword: "성", text: "그 성은 오래되었다", want: true},
		{keyword: "किला", text: "पुराना किला यहाँ है", want: true},
	}
	for _, c := range cases {
		order := c.order
		if order == "" {
			order = WordsAnyOrder
		}
		if got := prepareText(c.text).Keywords([]string{c.keyword}, c.fuzzy, order, false); got != c.want {
			t.Errorf("%q in %q (fuzzy %v, %s) = %v, want %v", c.keyword, c.text, c.fuzzy, order, got, c.want)
		}
	}
}

func TestWordsOfAKeywordStandInOneMessage(t *testing.T) {
	text := prepareText("The iron gate.", "He drew a sword.")
	for _, order := range []string{WordsPhrase, WordsInOrder, WordsAnyOrder} {
		if text.Keywords([]string{"iron sword"}, false, order, false) {
			t.Errorf("%s joined two messages", order)
		}
	}
}

func mustEntry(t testing.TB, id, name, text string, keywords []string, relevance bool) Entry {
	t.Helper()
	e, err := Normalize(name, Spec{Description: text, Match: &MatchSpec{Keyword: &Keyword{List: keywords}, Relevance: &relevance}})
	if err != nil {
		t.Fatal(err)
	}
	e.Home, e.ID = HomeChat, id
	return e
}

func said(texts ...string) Context {
	var c Context
	for i, text := range texts {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		c.Chat = append(c.Chat, Turn{Text: text, Role: role})
	}
	return c
}

func names(matches []Match) string {
	var out []string
	for _, m := range matches {
		out = append(out, m.Entry.Name)
	}
	return strings.Join(out, ",")
}

func harborBook(t testing.TB, relevance bool) []Entry {
	rows := [][2]string{
		{"Harbor Guild", "The guild controls every wharf and dock in Saltmere and takes a cut of each cargo."},
		{"Salt Tax", "The crown levies a tax on salt. Smugglers carry it through the marsh at night."},
		{"Old Mara", "Mara keeps the lighthouse. She lost her brother to the sea and leaves a lantern at the door."},
		{"Sunken Temple", "A drowned temple lies beneath the bay; its bell tolls before a storm."},
		{"Captain Rourke", "Rourke commands the revenue cutter and hunts smugglers along the coast."},
		{"The Marsh", "A maze of reeds and channels east of the town, where the tide hides old paths."},
	}
	var out []Entry
	for i, row := range rows {
		out = append(out, mustEntry(t, fmt.Sprint(i+1), row[0], row[1], []string{"zzz" + fmt.Sprint(i)}, relevance))
	}
	return out
}

func TestRelevanceFindsWhatNoKeywordNamed(t *testing.T) {
	book := harborBook(t, true)
	for message, want := range map[string]string{
		"Is there a tax on salt here?":                    "Salt Tax",
		"Who controls the wharves?":                       "Harbor Guild",
		"Tell me about the drowned temple and its bell.":  "Sunken Temple",
		"I walk through the city, looking for something.": "",
		"She opens the door and steps out.":               "",
		"Good morning. How are you today?":                "",
	} {
		if got := names(Evaluate(book, said(message), nil)); got != want {
			t.Errorf("%q = %q, want %q", message, got, want)
		}
	}
	if got := Evaluate(harborBook(t, false), said("Is there a tax on salt here?"), nil); len(got) != 0 {
		t.Errorf("switched off, but joined: %s", names(got))
	}
}

func TestRelevanceReadsLongEntriesByTheirBestPassage(t *testing.T) {
	filler := strings.Repeat("The annals record many quiet seasons of harvest, weddings and market days.\n", 80)
	book := harborBook(t, true)
	long := mustEntry(t, "90", "Annals", filler+"In the plague year the bell of the drowned temple rang nine times.\n"+filler, nil, true)
	book = append(book[:3], book[4:]...) // without the temple's own entry
	book = append(book, long)
	if got := names(Evaluate(book, said("Why did the temple bell ring in the plague year?"), nil)); got != "Annals" {
		t.Errorf("long entry = %q", got)
	}
	// One line without any break is read in sentences.
	oneLine := mustEntry(t, "91", "Scroll", strings.ReplaceAll(filler, "\n", " ")+"A griffin roosts on the northern spire. "+strings.ReplaceAll(filler, "\n", " "), nil, true)
	if got := names(Evaluate(append(book, oneLine), said("Is that a griffin on the spire?"), nil)); got != "Scroll" {
		t.Errorf("one-line entry = %q", got)
	}
}

func TestRelevanceAcrossLanguages(t *testing.T) {
	book := []Entry{
		mustEntry(t, "1", "港口", "港口公会控制着所有的码头和货物。", nil, true),
		mustEntry(t, "2", "灯塔", "老玛拉看守着海边的灯塔。", nil, true),
		mustEntry(t, "3", "Hafen", "Die Gilde kontrolliert jeden Kai und jede Ladung im Hafen.", nil, true),
		mustEntry(t, "4", "등대", "늙은 마라는 바닷가의 등대를 지킨다.", nil, true),
		mustEntry(t, "5", "Маяк", "Старая Мара хранит маяк на берегу моря.", nil, true),
	}
	for message, want := range map[string]string{
		"谁控制着码头？":                       "港口",
		"Wem gehört die Ladung am Kai?": "Hafen",
		"바닷가에 있는 등대에 가자":                "등대",
		"Кто живёт на берегу у маяка? Старая женщина?": "Маяк",
	} {
		if got := names(Evaluate(book, said(message), nil)); got != want {
			t.Errorf("%q = %q, want %q", message, got, want)
		}
	}
}

func TestRelevanceTakesOnlyTheRoomLeftOver(t *testing.T) {
	book := harborBook(t, true)
	byKeyword := mustEntry(t, "50", "Rumors", "Tavern rumors, at length. "+strings.Repeat("x", 100), []string{"salt"}, false)
	byKeyword.Priority = 5000
	book = append(book, byKeyword)
	matches := Evaluate(book, said("Is there a tax on salt?"), nil)
	if names(matches) != "Rumors,Salt Tax" || matches[1].Entry.Rank != 1 || matches[0].Entry.Rank != 0 {
		t.Fatalf("matches = %s %+v", names(matches), matches)
	}
	var baked []Entry
	for _, m := range matches {
		baked = append(baked, m.Entry)
	}
	room := runeCount(RenderBaked(baked[:1])) + 10
	sel := Select(SelectionInput{Budget: BudgetConfig{Ceiling: room}, Baked: baked})
	if len(sel.Baked) != 1 || sel.Baked[0].Name != "Rumors" {
		t.Errorf("short on room, kept %+v", sel.Baked)
	}
	sel = Select(SelectionInput{Budget: BudgetConfig{Ceiling: 2000}, Baked: baked})
	if len(sel.Baked) != 2 {
		t.Errorf("with room, kept %d", len(sel.Baked))
	}
}

func TestRelevanceSetsOffNoRecursion(t *testing.T) {
	book := harborBook(t, true)
	chained := mustEntry(t, "60", "Chained", "Told after the tax.", []string{"crown"}, false)
	chained.Scope.Lorebooks = true
	if got := names(Evaluate(append(book, chained), said("Is there a tax on salt?"), nil)); got != "Salt Tax" {
		t.Errorf("got %q", got)
	}
}

func largeBook(b testing.TB, n int, relevance bool) []Entry {
	var out []Entry
	for i := range n {
		text := fmt.Sprintf("Entry about place%d, its people, trade and history. ", i) + strings.Repeat(fmt.Sprintf("Word%d stands here with stone and river. ", i%97), 8)
		out = append(out, mustEntry(b, fmt.Sprint(i+1), fmt.Sprintf("Place %d", i), text, []string{fmt.Sprintf("place%d", i), fmt.Sprintf("old town %d", i), "fortress"}, relevance))
	}
	return out
}

func benchmarkEvaluate(b *testing.B, entries int, relevance bool) {
	book := largeBook(b, entries, relevance)
	var turns []string
	for i := range 20 {
		turns = append(turns, strings.Repeat(fmt.Sprintf("We travel toward place%d along the river, past stone walls and word%d. ", i*7, i), 12))
	}
	ctx := said(turns...)
	b.ResetTimer()
	for range b.N {
		Evaluate(book, ctx, nil)
	}
}

func BenchmarkKeywords200(b *testing.B)   { benchmarkEvaluate(b, 200, false) }
func BenchmarkKeywords2000(b *testing.B)  { benchmarkEvaluate(b, 2000, false) }
func BenchmarkRelevance200(b *testing.B)  { benchmarkEvaluate(b, 200, true) }
func BenchmarkRelevance2000(b *testing.B) { benchmarkEvaluate(b, 2000, true) }

func TestPassagesOverlap(t *testing.T) {
	var text strings.Builder
	for i := range 60 {
		fmt.Fprintf(&text, "Sentence number %d tells a little. ", i)
	}
	parts := passagesOf(text.String())
	if len(parts) < 3 {
		t.Fatalf("parts = %d", len(parts))
	}
	for i := 1; i < len(parts); i++ {
		head, _, _ := strings.Cut(parts[i], ".")
		if !strings.Contains(parts[i-1], head) || len(parts[i]) > passageRunes+overlapRunes {
			t.Errorf("part %d does not start inside the one before: %q", i, head)
		}
	}
}

type fakeMeaning map[string]float64 // by the name a passage starts with

func (f fakeMeaning) Threshold() float64 { return 0.5 }
func (f fakeMeaning) Similarity(_, passage string) (float64, bool) {
	name, _, _ := strings.Cut(passage, "\n")
	sim, ok := f[name]
	return sim, ok
}

func TestMeaningJoinsBM25ByReciprocalRank(t *testing.T) {
	ctx := said("Is there a tax on salt here?")
	ctx.Meaning = fakeMeaning{"Salt Tax": 0.6, "The Marsh": 0.7, "Old Mara": 0.2}
	book := harborBook(t, true)
	// Both rankings have the tax, only meaning has the marsh, and what is far
	// from the message stays out.
	if got := names(Evaluate(book, ctx, nil)); got != "Salt Tax,The Marsh" {
		t.Errorf("got %q", got)
	}
	queries, passages := MeaningTexts(book, ctx)
	if len(queries) != 1 || len(passages) != len(book) || !strings.HasPrefix(passages[1], "Salt Tax\n") {
		t.Errorf("texts = %d %d %q", len(queries), len(passages), passages)
	}
}

// A message can say exactly what an entry says; both sides need their vector.
func TestMeaningTextsKeepsBothSidesOfTheSameText(t *testing.T) {
	entry, err := Normalize("Salt", Spec{Description: "Sea", Match: &MatchSpec{Relevance: ptr(true)}})
	if err != nil {
		t.Fatal(err)
	}
	queries, passages := MeaningTexts([]Entry{entry, entry}, said("Salt\nSea"))
	if len(queries) != 1 || len(passages) != 1 || queries[0] != passages[0] {
		t.Errorf("queries %q, passages %q", queries, passages)
	}
}
