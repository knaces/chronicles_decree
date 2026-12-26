package lore_test

import (
	"fmt"
	"math/rand"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/tokenizer"
)

// The running total picks the same entries as counting the whole block for
// every entry, with far less text counted.
func TestSelectMatchesCountingTheWholeBlock(t *testing.T) {
	counter := tokenizer.NewFactory().ForConnection("", "gpt-4o")
	words := strings.Fields("the ancient gate of Varn, stands sealed. beyond a river where merchants trade 12 amber \n salt & rumor!")
	homes := []string{lore.HomeChat, lore.HomeUniverse, lore.HomeUser}
	r := rand.New(rand.NewSource(7))
	counted, plain := 0, 0
	for round := 0; round < 60; round++ {
		var entries []lore.Entry
		for i := 0; i < 40; i++ {
			var b strings.Builder
			for k := 0; k < 1+r.Intn(60); k++ {
				b.WriteString(words[r.Intn(len(words))] + " ")
			}
			entries = append(entries, lore.Entry{
				Home: homes[r.Intn(3)], ID: fmt.Sprint(i + 1), Name: fmt.Sprintf("e%d", i),
				Enabled: true, Order: i, Priority: r.Intn(5), Description: b.String(),
			})
		}
		limit := 1 + r.Intn(900)
		got := lore.Select(lore.SelectionInput{
			Budget: lore.BudgetConfig{MCW: 1000000, Tokens: limit}, Baked: entries,
			Count: func(s string) int { counted += len(s); return counter.Count(s) },
		})

		var want []lore.Entry
		for priority := 0; priority < 5; priority++ {
			for _, home := range homes {
				for _, e := range entries {
					if e.Priority != priority || e.Home != home {
						continue
					}
					text := lore.RenderBaked(append(append([]lore.Entry{}, want...), e))
					plain += len(text)
					if counter.Count(text) <= limit {
						want = append(want, e)
					}
				}
			}
		}
		if g, w := lore.RenderBaked(got.Baked), lore.RenderBaked(want); g != w {
			t.Fatalf("round %d, limit %d: picked %d entries, want %d", round, limit, len(got.Baked), len(want))
		}
	}
	if counted*2 > plain {
		t.Fatalf("counted %d bytes, plain method %d", counted, plain)
	}
}
