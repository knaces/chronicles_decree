package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/universe"
)

const tallyExtension = `{"ext_uid":"walk.tally","name":"Tally","namespaces":[{"name":"marks","label":"Marks","fields":[{"name":"count","type":"number"}],
 "schema":{"type":"object","properties":{"count":{"type":"number"}}}}],
 "init":{"marks":{"main":{"count":0}}},
 "commands":[{"name":"tally","target":"marks"}]}`

const tallyRules = `{"response":[{"id":"tick","name":"tick","targets":["to_user_response","to_party_response","to_party_generation"],"find":"\\[tick\\]","replace":"","command":"/tally main add {\"count\": 1}"}]}`

func walkLore(text string, change func(*lore.Spec)) json.RawMessage {
	s := lore.Spec{Description: text}
	if change != nil {
		change(&s)
	}
	raw, _ := json.Marshal(s)
	return raw
}

func walkKeyword(words ...string) func(*lore.Spec) {
	return func(s *lore.Spec) { s.Match = &lore.MatchSpec{Keyword: &lore.Keyword{List: words}} }
}

// walk plays a chat whose card and characters use every part a prompt can have,
// and reads the requests as the provider got them. Each part's text names it.
type walk struct {
	*e2eFixture
	t       *testing.T
	chatID  string
	members []string
	n       int
}

func newWalk(t *testing.T, mode, reaction string) *walk {
	return newWalkOn(t, newE2EFixture(t), mode, reaction)
}

func newWalkOn(t *testing.T, f *e2eFixture, mode, reaction string) *walk {
	w := &walk{e2eFixture: f, t: t}
	yes := true
	data := universe.CardData{
		Example: "CARD-EXAMPLE",
		Instructions: []universe.InstructionSet{
			{Name: "world", Instructions: "INSTR-ALL {{self}} {{user}}", DefaultToggle: true},
			{Name: "narr", Instructions: "INSTR-USER", DefaultToggle: true, Scope: []string{"user"}},
			{Name: "part", Instructions: "INSTR-PARTY", DefaultToggle: true, Scope: []string{"party"}},
			{Name: "univ", Instructions: "INSTR-UNIVERSE", DefaultToggle: true, Scope: []string{"universe"}},
			{Name: "off", Instructions: "INSTR-OFF"},
		},
		PostInstructions: []universe.InstructionSet{
			{Name: "p-world", Instructions: "POST-ALL", DefaultToggle: true},
			{Name: "p-narr", Instructions: "POST-USER", DefaultToggle: true, Scope: []string{"user"}},
			{Name: "p-part", Instructions: "POST-PARTY", DefaultToggle: true, Scope: []string{"party"}},
			{Name: "p-univ", Instructions: "POST-UNIVERSE", DefaultToggle: true, Scope: []string{"universe"}},
		},
		Scenarios: []universe.Scenario{
			{Name: "start", Instruction: "SCENARIO-ONE", PostInstruction: "SCENPOST-ONE", Greetings: []string{"Greeting one.", "Greeting two."}},
			{Name: "second", Instruction: "SCENARIO-TWO", PostInstruction: "SCENPOST-TWO", Greetings: []string{"Other opening."}},
		},
		Lorebook: []universe.LoreEntry{
			{Key: "always", Position: 1, Spec: walkLore("LORE-ALWAYS", nil)},
			{Key: "harbor", Position: 2, Spec: walkLore("LORE-HARBOR", walkKeyword("harbor"))},
			{Key: "moon", Position: 3, Spec: walkLore("LORE-MOON", func(s *lore.Spec) { walkKeyword("moon")(s); s.Transient = &yes; one := 1; s.Match.MatchTurns = &one })},
			{Key: "chained", Position: 4, Spec: walkLore("LORE-CHAINED", func(s *lore.Spec) { walkKeyword("LORE-HARBOR")(s); s.Scope.Lorebooks = &yes })},
		},
		Regex:      json.RawMessage(tallyRules),
		Extensions: []universe.ExtensionDefinition{{UID: "walk.tally", Raw: json.RawMessage(tallyExtension)}},
	}
	card, err := f.sp.Universes.Update(f.ctx, f.card.ID, f.card.Revision, universe.CardInput{Name: "Walk World", Data: data})
	if err != nil {
		t.Fatal(err)
	}
	f.card = card
	var members []map[string]any
	for _, name := range []string{"Mira", "Tom"} {
		sheet, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: name, Data: character.SheetData{
			Description: character.Entry{Description: "DESC-" + name}, Appearance: "LOOK-" + name, Personality: "PERS-" + name,
			Example:          "EX-" + name,
			Instructions:     []universe.InstructionSet{{Name: "i", Instructions: "CI-" + name, DefaultToggle: true}},
			PostInstructions: []universe.InstructionSet{{Name: "p", Instructions: "CP-" + name, DefaultToggle: true}},
		}})
		if err != nil {
			t.Fatal(err)
		}
		members = append(members, e2ePartyMember(name, sheet.ID, true, []string{"probability:1"}))
	}
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats", map[string]any{
		"name": "walk", "universe_id": f.card.ID, "scenario": "start", "connection_id": f.conn.ID, "promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	w.chatID = created.Chat.ID
	for _, m := range f.putParty(t, w.chatID, mode, reaction, members).Members {
		w.members = append(w.members, m.ID)
	}
	return w
}

