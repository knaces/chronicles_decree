package images

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/scroll"
)

// looksSnapshot is a chat of Hero with Ada and Tom in the party and Mira in
// the universe's cast.
func looksSnapshot(text string) scroll.Snapshot {
	return scroll.Snapshot{
		Rows:     []scroll.Row{{ID: "r1", Position: 1000, Role: "user", Text: text}},
		Settings: scroll.ChatSettings{UserDisplayName: "Hero"},
		Party: scroll.PartyRoster{Members: []scroll.PartyMember{
			{ID: "0", Name: "Hero", CharacterID: "hero", IsUser: true, Present: true},
			{ID: "1", Name: "Ada Lovelace", CharacterID: "ada"},
			{ID: "2", Name: "Tom", CharacterID: "tom", Present: true},
		}},
		Characters: map[string]scroll.CharacterSheet{
			"hero": {Name: "Hero", Appearance: "HERO LOOK"},
			"ada":  {Name: "Ada Lovelace", Appearance: "{{self}}'s coat,\nmade for {{user}}", Personality: "ADA MIND"},
			"tom":  {Name: "Tom", Appearance: "TOM LOOK"},
		},
		Card: &scroll.Card{Name: "Harbor", Cast: []scroll.CharacterSheet{
			{Name: "Mira", Appearance: "MIRA LOOK"}, {Name: "Tom", Appearance: "CAST TOM LOOK"},
		}},
		ImagePrompts: scroll.ImagePrompts{Pre: "IMG PRE"},
	}
}

func TestWrittenPicturePromptsGetTheLooksTheyName(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("looks")
	env.mu.Lock()
	env.promptSnap = looksSnapshot("")
	env.mu.Unlock()
	env.releaseProvider()

	send := func(action string, payload map[string]any, key string) string {
		t.Helper()
		res := env.mustSubmit(chatOwner(ch.ID), action, payload, key)
		if act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID); act.State != "done" {
			t.Fatalf("%s = %+v", key, act)
		} else {
			id, _ := act.Outcome["image_id"].(string)
			return id
		}
		return ""
	}
	last := func() string { reqs := env.requests(); return reqs[len(reqs)-1].Prompt }

	const full = "Ada and Mira on a pier\nAda Lovelace: Ada Lovelace's coat, made for Hero\nMira: MIRA LOOK"
	id := send("image", map[string]any{"prompt": "Ada and Mira on a pier"}, "named")
	if last() != full {
		t.Fatalf("prompt = %q, want %q", last(), full)
	}
	// Sent again, the prompt is what the user saw: nothing is added.
	send("image.regenerate", map[string]any{"image_id": id}, "again")
	if last() != full {
		t.Fatalf("regenerated prompt = %q", last())
	}
	send("image.regenerate", map[string]any{"image_id": id, "overrides": map[string]any{"prompt": "Ada alone"}}, "edited")
	if last() != "Ada alone" {
		t.Fatalf("edited prompt = %q", last())
	}
	send("image", map[string]any{"prompt": "Tom waves"}, "party wins")
	if last() != "Tom waves\nTom: TOM LOOK" {
		t.Fatalf("party and cast of one name = %q", last())
	}
	send("image", map[string]any{"prompt": "an empty pier"}, "nobody")
	if last() != "an empty pier" {
		t.Fatalf("unnamed prompt = %q", last())
	}
	send("image", map[string]any{"mode": "raw", "prompt": "Ada"}, "raw")
	if last() != "Ada" {
		t.Fatalf("raw prompt = %q", last())
	}
}

func TestPromptWriterGetsTheLooksOfTheScene(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("writer")
	env.settings.mu.Lock()
	env.settings.chatConn[ch.ID] = "conn-chat"
	env.settings.mu.Unlock()
	env.mu.Lock()
	env.promptSnap = looksSnapshot("Mira opens the door.")
	env.generateTextFn = func(context.Context, string, []api.Message) (string, string, error) {
		return "Mira at a door", "", nil
	}
	env.mu.Unlock()
	env.releaseProvider()
	res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{}, "writer")
	if act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID); act.State != "done" {
		t.Fatalf("action = %+v", act)
	}
	var sent strings.Builder
	for _, msg := range env.texts()[0].Messages {
		sent.WriteString(msg.Content + "\n")
	}
	// The user and present members are there without a name; Ada is not.
	if want := writerLooksIntro + "\nHero: HERO LOOK\nTom: TOM LOOK\nMira: MIRA LOOK"; !strings.Contains(sent.String(), want) {
		t.Fatalf("writer prompt lacks %q:\n%s", want, sent.String())
	}
	if strings.Contains(sent.String(), "coat") || strings.Contains(sent.String(), "ADA MIND") {
		t.Fatalf("writer prompt has a character who is not in the scene:\n%s", sent.String())
	}
	if got := env.requests()[0].Prompt; got != "Mira at a door" {
		t.Fatalf("looks were added to a prompt that has them: %q", got)
	}
}

func TestOwnPicturesOfACharacterUseTheAppearance(t *testing.T) {
	env := newTestEnv(t)
	env.mu.Lock()
	env.entities["char1"] = EntityDetails{Name: "Mira", Description: "LIFE STORY", Note: "HABITS", Appearance: "MIRA LOOK"}
	env.mu.Unlock()
	env.releaseProvider()
	for _, tc := range []struct {
		payload map[string]any
		want    string
	}{
		{map[string]any{}, "Portrait of Mira\nMIRA LOOK\nwatercolor"},
		{map[string]any{"prompt": "reading a map"}, "reading a map\nMira: MIRA LOOK"},
		{map[string]any{"prompt": "a map", "mode": "raw"}, "a map"},
	} {
		res := env.mustSubmit(entityOwner("char1"), "image.generate", tc.payload, "own-"+tc.want)
		env.waitActionTerminal(entityOwner("char1"), res.Action.ID)
		reqs := env.requests()
		if got := reqs[len(reqs)-1].Prompt; got != tc.want {
			t.Fatalf("prompt = %q, want %q", got, tc.want)
		}
	}
}

// The model that writes the prompt has to name the characters, or no avatar
// would go along with a picture nobody wrote a prompt for.
func TestPromptWriterNamesCharactersWithAvatars(t *testing.T) {
	for limit, want := range map[int]bool{0: false, 1: true} {
		env := newTestEnv(t)
		env.mgr.deps.ReferenceLimit = func(context.Context, string) (int, error) { return limit, nil }
		env.entities["char1"] = EntityDetails{Name: "Tom"}
		if _, err := env.mediaMgr.Add(env.ctx, "character", "char1", testPNG, nil, ""); err != nil {
			t.Fatal(err)
		}
		snap := looksSnapshot("Mira opens the door.")
		snap.Party.Members[2].CharacterID = "char1"
		snap.Characters["char1"] = snap.Characters["tom"]
		got, err := env.mgr.writerCharacters(env.ctx, snap, "conn-img", nil)
		if err != nil || !strings.HasPrefix(got, writerLooksIntro) || strings.HasSuffix(got, "\n"+writerNames+"Hero, Tom, Mira.") != want {
			t.Errorf("limit %d: %q, %v", limit, got, err)
		}
		if got, _ := env.mgr.writerCharacters(env.ctx, snap, "conn-img", []string{"character:char1"}); strings.Contains(got, writerNames) {
			t.Errorf("asks for names although no avatar goes along: %q", got)
		}
	}
}
