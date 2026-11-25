package chat_test

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// fakeScroll records the three boundary calls.
type fakeScroll struct {
	opens     []int64
	notifies  []scroll.Change
	notifyAll []scroll.Change
	forgotten []int64
	payload   scroll.Payload
	openErr   error
	// responseIDs / partyResponseIDs record provider cache ids per connection
	// so tests can pin which cache entry a call wrote to.
	responseIDs      map[int64]string
	partyResponseIDs map[int64]string
}

func (f *fakeScroll) Open(chatID int64) error {
	f.opens = append(f.opens, chatID)
	return f.openErr
}
func (f *fakeScroll) ContextWindow(context.Context, int64) (scroll.Payload, error) {
	return f.payload, nil
}
func (f *fakeScroll) Notify(_ int64, change scroll.Change) { f.notifies = append(f.notifies, change) }
func (f *fakeScroll) NotifyAll(change scroll.Change)       { f.notifyAll = append(f.notifyAll, change) }
func (f *fakeScroll) Forget(chatID int64)                  { f.forgotten = append(f.forgotten, chatID) }

func (f *fakeScroll) SetResponseID(_ context.Context, _ int64, connID int64, id string) {
	if f.responseIDs == nil {
		f.responseIDs = map[int64]string{}
	}
	f.responseIDs[connID] = id
}

func (f *fakeScroll) SetPartyResponseID(_ context.Context, _ int64, connID int64, id string) {
	if f.partyResponseIDs == nil {
		f.partyResponseIDs = map[int64]string{}
	}
	f.partyResponseIDs[connID] = id
}

// newStack boots storage + a universe manager over fixture cards + a
// fake scroll, wired into a chat manager.
func newStack(t *testing.T) (*chat.Manager, *fakeScroll, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})

	seedUniverse(t, store, "CYOA", cardJSON)
	universes := universe.New(store, "")

	fs := &fakeScroll{}
	m := chat.New(store, universes, api.New(store), fs)
	m.SetDefaults(testUserDefaults(t))
	t.Cleanup(func() { m.Close(context.Background()) })
	return m, fs, store
}

// seedUniverse stores one fixture card directly (no identity stamping).
func seedUniverse(t *testing.T, store *storage.Manager, name, body string) {
	t.Helper()
	if _, err := store.SaveUniverse(context.Background(), storage.UniverseRecord{
		Name: name, Config: body,
	}); err != nil {
		t.Fatalf("seed universe %q: %v", name, err)
	}
}

const cardJSON = `{
  "name": "CYOA",
  "note": "meta",
  "created_by": "Knace",
  "version": "1.0.0",
  "tags": ["adventure"],
  "instructions": [
    {"name": "core_rules", "note": "base", "instructions": "Narrate vividly.", "default_toggle": true},
    {"name": "always_rules", "note": "required", "instructions": "Never break character.", "default_toggle": false, "required": true}
  ],
  "post_instructions": [
    {"name": "format_reminder", "note": "tail", "instructions": "Numbered options.", "default_toggle": true}
  ],
  "scenarios": [
    {"name": "pokemon", "note": "poke",
     "instruction": "Gyms and routes.",
     "post_instruction": "Stamp badges.",
     "image_style": "SCENARIO STYLE",
     "first_messages": ["greet one", "greet two", "greet three", "hello {{user}} from {{universe}}"]},
    {"name": "noir", "note": "rain",
     "instruction": "Rain and neon.",
     "post_instruction": "Cue the sax.",
     "first_messages": ["noir one", "noir two"]}
  ],
  "regex": {
    "from_provider": [
      {
        "id": "rx_preplan_summary",
        "name": "preplan_summary",
        "targets": ["to_user_response", "to_party_response", "to_party_generation"],
        "boundary_begin": "<preplan>",
        "boundary_end": "</preplan>",
        "find": "<preplan>([\\s\\S]*?)</preplan>",
        "replace": "",
        "command": "/lastreply field=summary text=$1",
        "capture_once": true,
        "enabled": true
      }
    ]
  }
}`

