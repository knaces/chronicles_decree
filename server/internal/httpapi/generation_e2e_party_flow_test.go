package httpapi_test

import (
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
)

func (f *e2eFixture) partyFlowJob(t *testing.T, chatID, typ string, payload map[string]any, key string) httpapi.JobResponse {
	t.Helper()
	resp := f.submitAction(t, chatID, typ, payload, key)
	resp.expect(t, http.StatusAccepted)
	var act httpapi.ActionResponse
	resp.decode(t, &act)
	return e2eWaitJobView(t, f, act, 5*time.Second)
}

// A grouped universe reaction refers to the primary reply first and then to
// every party reply in slot order, and the job counts the stages with a row.
func TestGenerationE2EGroupedReactionOrderAndProgress(t *testing.T) {
	f := newE2EFixture(t)
	chatID, _ := f.newMarkedParty(t, "Reaction Order", "grouped", "Alice", "Bob", "Cara")
	for _, text := range []string{"alice speaks", "OFFSTAGE", "cara speaks", "the world stirs"} {
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
	}
	job := f.partyFlowJob(t, chatID, "party", map[string]any{}, "reaction-order")
	if job.StagesTotal != 4 || job.StagesCommitted != 3 {
		t.Fatalf("progress = %d of %d, want 3 of 4", job.StagesCommitted, job.StagesTotal)
	}
	text := f.fake.LastRequest().AllMessageText()
	last := -1
	for _, want := range []string{"Main reply", "alice speaks", "cara speaks"} {
		at := strings.LastIndex(text, want)
		if at <= last {
			t.Fatalf("%q is missing or out of order in the reaction prompt:\n%s", want, text)
		}
		last = at
	}
}

// The stream counts replies as the job view does: the total is known before the
// first party call, and a grouped reply with several rows is one stage.
func TestGenerationE2EStageProgressInStream(t *testing.T) {
	f := newE2EFixture(t)
	chatID, _ := f.newMarkedParty(t, "Progress", "grouped", "Alice", "Bob")
	progress := func(typ string, payload map[string]any) (got []generation.StageProgress, names []string) {
		resp, _ := f.openActionSSE(t, chatID, typ, payload, "progress-"+payload["text"].(string))
		frames := readE2EFrames(t, resp, nil)
		for _, fr := range frames {
			if fr.Event == "progress" {
				got = append(got, e2eFrameData[generation.StageProgress](t, fr))
			}
		}
		return got, e2eEventNames(frames)
	}
	for _, text := range []string{"main", "alice speaks", "OFFSTAGE", "the world stirs"} {
		f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: text}}})
	}
	got, names := progress("send", map[string]any{"text": "next"})
	want := []generation.StageProgress{{StagesTotal: 4, StagesCommitted: 1}, {StagesTotal: 4, StagesCommitted: 2}, {StagesTotal: 4, StagesCommitted: 3}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("progress = %+v, want %+v in %v", got, want, names)
	}

	f.putParty(t, chatID, "grouped", "off", []map[string]any{
		e2ePartyMember("Alice", "", true, []string{"probability:1"}), e2ePartyMember("Bob", "", true, []string{"probability:1"})})
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "again"}}})
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: `<turn character="Alice">One.</turn><turn character="Bob">Two.</turn>`}}})
	got, names = progress("send", map[string]any{"text": "once more"})
	want = []generation.StageProgress{{StagesTotal: 2, StagesCommitted: 1}, {StagesTotal: 2, StagesCommitted: 2}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("grouped progress = %+v, want %+v in %v", got, want, names)
	}
}

// A main reply that commits no row starts neither party nor universe stages.
func TestGenerationE2EUncommittedMainStartsNoReactions(t *testing.T) {
	f := newE2EFixture(t)
	for name, reply := range map[string]string{"empty": "", "suppressed": "<preplan>only a plan</preplan>"} {
		t.Run(name, func(t *testing.T) {
			chatID, _ := f.newMarkedParty(t, "No Main "+name, "grouped", "Alice")
			before := f.fake.RequestCount()
			f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: reply}}})
			job := f.partyFlowJob(t, chatID, "send", map[string]any{"text": "next"}, "no-main-"+name)
			if job.StagesCommitted != 0 {
				t.Fatalf("committed stages = %d, want 0", job.StagesCommitted)
			}
			for i := before; i < f.fake.RequestCount(); i++ {
				if text := f.fake.RequestAt(i).AllMessageText(); strings.Contains(text, "MARK-Alice") {
					t.Fatalf("party call ran without a main reply:\n%s", text)
				}
			}
			for _, row := range f.dbRows(t, chatID) {
				if row.Origin == "party" || row.Origin == "universe" {
					t.Fatalf("reaction row without a main reply: %+v", row)
				}
			}
		})
	}
}
