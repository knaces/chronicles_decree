package space_test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
)

type renameEnv struct {
	t    *testing.T
	sp   *space.Space
	chat string
}

func newRenameEnv(t *testing.T) *renameEnv {
	t.Helper()
	ctx := context.Background()
	m := space.NewManager(t.TempDir(), loadShippedDefaults(t), newTestClock().Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })
	sp, release, err := m.BeginUse(ctx, "acct-rename")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(release)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Gate"})
	if err != nil {
		t.Fatal(err)
	}
	e := &renameEnv{t: t, sp: sp, chat: created.ID}
	if _, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: 1, Members: []party.MemberInput{{Name: "Guard", TriggerMode: "normal"}, {Name: "Mira", TriggerMode: "normal"}},
		Order: "roster", ResponseMode: "parallel", UniverseReaction: "off",
	}); err != nil {
		t.Fatal(err)
	}
	return e
}

func (e *renameEnv) say(memberID, author, text string) chat.Row {
	e.t.Helper()
	in := chat.RowInput{Role: "user", Text: text}
	if memberID != "" {
		in = chat.RowInput{Role: "assistant", Origin: "party", MemberID: memberID, Author: author, Text: text, Meta: chat.RowMeta{Phase: "party"}}
	}
	row, err := e.sp.Chat.AppendRow(context.Background(), e.chat, in)
	if err != nil {
		e.t.Fatal(err)
	}
	return row
}

func (e *renameEnv) name(chatID string) string {
	e.t.Helper()
	p, err := e.sp.Party.Get(context.Background(), chatID)
	if err != nil {
		e.t.Fatal(err)
	}
	return p.Members[0].Name
}

func (e *renameEnv) rename(name string, tell bool) {
	e.t.Helper()
	ctx := context.Background()
	p, err := e.sp.Party.Get(ctx, e.chat)
	if err != nil {
		e.t.Fatal(err)
	}
	out, err := e.sp.Party.Rename(ctx, e.chat, "1", party.RenameInput{ExpectedRevision: p.Revision, Name: name, Tell: tell})
	if err != nil {
		e.t.Fatalf("rename to %s: %v", name, err)
	}
	if out.Members[0].Name != name || out.Revision <= p.Revision {
		e.t.Fatalf("renamed party = %+v", out)
	}
}

// story is the chat as "author: text", with the lines about new names.
func (e *renameEnv) story(chatID string) string {
	e.t.Helper()
	rows, err := e.sp.Chat.AllRows(context.Background(), chatID)
	if err != nil {
		e.t.Fatal(err)
	}
	var out []string
	for _, row := range rows {
		out = append(out, row.Author+": "+row.Text)
		for _, line := range row.Meta.Renames {
			out = append(out, line.Text())
		}
	}
	return strings.Join(out, " | ")
}

func (e *renameEnv) want(step, story, name string) {
	e.t.Helper()
	if got := e.story(e.chat); got != story {
		e.t.Fatalf("%s: story\n got %s\nwant %s", step, got, story)
	}
	if got := e.name(e.chat); got != name {
		e.t.Fatalf("%s: name = %q, want %q", step, got, name)
	}
}

func TestRenameWithALineKeepsTheEarlierReplies(t *testing.T) {
	e := newRenameEnv(t)
	ctx := context.Background()
	e.say("", "", "Who are you?")
	first := e.say("1", "Guard", "Nobody.")
	e.rename("Tomas", true)
	second := e.say("1", "Tomas", "Tomas, then.")
	const told = ": Who are you? | Guard: Nobody. | Guard is called Tomas from now on. | Tomas: Tomas, then."
	e.want("told", told, "Tomas")

	// A prompt names each reply as the chat does, and holds the line.
	snap, err := e.sp.PromptSource().Snapshot(ctx, e.chat)
	if err != nil {
		t.Fatal(err)
	}
	var sent []string
	for _, row := range snap.Rows {
		sent = append(sent, row.Role+"/"+row.Speaker+": "+row.Text)
	}
	if got := strings.Join(sent, " | "); got != "user/: Who are you? | assistant/Guard: Nobody. | system/: Guard is called Tomas from now on. | assistant/Tomas: Tomas, then." {
		t.Fatalf("prompt rows = %s", got)
	}

	e.rename("Tom", true)
	third := e.say("1", "Tom", "Tom is fine.")
	// Without the first line the second one starts from the first name.
	if _, err := e.sp.Chat.DeleteRename(ctx, e.chat, first.ID, "1"); err != nil {
		t.Fatal(err)
	}
	e.want("first line gone", ": Who are you? | Guard: Nobody. | Guard: Tomas, then. | Guard is called Tom from now on. | Tom: Tom is fine.", "Tom")
	if _, err := e.sp.Chat.DeleteRename(ctx, e.chat, second.ID, "1"); err != nil {
		t.Fatal(err)
	}
	e.want("no line", ": Who are you? | Guard: Nobody. | Guard: Tomas, then. | Guard: Tom is fine.", "Guard")
	if _, err := e.sp.Chat.DeleteRename(ctx, e.chat, third.ID, "1"); err == nil {
		t.Fatal("a line that is not there was deleted")
	}
}