// TestCreateSession pins creation: universe stamp, scenario, greeting
// index, connection id, party row 0 (original user), and the scroll
// engine link (Open called once; no Notify on creation).
func TestCreateSession(t *testing.T) {
	t.Parallel()
	m, fs, store := newStack(t)
	ctx := context.Background()

	// A chat connection must exist before it can be stamped on the session.
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "test", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "gpt-4o-mini"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 1, ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	if info.ID != 1 || info.UniverseName != "CYOA" || info.ScenarioName != "pokemon" {
		t.Fatalf("info wrong: %+v", info)
	}
	if info.GreetingIndex == nil || *info.GreetingIndex != 1 {
		t.Fatalf("greeting index wrong: %+v", info.GreetingIndex)
	}
	if len(fs.opens) != 1 || fs.opens[0] != 1 {
		t.Fatalf("scroll Open calls = %v, want [1]", fs.opens)
	}
	if len(fs.notifies) != 0 {
		t.Fatalf("creation should not notify, got %v", fs.notifies)
	}

	party, err := store.ListPartyMembers(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListPartyMembers: %v", err)
	}
	if len(party) != 1 || party[0].ID != 0 {
		t.Fatalf("party wrong: %+v", party)
	}

	loaded, err := m.SessionInfo(ctx, info.ID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if loaded.UniverseName != "CYOA" || loaded.ScenarioName != "pokemon" || loaded.ConnectionID != conn.ID {
		t.Fatalf("loaded info wrong: %+v", loaded)
	}
	if loaded.GreetingIndex == nil || *loaded.GreetingIndex != 1 {
		t.Fatalf("loaded greeting wrong: %+v", loaded.GreetingIndex)
	}
}

// TestCreateSessionValidation pins the creation guards.
func TestCreateSessionValidation(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()

	if _, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "nope"}); err == nil {
		t.Error("unknown universe should fail")
	}
	if _, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", ScenarioName: "nope"}); err == nil {
		t.Error("unknown scenario should fail")
	}
	if _, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 4,
	}); err == nil {
		t.Error("out-of-range greeting index should fail")
	}
	if _, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", ConnectionID: 9999}); err == nil {
		t.Error("unknown connection should fail")
	}
	if _, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA", GreetingIndex: 2}); err != nil {
		t.Errorf("greeting without scenario should be ignored: %v", err)
	}
}

// TestGreetingAutofill pins SillyTavern semantics: empty log + selected
// greeting -> first append materializes the greeting as the opening
// assistant turn (member NULL, internal system); second append does not
// re-materialize; -1 stays empty.
func TestBlankGreetingWithoutScenario(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	groups, err := m.ListDraftGroups(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	var greeting *chat.DraftGroup
	for i := range groups {
		if groups[i].GroupID == "greeting" {
			greeting = &groups[i]
		}
	}
	if greeting == nil || len(greeting.Drafts) != 1 {
		t.Fatalf("blank greeting group missing: %+v", groups)
	}
	if len(greeting.Drafts[0].Variants) != 1 || greeting.Drafts[0].Variants[0] != "" {
		t.Fatalf("greeting should start blank: %+v", greeting.Drafts[0])
	}

	// Untouched: committing must not create an empty assistant turn.
	if err := m.CommitAllDraftGroups(ctx, info.ID); err != nil {
		t.Fatalf("CommitAllDraftGroups: %v", err)
	}
	turns, err := m.ListTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	if len(turns) != 0 {
		t.Fatalf("blank greeting committed %d turn(s): %+v", len(turns), turns)
	}

	// Edited: the same blank greeting becomes a normal opening turn.
	second, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession 2: %v", err)
	}
	if _, err := m.ListDraftGroups(ctx, second.ID); err != nil {
		t.Fatalf("ListDraftGroups 2: %v", err)
	}
	if _, err := m.UpdateDraftVariant(ctx, second.ID, "greeting", 0, "The room is quiet."); err != nil {
		t.Fatalf("UpdateDraftVariant: %v", err)
	}
	if err := m.CommitAllDraftGroups(ctx, second.ID); err != nil {
		t.Fatalf("CommitAllDraftGroups 2: %v", err)
	}
	turns, err = m.ListTurns(ctx, second.ID)
	if err != nil {
		t.Fatalf("ListTurns 2: %v", err)
	}
	if len(turns) != 1 || turns[0].Text != "The room is quiet." || turns[0].Origin != "greeting" {
		t.Fatalf("edited greeting = %+v", turns)
	}
}