func requestText(r e2eUpstreamRequest) string {
	raw, _ := r.Body["messages"].([]any)
	var b strings.Builder
	for _, m := range raw {
		mm := m.(map[string]any)
		fmt.Fprintf(&b, "\n<<%v>>\n%v", mm["role"], mm["content"])
	}
	return b.String()
}

// act runs one action with these replies in store and returns its requests.
func (w *walk) act(typ string, payload map[string]any, replies ...string) (sent []string) {
	w.t.Helper()
	w.fake.dropUnused()
	from := w.fake.RequestCount()
	w.queueTexts(replies...)
	w.n++
	w.partyFlowJob(w.t, w.chatID, typ, payload, fmt.Sprintf("walk-%d", w.n))
	for ; from < w.fake.RequestCount(); from++ {
		sent = append(sent, requestText(w.fake.RequestAt(from)))
	}
	if len(sent) != len(replies) {
		w.t.Fatalf("%s made %d calls, want %d", typ, len(sent), len(replies))
	}
	return sent
}

func (w *walk) regenerate(replies ...string) []string {
	w.t.Helper()
	return w.act("regenerate", map[string]any{"keepThrough": w.newestUser(),
		"stages": []map[string]any{{"stage": "main"}, {"stage": "party"}}}, replies...)
}

// textLines are the lines of a prompt in no order, without message bounds and
// the numbers of lore entries, whose place changes with a rebuild.
func textLines(prompt string) []string {
	var out []string
	for _, line := range strings.Split(prompt, "\n") {
		if line != "" && !strings.HasPrefix(line, "<<") && !strings.HasPrefix(line, "[G") {
			out = append(out, line)
		}
	}
	slices.Sort(out)
	return out
}

// upTo is a prompt through the last place of a text.
func upTo(prompt, text string) string {
	return prompt[:strings.LastIndex(prompt, text)+len(text)]
}

// rebuildSeldom keeps the interval out of a test: prompts grow for 50 turns.
func (w *walk) rebuildSeldom() {
	w.t.Helper()
	conn, err := w.sp.Providers.GetConnection(w.ctx, w.conn.ID)
	if err != nil {
		w.t.Fatal(err)
	}
	settings := json.RawMessage(`{"budget":{"mode":"advanced","rebuild_turns":50}}`)
	if _, err := w.sp.Providers.UpdateConnection(w.ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Scroll: settings}); err != nil {
		w.t.Fatal(err)
	}
}

// Every way a party and the universe can answer: each call gets the parts meant
// for it, a prompt that grew turn by turn holds the text a new one would, and
// the next turn and a second try start with what was already sent.
func TestRequestsOfEveryCall(t *testing.T) {
	for _, tc := range []struct {
		mode, reaction string
		replies        []string
		scopes         []string // of the calls
	}{
		{"parallel", "grouped", []string{"Main.", "Mira.", "Tom.", "World."}, []string{"USER", "PARTY", "PARTY", "UNIVERSE"}},
		{"sequential", "user", []string{"Main.", "Mira.", "Tom."}, []string{"USER", "PARTY", "PARTY"}},
		{"grouped", "individual", []string{"Main.", `<turn character="Mira">Mira.</turn><turn character="Tom">Tom.</turn>`, "World to Mira.", "World to Tom."},
			[]string{"USER", "PARTY", "UNIVERSE", "UNIVERSE"}},
	} {
		t.Run(tc.mode+" "+tc.reaction, func(t *testing.T) {
			w := newWalk(t, tc.mode, tc.reaction)
			w.rebuildSeldom()
			var before, sent []string
			for _, text := range []string{"Hello.", "To the harbor under the moon.", "On.", "Further."} {
				before, sent = sent, w.act("send", map[string]any{"text": text}, tc.replies...)
				for i, last := range before {
					if !strings.HasPrefix(sent[i], last[:strings.LastIndex(last, "\n<<assistant>>")]) {
						t.Fatalf("call %d of %q does not extend its last prompt:\n%s\n---\n%s", i, text, last, sent[i])
					}
				}
			}
			for i, prompt := range sent {
				for _, part := range []string{"INSTR-ALL Walk World Tester", "CARD-EXAMPLE", "EX-Mira", "EX-Tom", "SCENARIO-ONE", "SCENPOST-ONE", "LORE-ALWAYS", "LORE-HARBOR",
					"LORE-CHAINED", "LORE-MOON", "POST-ALL", "INSTR-" + tc.scopes[i], "POST-" + tc.scopes[i]} {
					if n := strings.Count(prompt, part); n != 1 {
						t.Errorf("call %d has %s %d times", i, part, n)
					}
				}
				for _, scope := range []string{"OFF", "USER", "PARTY", "UNIVERSE"} {
					if scope != tc.scopes[i] && strings.Contains(prompt, "-"+scope+"\n") {
						t.Errorf("call %d has a part for %s", i, scope)
					}
				}
				if strings.Contains(prompt, "Mira: World") {
					t.Errorf("call %d gives the universe's words to a member", i)
				}
			}
			if !strings.HasSuffix(sent[0], "<<user>>\nFurther.") {
				t.Errorf("the user's message is not last:\n%s", sent[0])
			}

			again := w.regenerate(tc.replies...)
			if !slices.Equal(again, sent) {
				t.Errorf("a second try sends another prompt")
			}
			// A setting of the prompt builds every prompt anew.
			w.patchSettings(t, w.chatID, map[string]any{"toggles.promptbook": map[string]any{"none": true}})
			for i, prompt := range w.regenerate(tc.replies...) {
				if prompt == sent[i] {
					t.Errorf("call %d was not built anew", i)
				}
				if got, want := textLines(prompt), textLines(sent[i]); !slices.Equal(got, want) {
					t.Errorf("call %d differs when built anew:\n%s\n---\n%s", i, sent[i], prompt)
				}
			}
		})
	}
}

