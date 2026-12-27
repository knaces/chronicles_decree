package lore

import (
	"math"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"
)

// Relevance is BM25 over the entries: which of them say something about what
// the recent messages are about, though no keyword was written. It never looks
// past the entries of the pull, so it needs no index and no model.

const (
	relevanceK, relevanceB = 1.2, 0.75
	// A long entry is read in passages of about this many characters and ranked
	// by its best one, so length alone never pushes it down.
	passageRunes = 600
	// The next passage starts with the end of the one before, up to this many,
	// so what is said across a cut is still read together.
	overlapRunes = 100
	// One shared word counts only when it is this rare: in no more than this
	// many entries (fewer in a small book).
	rareEntries = 3
	// An entry far behind the best one is not about the same thing.
	topShare = 0.5
	// Messages before the last two count half.
	freshTurns, olderWeight = 2, 0.5
)

// commonWords carry little about what a story is on, on top of the stop words.
var commonWords = tokenSet(strings.Fields(`about above across after again all also am
	always another any anyone anything around away back because before behind being
	below between both came can come comes could down each even ever every few find
	first get gets give go goes going gone got here herself him himself how
	just keep knew know known last let like little long look looked looking looks
	made make makes many may might more most much must myself never new next now
	off old once one only onto other our ours out over own really right said same
	say says see seem seemed seen shall should since some someone something still
	such take takes tell than thing things think though through too took toward
	towards two under until up upon us use very want way well went while why would
	yes yet yourself thought told`))

// relevanceTerms is SearchTerms without the common words, with "cities" read as
// "city" and "wolves" as "wolf", and Korean words cut into character pairs, as their particles are
// written onto them.
func relevanceTerms(text string) []string {
	var out []string
	for _, term := range SearchTerms(text) {
		switch {
		case commonWords[term]:
		case hasHangul(term):
			runes := []rune(term)
			for i := 0; i+1 < len(runes); i++ {
				out = append(out, string(runes[i:i+2]))
			}
		case len(term) > 3 && strings.HasSuffix(term, "ie"):
			out = append(out, term[:len(term)-2]+"y")
		case strings.HasSuffix(term, "lve") || strings.HasSuffix(term, "rve"):
			out = append(out, term[:len(term)-2]+"f")
		default:
			out = append(out, term)
		}
	}
	return out
}

// passage is one part of an entry as BM25 counts it.
type passage struct {
	counts map[string]int
	length int
}

type document struct {
	heading  map[string]bool // terms of the name and keywords
	passages []passage
	terms    map[string]bool // of the whole entry
}

// documents keeps the counted entries between pulls, which read the same books
// again and again. It is emptied when it has grown past any real library.
var documents = struct {
	sync.Mutex
	m     map[[2]string]*document
	bytes int
}{m: map[[2]string]*document{}}

const documentCacheBytes = 32 << 20

func documentOf(e Entry) *document {
	key := [2]string{e.Name + "\n" + strings.Join(e.triggerKeywords(), "\n"), e.triggerDescription()}
	documents.Lock()
	defer documents.Unlock()
	if d, ok := documents.m[key]; ok {
		return d
	}
	heading := relevanceTerms(key[0])
	d := &document{heading: tokenSet(heading), terms: tokenSet(heading)}
	for _, text := range passagesOf(key[1]) {
		terms := append(relevanceTerms(text), heading...)
		p := passage{counts: map[string]int{}, length: len(terms)}
		for _, term := range terms {
			p.counts[term]++
			d.terms[term] = true
		}
		d.passages = append(d.passages, p)
	}
	if documents.bytes += len(key[0]) + len(key[1]); documents.bytes > documentCacheBytes {
		clear(documents.m)
		documents.bytes = len(key[0]) + len(key[1])
	}
	documents.m[key] = d
	return d
}

// passagesOf cuts text at line breaks, and long lines at sentence ends, into
// parts of about passageRunes that overlap a little.
func passagesOf(text string) []string {
	var pieces []string
	for _, line := range strings.SplitAfter(text, "\n") {
		if utf8.RuneCountInString(line) <= overlapRunes {
			pieces = append(pieces, line)
			continue
		}
		start, runes := 0, 0
		for i, r := range line {
			runes++
			end := i + utf8.RuneLen(r)
			// A sentence end, or a space when a sentence runs on too long.
			if strings.ContainsRune(".!?。！？", r) || r == ' ' && runes > passageRunes/2 {
				pieces = append(pieces, line[start:end])
				start, runes = end, 0
			}
		}
		pieces = append(pieces, line[start:])
	}

	var out []string
	first, size := 0, 0
	for i, piece := range pieces {
		n := utf8.RuneCountInString(piece)
		if size > 0 && size+n > passageRunes {
			out = append(out, strings.Join(pieces[first:i], ""))
			// Keep the last pieces of that passage as the start of this one.
			first, size = i, 0
			for first > 0 {
				before := utf8.RuneCountInString(pieces[first-1])
				if size+before > overlapRunes {
					break
				}
				first--
				size += before
			}
		}
		size += n
	}
	return append(out, strings.Join(pieces[first:], ""))
}