func TestGreetingMacrosExpand(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 3,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	groups, err := m.ListDraftGroups(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	var greeting *chat.DraftGroup
	for i := range groups {
		if groups[i].GroupID == "greeting" {
			greeting = &groups[i]
		}
	}
	if greeting == nil || len(greeting.Drafts) != 1 {
		t.Fatalf("greeting group missing: %+v", groups)
	}
	draft := greeting.Drafts[0]
	if got := draft.Variants[draft.Index]; got != "hello User from CYOA" {
		t.Fatalf("greeting macros = %q", got)
	}
}

func TestGreetingAutofill(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 1,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	turns, err := m.ListTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	if len(turns) != 0 {
		t.Fatalf("fresh log should be empty, got %d", len(turns))
	}

	user := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "I choose Squirtle."); err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	turns, err = m.ListTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("after first prompt: want greeting+user = 2 turns, got %d", len(turns))
	}
	if turns[0].Role != "assistant" || turns[0].Text != "greet two" {
		t.Fatalf("greeting wrong: %+v", turns[0])
	}
	if turns[0].Member != nil {
		t.Fatalf("greeting member should be NULL (internal), got %v", turns[0].Member)
	}
	if turns[1].Role != "user" || turns[1].Text != "I choose Squirtle." || *turns[1].Member != 0 {
		t.Fatalf("user turn wrong: %+v", turns[1])
	}

	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "Go!"); err != nil {
		t.Fatalf("AppendTurn 2: %v", err)
	}
	turns, err = m.ListTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	if len(turns) != 3 {
		t.Fatalf("after second prompt: want 3 turns, got %d", len(turns))
	}

	info2, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: -1,
	})
	if err != nil {
		t.Fatalf("CreateSession 2: %v", err)
	}
	if _, err := m.AppendTurn(ctx, info2.ID, "user", &user, "hello"); err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	turns, err = m.ListTurns(ctx, info2.ID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	if len(turns) != 1 {
		t.Fatalf("no-greeting session: want 1 turn, got %d", len(turns))
	}
}

// TestMutationNotifications pins the boundary calls: every mutation
// notifies with the right kind + oldest-touched turn.
func TestMutationNotifications(t *testing.T) {
	t.Parallel()
	m, fs, _ := newStack(t)
	ctx := context.Background()

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	fs.notifies = nil

	user := int64(0)
	turn, err := m.AppendTurn(ctx, info.ID, "user", &user, "first")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	turn2, err := m.AppendTurn(ctx, info.ID, "user", &user, "second")
	if err != nil {
		t.Fatalf("AppendTurn 2: %v", err)
	}
	if len(fs.notifies) != 2 || fs.notifies[0].Kind != scroll.ChangeAppended || fs.notifies[0].OldestTouched != 0 {
		t.Fatalf("append notifications wrong: %+v", fs.notifies)
	}
	fs.notifies = nil

	if err := m.EditTurn(ctx, info.ID, turn2.ID, "second (edited)"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	if len(fs.notifies) != 1 || fs.notifies[0].Kind != scroll.ChangeEdited || fs.notifies[0].OldestTouched != turn2.ID {
		t.Fatalf("edit notification wrong: %+v", fs.notifies)
	}
	fs.notifies = nil

	// Move turn2 before turn1: oldest touched = min(turn2, turn1).
	if err := m.MoveTurn(ctx, info.ID, turn2.ID, turn.ID); err != nil {
		t.Fatalf("MoveTurn: %v", err)
	}
	wantOldest := turn.ID
	if turn2.ID < wantOldest {
		wantOldest = turn2.ID
	}
	if len(fs.notifies) != 1 || fs.notifies[0].Kind != scroll.ChangeReordered || fs.notifies[0].OldestTouched != wantOldest {
		t.Fatalf("reorder notification wrong: %+v", fs.notifies)
	}
	// Order actually changed: turn2 now precedes turn1.
	turns, err := m.ListTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	byID := map[int64]int{}
	for i, tr := range turns {
		byID[tr.ID] = i
	}
	if byID[turn2.ID] >= byID[turn.ID] {
		t.Fatalf("move did not reorder: turn2@%d turn1@%d", byID[turn2.ID], byID[turn.ID])
	}
	fs.notifies = nil

	if err := m.DeleteTurn(ctx, info.ID, turn2.ID); err != nil {
		t.Fatalf("DeleteTurn: %v", err)
	}
	if len(fs.notifies) != 1 || fs.notifies[0].Kind != scroll.ChangeDeleted || fs.notifies[0].OldestTouched != turn2.ID {
		t.Fatalf("delete notification wrong: %+v", fs.notifies)
	}
}

// TestContextWindowProxy pins that chat proxies the pull.
func TestContextWindowProxy(t *testing.T) {
	t.Parallel()
	m, fs, _ := newStack(t)
	fs.payload = scroll.Payload{
		Blocks:      []scroll.Block{{Section: scroll.SectionStatic, Text: "x", Tokens: 1}},
		TotalTokens: 1,
	}
	got, err := m.ContextWindow(context.Background(), 1)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if len(got.Blocks) != 1 || got.TotalTokens != 1 {
		t.Fatalf("proxy payload wrong: %+v", got)
	}
}

// TestActivityStamps pins that every mutation bumps last_activity.
func TestActivityStamps(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	before, err := store.LastActivity(ctx, info.ID)
	if err != nil {
		t.Fatalf("LastActivity: %v", err)
	}
	time.Sleep(1100 * time.Millisecond) // cross a unix-second boundary
	user := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "x"); err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	after, err := store.LastActivity(ctx, info.ID)
	if err != nil {
		t.Fatalf("LastActivity: %v", err)
	}
	if after <= before {
		t.Fatalf("last_activity not bumped: before=%d after=%d", before, after)
	}
}

