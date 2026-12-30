package httpapi_test

import (
	"reflect"
	"testing"

	"chronicles-decree/server/internal/promptscope"
)

// A universe reaction answers what the party said: with a silent party the
// call is not made.
func TestGenerationE2ESilentPartySkipsReaction(t *testing.T) {
	f := newE2EFixture(t)
	names := []string{"Alice", "Bob"}
	say := func(match, text string) e2eReply {
		return e2eReply{Match: match, Events: []e2eEvent{{Kind: "text", Text: text}}}
	}
	for _, reaction := range []string{"grouped", "individual"} {
		t.Run("individual replies, "+reaction+" reaction", func(t *testing.T) {
			chatID, stages := f.newMarkedParty(t, "Silent "+reaction, reaction, names...)
			base := f.fake.RequestCount()
			f.fake.Queue(say("MARK-Alice", "OFFSTAGE"), say("MARK-Bob", "OFFSTAGE"))
			resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "silent-"+reaction)
			frames := readE2EFrames(t, resp, nil)
			if last := frames[len(frames)-1].Event; last != "job_done" {
				t.Fatalf("last frame = %s; frames=%v", last, e2eEventNames(frames))
			}
			if n := f.fake.RequestCount() - base; n != 2 {
				t.Errorf("requests = %d, want the two members only", n)
			}
			want := map[string][]string{stages[0]: {"remove"}, stages[1]: {"remove"}, promptscope.StageUniverse(1): {"remove"}}
			if reaction == "individual" {
				want[promptscope.StageUniverse(2)] = []string{"remove"}
			}
			if got := e2eTerminals(t, frames); !reflect.DeepEqual(got, want) {
				t.Errorf("terminals = %v, want %v", got, want)
			}
			if left := f.sp.Chat.Stages(chatID); len(left) != 0 {
				t.Errorf("reservations left: %+v", left)
			}
		})
	}
	t.Run("grouped reply", func(t *testing.T) {
		chatID, _ := f.newMarkedParty(t, "Silent group", "grouped", names...)
		f.putParty(t, chatID, "grouped", "grouped", []map[string]any{
			e2ePartyMember("Alice", "", true, []string{"probability:1"}), e2ePartyMember("Bob", "", true, []string{"probability:1"})})
		base := f.fake.RequestCount()
		f.fake.Queue(say("", `<turn character="Alice">OFFSTAGE</turn><turn character="Bob"></turn>`))
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "silent-group")
		readE2EFrames(t, resp, nil)
		if n := f.fake.RequestCount() - base; n != 1 {
			t.Errorf("requests = %d, want the group call only", n)
		}
	})
	t.Run("one voice is enough", func(t *testing.T) {
		chatID, stages := f.newMarkedParty(t, "One voice", "grouped", names...)
		f.fake.Queue(say("MARK-Alice", "OFFSTAGE"), say("MARK-Bob", "Bob answers"), say("", "The world reacts."))
		resp, _ := f.openActionSSE(t, chatID, "party", map[string]any{}, "one-voice")
		frames := readE2EFrames(t, resp, nil)
		if got := e2eTerminals(t, frames); !reflect.DeepEqual(got[promptscope.StageUniverse(1)], []string{"done"}) || !reflect.DeepEqual(got[stages[1]], []string{"done"}) {
			t.Errorf("terminals = %v", got)
		}
	})
}
