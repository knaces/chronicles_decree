package httpapi_test

import (
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// A section for a name that is not in the group is kept without a speaker.
func TestGroupedReplyWithUnknownName(t *testing.T) {
	f := newE2EFixture(t)
	chatID, _ := f.newMarkedParty(t, "Unknown name", "user", "Alice", "Bob")
	f.putParty(t, chatID, "grouped", "user", []map[string]any{
		e2ePartyMember("Alice", "", true, []string{"probability:1"}), e2ePartyMember("Bob", "", true, []string{"probability:1"})})
	before := len(f.dbRows(t, chatID))
	f.queueTexts(`<turn character="Alice">Hello.</turn><turn character="Zed">Who am I?</turn>`)
	job := f.partyFlowJob(t, chatID, "party", map[string]any{}, "unknown")
	rows := f.dbRows(t, chatID)[before:]
	if got := rowTexts(rows); !reflect.DeepEqual(got, []string{"Hello.", "Who am I?"}) || rows[1].MemberID != "" || rows[1].Author != "" {
		t.Fatalf("rows = %+v", rows)
	}
	if len(job.AttemptErrors) != 1 || !strings.Contains(job.AttemptErrors[0].Message, "Zed") {
		t.Fatalf("attempt errors = %+v", job.AttemptErrors)
	}
}

// One member's failed call leaves the others' replies and nothing reserved.
func TestFailedPartyCallKeepsTheOthers(t *testing.T) {
	f := newE2EFixture(t)
	chatID, stages := f.newMarkedParty(t, "One fails", "user", "Alice", "Bob")
	before := len(f.dbRows(t, chatID))
	f.fake.Queue(
		e2eReply{Match: "MARK-Alice", Status: http.StatusBadRequest},
		e2eReply{Match: "MARK-Bob", Events: []e2eEvent{{Kind: "text", Text: "Bob answers"}}})
	resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "one-fails")
	frames := readE2EFrames(t, resp, nil)
	want := map[string][]string{stages[0]: {"error"}, stages[1]: {"done"}}
	if got := e2eTerminals(t, frames); !reflect.DeepEqual(got, want) {
		t.Fatalf("terminals = %v, want %v", got, want)
	}
	if got := rowTexts(f.dbRows(t, chatID)[before:]); !reflect.DeepEqual(got, []string{"Bob answers"}) {
		t.Fatalf("rows = %q", got)
	}
	if left := f.sp.Chat.Stages(chatID); len(left) != 0 {
		t.Fatalf("reservations left: %+v", left)
	}
}

// Stop while the first of two asked members writes: what it wrote stays, the
// second is not asked, and nothing stays reserved.
func TestStopWithSeveralAsked(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "Stop asked", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	gate := f.fake.NewGate()
	base := f.fake.RequestCount()
	// The reasoning event follows the text, so seeing it proves the text arrived.
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Alice starts"}, {Kind: "reasoning", Text: "r"}}, AfterEvent: 2, AfterGate: gate})
	resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{"member_ids": ids}, "stop-asked")
	sent := false
	frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
		if fr.Event == "reasoning" && !sent {
			sent = true
			f.submitAction(t, chatID, "cancel", map[string]any{}, "stop-asked-cancel").expect(t, http.StatusAccepted)
		}
	})
	gate.Close()
	if last := frames[len(frames)-1].Event; last != "cancelled" {
		t.Fatalf("frames = %v", e2eEventNames(frames))
	}
	if got := rowTexts(f.dbRows(t, chatID)); !reflect.DeepEqual(got, []string{"Scene", "Main", "Alice starts"}) {
		t.Fatalf("rows = %q", got)
	}
	if n := f.fake.RequestCount() - base; n != 1 {
		t.Fatalf("requests = %d, want one", n)
	}
	if left := f.sp.Chat.Stages(chatID); len(left) != 0 {
		t.Fatalf("reservations left: %+v", left)
	}
}

// A member taken out of the party while its reply is written keeps the reply.
func TestMemberRemovedWhileReplying(t *testing.T) {
	f := newE2EFixture(t)
	chatID, ids := f.askedParty(t, "Removed", chatRow("user", "Scene"), chatRow("assistant", "Main"))
	gate := f.fake.NewGate()
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Bob"}, {Kind: "reasoning", Text: "r"}, {Kind: "text", Text: " leaves"}}, AfterEvent: 2, AfterGate: gate})
	resp, _ := f.openActionSSE(t, chatID, "party", askPayload(ids[1]), "removed")
	removed := false
	frames := readE2EFrames(t, resp, func(fr actionSSEFrame) {
		if fr.Event == "reasoning" && !removed {
			removed = true
			f.putParty(t, chatID, "parallel", "user", []map[string]any{e2ePartyMember("Alice", "", false, []string{"probability:1"})})
			gate.Close()
		}
	})
	if last := frames[len(frames)-1].Event; last != "job_done" {
		t.Fatalf("frames = %v", e2eEventNames(frames))
	}
	rows := f.dbRows(t, chatID)
	if last := rows[len(rows)-1]; last.Text != "Bob leaves" || last.Author != "Bob" {
		t.Fatalf("last row = %+v", last)
	}
}