// A regenerate that fails puts the old reply back; the next message still
// starts with the prompt the provider has.
func TestFailedRegenerateKeepsTheCachedPrompt(t *testing.T) {
	w := newWalk(t, "parallel", "grouped")
	w.rebuildSeldom()
	turn := []string{"Main.", "Mira.", "Tom.", "World."}
	w.act("send", map[string]any{"text": "Hello."}, turn...)
	last := w.act("send", map[string]any{"text": "To the harbor."}, turn...)
	rows := len(w.dbRows(t, w.chatID))

	w.fake.dropUnused()
	w.fake.Queue(e2eReply{Status: http.StatusBadRequest})
	w.partyFlowJob(t, w.chatID, "regenerate", map[string]any{}, "fails")
	if n := len(w.dbRows(t, w.chatID)); n != rows {
		t.Fatalf("rows = %d, want %d back", n, rows)
	}
	next := w.act("send", map[string]any{"text": "On."}, turn...)
	for i, call := range []string{"scene", "Mira", "Tom", "reaction"} {
		if !strings.HasPrefix(next[i], upTo(last[i], "LORE-CHAINED")) {
			t.Errorf("the %s prompt starts anew:\n%s\n---\n%s", call, last[i], next[i])
		}
	}
}

// Settings no prompt reads, and another model and back, leave every prompt as
// the provider has it; a connection with another size builds them anew.
func TestSettingsThatKeepTheCachedPrompt(t *testing.T) {
	w := newWalk(t, "parallel", "grouped")
	w.rebuildSeldom()
	turn := []string{"Main.", "Mira.", "Tom.", "World."}
	// Saving a connection builds every prompt anew, so they come first.
	connection := func(kind, model string, size int) string {
		c, err := w.sp.Providers.CreateConnection(w.ctx, provider.ConnectionInput{
			Name: kind + model + fmt.Sprint(size), Type: kind, APIID: w.conn.APIID, Model: model, ContextSize: size, MaxConcurrency: 1})
		if err != nil {
			t.Fatal(err)
		}
		return c.ID
	}
	image, speech := connection("image", "img", 4096), connection("tts", "voice", 4096)
	other, smaller := connection("chat", "gpt-other", 8192), connection("chat", w.conn.Model, 8000)
	w.act("send", map[string]any{"text": "Hello."}, turn...)
	sent := w.act("send", map[string]any{"text": "To the harbor."}, turn...)

	w.patchSettings(t, w.chatID, map[string]any{
		"chat.internet_pictures": "always", "history.main_turns": 7, "history.older_turns": 7, "history.main_images": 7, "history.older_images": 7,
		"image.connection_id": image, "image.auto_max": 3, "image.auto_turns": 3, "image.auto_rest": 3, "image.auto_per_speaker": true,
		"image.scene_backgrounds": true, "image.width": 512, "image.height": 512, "image.steps": 9, "image.cfg": 3.5,
		"speech.connection_id": speech, "speech.read": "dialogue", "speech.auto": true, "speech.narrator_voice": "alto",
		"party.chat.reading_speed": 480, "party.chat.wait_for_me": true, "party.chat.reply_limit": 3, "party.chat.cut_on_pause": true,
		"party.chat.mentions": 2.0, "party.chat.variety": 2.0, "party.chat.world": true, "party.chat.world_triggers": []string{"turn:any:3"},
	})
	if !slices.Equal(w.regenerate(turn...), sent) {
		t.Error("settings no prompt reads changed the prompts")
	}

	w.patchSettings(t, w.chatID, map[string]any{"connection_id": other})
	w.regenerate(turn...)
	w.patchSettings(t, w.chatID, map[string]any{"connection_id": w.conn.ID})
	if !slices.Equal(w.regenerate(turn...), sent) {
		t.Error("the prompts did not outlast another model")
	}
	w.patchSettings(t, w.chatID, map[string]any{"connection_id": smaller})
	for i, prompt := range w.regenerate(turn...) {
		if prompt == sent[i] {
			t.Errorf("call %d was not built for the other size", i)
		}
	}
}