// testUserDefaults is the compact prompt fixture these unit tests were written
// against: the composition tests assert structure (order, roles, wrappers), not
// the shipped wording. The shipped text is covered by the defaults tests, and
// production supplies it through the seeded profile.
func testUserDefaults(t *testing.T) defaults.User {
	t.Helper()
	return defaults.User{
		PartyGeneration: defaults.PartyGeneration{
			Single:                `You are {{party}}. Respond in character to the current scene inside a <turn character="{{party}}">...</turn> block; an empty block means silent or offstage.`,
			SingleSticky:          `You are {{party}}. Respond in character inside a <turn character="{{party}}">...</turn> block; use an empty block when onstage and silent, or OFFSTAGE inside the block when offstage.`,
			Group:                 `You portray {{party}}. Wrap each character's reaction in its own <turn character="Name">...</turn> block; an empty block means silent or offstage.`,
			GroupSticky:           `You portray {{party}}. Wrap each reaction in a <turn character="Name">...</turn> block; use an empty block when onstage and silent, or OFFSTAGE inside the block when offstage.`,
			PostInstruct:          `Generate a reply for {{user}} without blurring characters into one voice.`,
			PostInstructPiggyback: `Generate a turn for {{party}} without blurring characters into one voice. Wrap each character's response in a <turn character="Name">...</turn> block.`,
		},
		UniverseGeneration: defaults.UniverseGeneration{
			Party: defaults.UniversePartyGeneration{
				Pacing: defaults.Pacing{Select: []string{
					"Never advance the scene while responding.",
					"Allowed to advance the scene in a microbeat.",
					"Allowed to advance the scene in a beat.",
					"Allowed to advance the scene as a full turn.",
				}},
				PostInstruct:  `Respond to the actions/dialog of {{party}}.`,
				FinalInstruct: `Before the response, emit a <preplan> block summarizing {{party}}'s present-tense actions and dialogue as ACTORS / ACTION / DIALOGUE / CHANGES, or NO CHANGE, under 30 words, then the reply.`,
			},
		},
		Image: defaults.ImageDefaults{
			TextgenPre:  `Reply with a description for image generation.`,
			TextgenPost: `Return only the comma-separated description.`,
			FocusInstructions: map[string]string{
				"free":   "the most visually compelling subject in the current scene or the request",
				"blank":  "",
				"env":    "the location and atmosphere, as an establishing shot; keep people small or secondary",
				"user":   "{{user}}, showing appearance, pose, and expression in the current scene",
				"npc":    "the active NPC or party member, showing appearance, pose, and expression",
				"active": "the most recent person or object interacting with {{user}}",
			},
			Prompt: `{{prompt}}`,
		},
		DB: `You may update stored reply metadata with a <db> command block.`,
	}
}
