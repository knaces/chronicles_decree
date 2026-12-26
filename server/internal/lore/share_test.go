package lore

import (
	"fmt"
	"strings"
	"testing"
)

func shareEntries(prefix string, n int, transient bool) []Entry {
	var out []Entry
	for i := 0; i < n; i++ {
		out = append(out, Entry{Home: HomeUniverse, ID: fmt.Sprintf("%s%d", prefix, i),
			Name: fmt.Sprintf("%s%d", prefix, i), Enabled: true, Priority: DefaultPriority,
			Transient: transient, Description: strings.Repeat("x", 60)})
	}
	return out
}

// Normal and transient lore share the cap 60/40. A side that needs less lends
// the rest to the other, in both directions, and forced lore takes no share.
func TestSelectSharesBorrowBothWays(t *testing.T) {
	const ceiling, slack = 2000, 80 // slack: less than one more entry
	run := func(normal, transient int, forced ...Entry) Selection {
		return Select(SelectionInput{
			Budget:    BudgetConfig{MCW: 100000, Tokens: ceiling, TransientPercent: 40},
			Baked:     append(shareEntries("n", normal, false), forced...),
			Transient: shareEntries("t", transient, true),
		})
	}
	near := func(name string, got, want int) {
		t.Helper()
		if got > want || got < want-slack {
			t.Errorf("%s = %d, want just under %d", name, got, want)
		}
	}

	full := run(60, 60)
	near("both full: normal", full.RegularBakedTokens, 1200)
	near("both full: total", full.LB, ceiling)

	few := run(3, 60)
	if len(few.Baked) != 3 || few.RegularTransientTokens <= 800 {
		t.Errorf("transient did not borrow: %d normal entries, %d transient tokens", len(few.Baked), few.RegularTransientTokens)
	}
	near("little normal: total", few.LB, ceiling)

	quiet := run(60, 3)
	if len(quiet.Transient) != 3 || quiet.RegularBakedTokens <= 1200 {
		t.Errorf("normal did not borrow: %d transient entries, %d normal tokens", len(quiet.Transient), quiet.RegularBakedTokens)
	}
	near("little transient: total", quiet.LB, ceiling)

	forced := shareEntries("forced", 5, false)
	for i := range forced {
		forced[i].IgnoreBudget = true
	}
	with := run(60, 60, forced...)
	if with.RegularBakedTokens != full.RegularBakedTokens || with.RegularTransientTokens != full.RegularTransientTokens {
		t.Errorf("forced lore changed the shares: %d/%d, want %d/%d", with.RegularBakedTokens,
			with.RegularTransientTokens, full.RegularBakedTokens, full.RegularTransientTokens)
	}
}
