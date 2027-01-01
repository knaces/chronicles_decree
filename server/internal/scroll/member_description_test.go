package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

// A member's description reaches a party or reaction call once: as lore when
// it is placed, otherwise with the member.
func TestMemberDescriptionIsSentOnce(t *testing.T) {
	const text = "MIRA STORY"
	entry := func(change func(*lore.Entry)) lore.Entry {
		e := alwaysOnLore("mira:description", "", text)
		e.Home, e.Self, e.Character = lore.HomeCharacter, "Mira", "Mira"
		change(&e)
		return e
	}
	for name, tc := range map[string]struct {
		entry      lore.Entry
		withMember bool
		times      int
	}{
		"baked":         {entry(func(*lore.Entry) {}), false, 1},
		"at the end":    {entry(func(e *lore.Entry) { e.Transient = true }), false, 1},
		"not triggered": {entry(func(e *lore.Entry) { e.TurnCount, e.Keywords = 0, []string{"zeppelin"} }), true, 1},
		"switched off":  {entry(func(e *lore.Entry) { e.Enabled = false }), false, 0},
	} {
		for _, profile := range []ProfileKind{ProfilePartyPiggyback, ProfilePartyShort, ProfileUniverseParty, ProfileUniverseShort} {
			t.Run(name+"/"+string(profile), func(t *testing.T) {
				sheet := CharacterSheet{ID: "mira", Name: "Mira", Description: text, DescriptionEntry: &tc.entry}
				snap := Snapshot{
					Rows:         []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}, {ID: "r2", Position: 2, Role: "assistant", Text: "hi"}},
					Characters:   map[string]CharacterSheet{"mira": sheet},
					PartyPrompts: PartyPrompts{MemberInfo: "BASE", Members: []MemberFacts{{Name: "Mira", More: []string{"Personality: dry"}}}},
				}
				if ref, on := sheet.DescriptionLore(promptscope.Party, true); on {
					snap.PartyPrompts.Members[0].Description = text
					snap.PartyPrompts.Members[0].DescriptionRef = ref
				}
				eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
				pull := func(step string, withMember bool, times int) {
					t.Helper()
					p, err := pullOnce(t, eng, snap, testConn(32768), Main{}, profile)
					if err != nil {
						t.Fatal(err)
					}
					if got := timesInPrompt(p, text); got != times {
						t.Errorf("%s: description sent %d times, want %d", step, got, times)
					}
					info := "BASE\n\nName: Mira\n"
					if withMember {
						info += "Description: " + text + "\n"
					}
					if !strings.Contains(payloadText(p), info+"Personality: dry") {
						t.Errorf("%s: member info is not %q in:\n%s", step, info, payloadText(p))
					}
				}
				pull("first", tc.withMember, tc.times)
				pull("again", tc.withMember, tc.times)
				if name == "not triggered" {
					snap.Rows = append(snap.Rows, Row{ID: "r3", Position: 3, Role: "user", Text: "a zeppelin"})
					pull("triggered", false, 1)
				}
			})
		}
	}
}
