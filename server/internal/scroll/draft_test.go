package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/promptscope"
)

// A draft reads the prefix the scene sent, leaves the scene's own entry alone,
// and ends with its instruction instead of the texts about the reply.
func TestDraftSharesTheScenePrefixAndStaysOutOfItsEntry(t *testing.T) {
	c := newStabilityChat(t, 8192, 4)
	c.src.snap.FinalInstruction = "FINALTEXT"
	c.src.snap.ActionWriter = "WRITERTEXT"
	scene := c.send("open the gate")
	if all := payloadText(scene); !strings.Contains(all, "FINALTEXT") || !strings.Contains(all, "WRITERTEXT") {
		t.Fatalf("setup: %s", all)
	}
	c.commit("open the gate", "it opens")

	draft := c.pullAs(ProfileDraft, promptscope.ScopeDraft, Main{Kind: MainContinue, Text: "DRAFTTEXT"})
	all := payloadText(draft)
	if draft.PrefixHash != scene.PrefixHash || !strings.HasPrefix(reusable(draft), reusable(scene)) {
		t.Fatalf("draft does not extend the scene prompt:\n%s", all)
	}
	if last := draft.Main[len(draft.Main)-1]; last.Text != "DRAFTTEXT" || last.Role != "user" {
		t.Fatalf("last block = %+v", last)
	}
	if strings.Contains(all, "FINALTEXT") || strings.Contains(all, "WRITERTEXT") {
		t.Fatalf("draft carries reply instructions: %s", all)
	}
	if next := c.send("walk on"); next.Rebuilt || next.PrefixHash != scene.PrefixHash {
		t.Fatalf("scene rebuilt=%v after a draft", next.Rebuilt)
	}
}

func payloadText(p Payload) string {
	var out strings.Builder
	for _, b := range p.Blocks {
		out.WriteString(b.Text + "\n")
	}
	return out.String()
}