// query is the terms of the messages an entry reads for relevance, with their
// weights.
func (e Entry) query(ctx Context) map[string]float64 {
	if !e.Scope.Chat || e.MatchTurns <= 0 {
		return nil
	}
	turns := e.scannedTurns(ctx, windowTurns(ctx.Chat, e.MatchTurns, 0))
	out := map[string]float64{}
	for i, t := range turns {
		weight := 1.0
		if i < len(turns)-freshTurns {
			weight = olderWeight
		}
		for _, term := range relevanceTerms(t.Text) {
			out[term] = max(out[term], weight)
		}
	}
	return out
}

// relevant returns the entries with relevance on, not yet chosen, that are
// about the recent messages, best first and ranked from 1. An entry needs two
// words in common with them, or one from its name or keywords, and words that
// many entries share count for little.
func relevant(entries []Entry, chosen map[string]Match, ctx Context) []Entry {
	var wanted []int
	for i, e := range entries {
		if _, ok := chosen[e.Tag()]; !ok && e.Relevance && e.Scope.RecursionOnly == 0 {
			wanted = append(wanted, i)
		}
	}
	if len(wanted) == 0 {
		return nil
	}
	docs := make([]*document, len(entries))
	passages, words := 0, 0
	for i, e := range entries {
		docs[i] = documentOf(e)
		for _, p := range docs[i].passages {
			passages++
			words += p.length
		}
	}
	average := float64(words) / float64(max(passages, 1))
	if average == 0 {
		return nil
	}

	type queryKey struct {
		turnType           string
		matchTurns, usedUp int
	}
	queries := map[queryKey]map[string]float64{}
	frequency := map[string]int{}
	idf := func(n int) float64 {
		return math.Log(1 + (float64(len(docs)-n)+0.5)/(float64(n)+0.5))
	}
	floor := idf(min(rareEntries, 1+len(docs)/20))

	type hit struct {
		at    int
		score float64
	}
	var found []hit
	best := 0.0
	for _, i := range wanted {
		e := entries[i]
		key := queryKey{e.TurnType, e.MatchTurns, e.usedThrough(ctx)}
		if !e.Scope.Chat {
			continue
		}
		query, ok := queries[key]
		if !ok {
			query = e.query(ctx)
			queries[key] = query
		}
		// The terms in a fixed order, so equal input gives equal scores.
		var shared []string
		for term := range query {
			if docs[i].terms[term] {
				shared = append(shared, term)
			}
		}
		if len(shared) == 0 {
			continue
		}
		slices.Sort(shared)
		weights := make([]float64, len(shared))
		for n, term := range shared {
			count, ok := frequency[term]
			if !ok {
				for _, d := range docs {
					if d.terms[term] {
						count++
					}
				}
				frequency[term] = count
			}
			weights[n] = idf(count)
		}
		score := 0.0
		for _, p := range docs[i].passages {
			sum, rarity, hits, named := 0.0, 0.0, 0, false
			for n, term := range shared {
				tf := float64(p.counts[term])
				if tf == 0 {
					continue
				}
				hits++
				named = named || docs[i].heading[term]
				rarity += weights[n]
				sum += weights[n] * query[term] * tf * (relevanceK + 1) /
					(tf + relevanceK*(1-relevanceB+relevanceB*float64(p.length)/average))
			}
			if (hits > 1 || named) && rarity >= floor {
				score = max(score, sum)
			}
		}
		if score > 0 {
			found = append(found, hit{i, score})
			best = max(best, score)
		}
	}
	found = slices.DeleteFunc(found, func(h hit) bool { return h.score < best*topShare })
	slices.SortStableFunc(found, func(a, b hit) int {
		switch {
		case a.score > b.score:
			return -1
		case a.score < b.score:
			return 1
		case pickLess(entries[a.at], entries[b.at]):
			return -1
		}
		return 1
	})
	out := make([]Entry, len(found))
	for n, h := range found {
		out[n] = entries[h.at]
		out[n].Rank = n + 1
	}
	return out
}
