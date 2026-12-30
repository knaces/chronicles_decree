package httpapi_test

import (
	"strings"
	"testing"
)

// Every member's COT is kept with that member's own message, whether the
// members reply one by one or in one call, and stays out of the visible text.
func TestGenerationE2EPartyMembersKeepTheirCOT(t *testing.T) {
	f := newE2EFixture(t)
	members := []map[string]any{
		e2ePartyMember("Alice", "", true, []string{"probability:1"}), e2ePartyMember("Bob", "", true, []string{"probability:1"}),
		e2ePartyMember("Cara", "", true, []string{"probability:1"}),
	}
	for mode, replies := range map[string][]string{
		"sequential": {
			`<turn character="Alice"><preplan>INTENT: leave</preplan>Alice stands.</turn>`,
			`<turn character="Bob">Bob nods.</turn>`,
			`<turn character="Cara"><Preplan >INTENT: none</Preplan>OFFSTAGE</turn>`,
		},
		"grouped": {
			`<turn character="Alice"><preplan>INTENT: leave</preplan>Alice stands.</turn>` +
				`<turn character="Bob">Bob nods.</turn><turn character="Cara"><preplan>INTENT: none</preplan>OFFSTAGE</turn>`,
		},
	} {
		chatID := f.newChat(t, "Party COT "+mode)
		f.putParty(t, chatID, mode, "off", members)
		f.queueTexts(append([]string{"<preplan>SCENE: hall</preplan>The hall is dark."}, replies...)...)
		f.partyFlowJob(t, chatID, "send", map[string]any{"text": "I wait."}, "cot-"+mode)
		if text := f.fake.LastRequest().AllMessageText(); strings.Count(text, "INTENT: what the character wants now") != 1 ||
			strings.Contains(text, "SCENE: place, time") {
			t.Fatalf("%s: the call does not ask for a member's COT alone:\n%s", mode, text)
		}
		got := map[string]string{}
		for _, row := range f.dbRows(t, chatID) {
			if row.Role == "assistant" {
				got[row.Text] = chatRowByID(t, f.sp, chatID, row.ID).Summary
			}
		}
		want := map[string]string{"The hall is dark.": "SCENE: hall", "Alice stands.": "INTENT: leave", "Bob nods.": ""}
		if len(got) != len(want) {
			t.Fatalf("%s: rows = %v", mode, got)
		}
		for text, cot := range want {
			if kept, ok := got[text]; !ok || kept != cot {
				t.Errorf("%s: %q keeps %q, want %q", mode, text, kept, cot)
			}
		}
	}
}