func TestRenameWithoutALineCorrectsEveryMessage(t *testing.T) {
	e := newRenameEnv(t)
	e.say("1", "Gaurd", "Halt.")
	e.say("2", "Mira", "Hello.")
	e.say("1", "Guard", "Halt!")
	e.rename("Tomas", true)
	e.say("1", "Tomas", "Pass.")
	e.rename("Thomas", false)
	e.want("corrected", "Gaurd: Halt. | Mira: Hello. | Guard: Halt! | Guard is called Thomas from now on. | Thomas: Pass.", "Thomas")
	// The old name again takes the line away with it.
	e.rename("Guard", true)
	e.say("1", "Guard", "Back.")
	e.want("back", "Gaurd: Halt. | Mira: Hello. | Guard: Halt! | Guard is called Thomas from now on. | Thomas: Pass. | Thomas is called Guard from now on. | Guard: Back.", "Guard")
}

func TestRenameFollowsWhatHappensToTheMessages(t *testing.T) {
	ctx := context.Background()
	start := func(t *testing.T) (e *renameEnv, asked, told, after chat.Row) {
		e = newRenameEnv(t)
		e.say("", "", "Hello?")
		asked = e.say("1", "Guard", "Halt.")
		told = e.say("2", "Mira", "He is Tomas.")
		e.rename("Tomas", true)
		after = e.say("1", "Tomas", "Yes.")
		return
	}
	t.Run("one message deleted", func(t *testing.T) {
		e, _, told, _ := start(t)
		if err := e.sp.Chat.DeleteRow(ctx, e.chat, told.ID, told.Revision+1); err != nil {
			t.Fatal(err)
		}
		e.want("deleted", ": Hello? | Guard: Halt. | Guard is called Tomas from now on. | Tomas: Yes.", "Tomas")
	})
	t.Run("taken back to before", func(t *testing.T) {
		e, _, told, after := start(t)
		if err := e.sp.Chat.DeleteRange(ctx, e.chat, told.ID, after.ID); err != nil {
			t.Fatal(err)
		}
		e.want("taken back", ": Hello? | Guard: Halt.", "Guard")
	})
	t.Run("branch", func(t *testing.T) {
		e, asked, _, after := start(t)
		for _, tc := range []struct{ through, name string }{{asked.ID, "Guard"}, {after.ID, "Tomas"}} {
			branch, err := e.sp.Chat.Branch(ctx, e.chat, tc.through, "Copy "+tc.name)
			if err != nil {
				t.Fatal(err)
			}
			if got := e.name(branch.ID); got != tc.name {
				t.Fatalf("branch through %s: name = %q, want %q", tc.through, got, tc.name)
			}
		}
		e.want("the source", ": Hello? | Guard: Halt. | Mira: He is Tomas. | Guard is called Tomas from now on. | Tomas: Yes.", "Tomas")
	})
	t.Run("same message twice", func(t *testing.T) {
		e, _, _, _ := start(t)
		e.rename("Tom", true)
		e.rename("Tim", true)
		if got := e.story(e.chat); !strings.HasSuffix(got, "Tomas: Yes. | Tomas is called Tim from now on.") {
			t.Fatalf("story = %s", got)
		}
		e.rename("Tomas", true)
		if got := e.story(e.chat); !strings.HasSuffix(got, "Tomas: Yes.") {
			t.Fatalf("story = %s", got)
		}
	})
	t.Run("hidden message", func(t *testing.T) {
		e, _, told, _ := start(t)
		if _, err := e.sp.Chat.SetRowHidden(ctx, e.chat, told.ID, told.Revision+1, true); err != nil {
			t.Fatal(err)
		}
		snap, err := e.sp.PromptSource().Snapshot(ctx, e.chat)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.ContainsFunc(snap.Rows, func(r scroll.Row) bool { return r.Text == "Guard is called Tomas from now on." }) {
			t.Fatalf("the line went with the hidden message: %+v", snap.Rows)
		}
	})
}

// Nobody joins without a trigger, since a member without one never replies by
// itself: a cadence of 1, counted as the chat's type counts, and its own name.
func TestMembersOfANewChatReplyEveryTurn(t *testing.T) {
	ctx := context.Background()
	sp := newRenameEnv(t).sp
	ann, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Ann Lee"})
	if err != nil {
		t.Fatal(err)
	}
	for typ, cadence := range map[string]string{chat.TypeStory: "turn:universe:1", chat.TypeParty: "turn:any:1"} {
		created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: typ, Type: typ, PartyCharacterIDs: []string{ann.ID}})
		if err != nil {
			t.Fatal(err)
		}
		roster, err := sp.Party.Get(ctx, created.ID)
		if err != nil {
			t.Fatal(err)
		}
		if m := roster.Members[0]; !slices.Equal(m.Triggers, []string{cadence, "keyword:{{self}}"}) || m.WordOrder != "any_word" {
			t.Errorf("%s: member = %+v", typ, m)
		}
		sel, err := sp.Party.Select(ctx, created.ID, party.TriggerContext{Counts: party.TurnCounts{Universe: 1, Any: 1}})
		if err != nil || len(sel.Members) != 1 {
			t.Errorf("%s: selected %+v, %v", typ, sel.Members, err)
		}
	}
}
