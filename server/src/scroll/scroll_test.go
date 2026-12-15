package scroll_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

const cardJSON = `{
  "name": "CYOA",
  "note": "meta",
  "created_by": "Knace",
  "version": "1.0.0",
  "tags": ["adventure"],
  "promptbook": ["style_guide"],
  "instructions": [
    {"name": "core_rules", "note": "base", "instructions": "Narrate vividly.", "default_toggle": true},
    {"name": "voice", "note": "off", "instructions": "Second person.", "default_toggle": false}
  ],
  "post_instructions": [
    {"name": "format_reminder", "note": "tail", "instructions": "Numbered options.", "default_toggle": true}
  ],
  "scenarios": [
    {"name": "pokemon", "note": "poke",
     "instruction": "Gyms and routes.",
     "post_instruction": "Stamp badges.",
     "first_messages": ["greet one", "greet two"]}
  ]
}`

// newStack builds a scroll manager over a fixture universe and a chat
// session with settings stamped (universe + scenario).
func newStack(t *testing.T) (*scroll.Manager, *storage.Manager, int64) {
	t.Helper()
	return newStackCard(t, cardJSON)
}

// newStackCard is newStack with an explicit universe.json body.
func newStackCard(t *testing.T, cardBody string) (*scroll.Manager, *storage.Manager, int64) {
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

	if _, err := store.SaveUniverse(context.Background(), storage.UniverseRecord{
		Name: "CYOA", Config: cardBody,
	}); err != nil {
		t.Fatalf("seed universe: %v", err)
	}
	universes := universe.New(store, "")

	defaultsUser := testUserDefaults(t)
	users := user.New(store)
	// Seed only the Scroll config, with no profile name: the fixture keeps the
	// chat-define block absent (TestNoUserChatDefineBlock) while a later partial
	// scroll patch still deep-merges into this object.
	rawConfig, err := json.Marshal(map[string]any{"scroll": scrollConfigMap(t, defaultsUser)})
	if err != nil {
		t.Fatalf("encode profile config: %v", err)
	}
	if err := store.UpdateUser(context.Background(), storage.UserRecord{
		ID: 1, Config: string(rawConfig),
	}, ""); err != nil {
		t.Fatalf("seed profile scroll: %v", err)
	}
	m := scroll.New(store, universes, api.New(store), users, promptbook.New(store), character.New(store))
	m.SetLorebooks(lorebookmgr.New(store, universes))
	m.SetDefaults(defaultsUser)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "universe.name", "CYOA"); err != nil {
		t.Fatalf("stamp universe: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "scenario.name", "pokemon"); err != nil {
		t.Fatalf("stamp scenario: %v", err)
	}
	return m, store, chatID
}

func addTurns(t *testing.T, store *storage.Manager, chatID int64, n int) []storage.ChatTurn {
	t.Helper()
	member := int64(0)
	turns := make([]storage.ChatTurn, n)
	for i := range turns {
		turn, err := store.AppendChatTurn(context.Background(), chatID, "user", &member,
			"message number "+strings.Repeat("x", i+1), "")
		if err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
		turns[i] = turn
	}
	return turns
}

// TestContextWindowLayout pins the three-block payload: static
// (enabled instructions only + scenario), scroll (all but last 4),
// volatile (last 4 + post instructions), with metadata on turn blocks.
func TestContextWindowLayout(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	addTurns(t, store, chatID, 6)

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}

	// Sections come in prompt order: static → scroll → transient → volatile.
	prev := ""
	for _, b := range payload.Blocks {
		if prev != "" {
			order := map[scroll.Section]int{
				scroll.SectionStatic: 0, scroll.SectionScroll: 1,
				scroll.SectionTransient: 2, scroll.SectionVolatile: 3,
			}
			if order[b.Section] < order[scroll.Section(prev)] {
				t.Fatalf("section order broken: %s after %s", b.Section, prev)
			}
		}
		prev = string(b.Section)
	}

	// Static: core_rules (on) + scenario instruction; "voice" is off.
	// Scroll: 1 turn. Volatile: the current turn + 4 recent rounds.
	var static, scrollTurns, volatileTurns, post int
	for _, b := range payload.Blocks {
		switch {
		case b.Section == scroll.SectionStatic:
			static++
		case b.Section == scroll.SectionScroll && b.Source == scroll.SourceChatTurn:
			scrollTurns++
		case b.Section == scroll.SectionVolatile && b.Source == scroll.SourceChatTurn:
			volatileTurns++
		case b.Section == scroll.SectionVolatile:
			post++
		}
	}
	if static != 2 || scrollTurns != 1 || volatileTurns != 5 || post != 2 {
		t.Fatalf("block counts static=%d scrollTurns=%d volatileTurns=%d post=%d, want 2/1/5/2",
			static, scrollTurns, volatileTurns, post)
	}

	// Turn blocks carry turn id + role + member metadata.
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceChatTurn {
			if b.TurnID == 0 || b.Role != "user" || b.Member == nil || *b.Member != 0 {
				t.Fatalf("turn block metadata wrong: %+v", b)
			}
			if b.Tokens <= 0 {
				t.Fatalf("turn block tokens missing: %+v", b)
			}
		}
	}
	if payload.TotalTokens <= 0 {
		t.Fatalf("total tokens = %d", payload.TotalTokens)
	}
	if !strings.Contains(payload.Flatten(), "Narrate vividly.") {
		t.Fatalf("flatten missing static instruction: %q", payload.Flatten())
	}
}

// TestRollingAppend pins the per-turn rolling update: a new row after
// a pull appears without a rebuild (static block count unchanged).
func TestRollingAppend(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	addTurns(t, store, chatID, 6)

	first, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	firstStatic := countSection(first, scroll.SectionStatic)

	addTurns(t, store, chatID, 1)
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeAppended})

	second, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow 2: %v", err)
	}
	if len(second.Blocks) != len(first.Blocks)+1 {
		t.Fatalf("rolling append: blocks %d -> %d, want +1", len(first.Blocks), len(second.Blocks))
	}
	if countSection(second, scroll.SectionStatic) != firstStatic {
		t.Fatalf("rolling append rebuilt static blocks")
	}
	if second.TotalTokens <= first.TotalTokens {
		t.Fatalf("total tokens should grow: %d -> %d", first.TotalTokens, second.TotalTokens)
	}
}

// TestDirtyEditRebuild pins that an edit notification re-derives the
// affected blocks on the next pull.
func TestDirtyEditRebuild(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	turns := addTurns(t, store, chatID, 6)

	if _, err := m.ContextWindow(context.Background(), chatID); err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}

	edited := turns[0]
	if err := store.EditChatTurnText(context.Background(), chatID, edited.ID, "EDITED TEXT"); err != nil {
		t.Fatalf("EditChatTurnText: %v", err)
	}
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeEdited, OldestTouched: edited.ID})

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow 2: %v", err)
	}
	found := false
	for _, b := range payload.Blocks {
		if b.TurnID == edited.ID {
			found = true
			if b.Text != "EDITED TEXT" {
				t.Fatalf("edit not reflected: %q", b.Text)
			}
		}
	}
	if !found {
		t.Fatalf("edited turn block missing")
	}
}

// TestWindowCutoff pins the overflow checkpoint: with a tiny window,
// scroll-section turns are cut until the payload fits (volatile tail
// and static blocks stay).
func TestWindowCutoff(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	m.MaxWindow = 200 // tiny: forces cutting nearly everything
	addTurns(t, store, chatID, 6)

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	scrollTurns := 0
	volatileTurns := 0
	for _, b := range payload.Blocks {
		if b.Source != scroll.SourceChatTurn {
			continue
		}
		if b.Section == scroll.SectionScroll {
			scrollTurns++
		}
		if b.Section == scroll.SectionVolatile {
			volatileTurns++
		}
	}
	if volatileTurns != 5 {
		t.Fatalf("volatile turns = %d, want 5 (tail never cut)", volatileTurns)
	}
	if scrollTurns >= 2 {
		t.Fatalf("cutoff failed: scroll turns = %d", scrollTurns)
	}
}

// TestOpenRegisters pins that Open creates an engine slot without a
// pull (chat calls it on session creation).
func TestOpenRegisters(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	if err := m.Open(chatID); err != nil {
		t.Fatalf("Open: %v", err)
	}
}

// TestCompressedTextInPayload pins scroll integration: a compressed
// row's text lands in the middle buffer instead of the raw text.
func TestCompressedTextInPayload(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	// Long turns (1000 runes) so the verbatim bucket fills and a
	// compression bucket exists with 30 turns.
	member := int64(0)
	var turns []storage.ChatTurn
	for i := 0; i < 30; i++ {
		turn, err := store.AppendChatTurn(ctx, chatID, "user", &member,
			strings.Repeat("x", 1000), "")
		if err != nil {
			t.Fatalf("AppendChatTurn: %v", err)
		}
		turns = append(turns, turn)
	}

	// Compress an old turn that lands in the compression bucket (the
	// verbatim bucket is the newest slice of older history).
	target := turns[2]
	if err := store.SetCompressedText(ctx, chatID, target.ID, "COMPRESSED-2"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	found := false
	for _, b := range payload.Blocks {
		if b.TurnID == target.ID {
			found = true
			if b.Text != "COMPRESSED-2" {
				t.Fatalf("middle text = %q, want compressed", b.Text)
			}
			if b.Tokens != len([]rune("COMPRESSED-2")) {
				t.Fatalf("tokens = %d, want rune count of compressed text", b.Tokens)
			}
		}
	}
	if !found {
		t.Fatal("compressed turn missing from payload")
	}
}

// TestPromptbookStaticOrder pins the static block order with
// promptbook supplements: card instructions → universe refs → user refs
// → scenario instruction → chat defines, deduped across sources.
func TestPromptbookStaticOrder(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	pb := promptbook.New(store)
	savedNames := map[string]string{}
	for _, e := range []promptbook.Entry{
		{Name: "style_guide", Text: "Write in terse prose."},
		{Name: "user_note", Text: "I prefer noir tone."},
	} {
		saved, err := pb.Upsert(ctx, e)
		if err != nil {
			t.Fatalf("Upsert %s: %v", e.Name, err)
		}
		savedNames[e.Name] = saved.Name
	}
	// user_note is a user ref; style_guide is ALSO referenced by the
	// card (cardJSON) and repeated here to pin dedupe.
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Knace",
		Config: map[string]any{
			"promptbook": []any{"style_guide", "user_note"},
		},
	}); err != nil {
		t.Fatalf("Update profile: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	index := map[string]int{}
	count := map[string]int{}
	for i, b := range payload.Blocks {
		if b.Section != scroll.SectionStatic {
			continue
		}
		index[b.Name] = i
		count[b.Name]++
	}
	order := []string{"core_rules", savedNames["style_guide"], savedNames["user_note"], "pokemon", "user"}
	for i := 1; i < len(order); i++ {
		prev, ok := index[order[i-1]]
		if !ok {
			t.Fatalf("%q missing from static blocks", order[i-1])
		}
		cur, ok := index[order[i]]
		if !ok {
			t.Fatalf("%q missing from static blocks", order[i])
		}
		if prev >= cur {
			t.Fatalf("static order broken: %q (%d) before %q (%d)", order[i-1], prev, order[i], cur)
		}
	}
	if count[savedNames["style_guide"]] != 1 {
		t.Fatalf("style_guide appears %d times, want 1 (dedupe)", count[savedNames["style_guide"]])
	}
}

// TestPromptbookPostPlacement pins the post placement: a post entry is a
// volatile tail block after the card/scenario post instructions, carries its
// scope, and never appears in the static prefix.
func TestPromptbookPostPlacement(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	pb := promptbook.New(store)
	static, err := pb.Upsert(ctx, promptbook.Entry{Name: "static_note", Text: "Static note."})
	if err != nil {
		t.Fatalf("static Upsert: %v", err)
	}
	post, err := pb.Upsert(ctx, promptbook.Entry{
		Name: "post_note", Text: "Post note.", Placement: promptbook.PlacementPost,
		Scope: promptscope.Set{promptscope.User},
	})
	if err != nil {
		t.Fatalf("post Upsert: %v", err)
	}
	if _, err := user.New(store).Update(ctx, user.Profile{
		Name: "Knace",
		Config: map[string]any{
			"promptbook": []any{static.Name, post.Name},
		},
	}); err != nil {
		t.Fatalf("Update profile: %v", err)
	}
	addTurns(t, store, chatID, 1)

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	staticAt, postAt, cardPostAt := -1, -1, -1
	for i, b := range payload.Blocks {
		switch b.Source {
		case scroll.SourceUserSupplement:
			if b.Name == static.Name {
				staticAt = i
			}
		case scroll.SourceUserPostSupplement:
			postAt = i
			if b.Name != post.Name || b.Section != scroll.SectionVolatile {
				t.Fatalf("post block = %+v", b)
			}
			if len(b.Scope) != 1 || b.Scope[0] != promptscope.User {
				t.Fatalf("post scope = %+v", b.Scope)
			}
		case scroll.SourceCardPostInstruction:
			cardPostAt = i
		}
	}
	if staticAt < 0 {
		t.Fatal("static promptbook block missing")
	}
	if postAt < 0 {
		t.Fatal("post promptbook block missing")
	}
	if cardPostAt < 0 || postAt <= cardPostAt {
		t.Fatalf("post order: card post=%d post=%d", cardPostAt, postAt)
	}
}

// TestPromptbookToggleAndDangling pins per-chat off overrides and tolerance of
// references the library does not have.
func TestPromptbookToggleAndDangling(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	pb := promptbook.New(store)
	if _, err := pb.Upsert(ctx, promptbook.Entry{Name: "style_guide", Text: "Write in terse prose."}); err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if _, err := user.New(store).Update(ctx, user.Profile{
		Name:   "Knace",
		Config: map[string]any{"promptbook": []any{"ghost_entry"}},
	}); err != nil {
		t.Fatalf("Update profile: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "toggles.promptbook", `{"style_guide": false}`); err != nil {
		t.Fatalf("set toggles: %v", err)
	}
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceUserSupplement {
			t.Fatalf("supplement %q included despite toggle/dangling", b.Name)
		}
	}
}

// TestChatScopedPromptbookRefs pins chat-level promptbook refs being
// merged after universe/profile refs and deduped.
func TestChatScopedPromptbookRefs(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	pb := promptbook.New(store)
	savedNames := map[string]string{}
	for _, entry := range []promptbook.Entry{
		{Name: "profile_ref", Text: "Profile supplement."},
		{Name: "chat_extra", Text: "Chat-scoped supplement."},
	} {
		saved, err := pb.Upsert(ctx, entry)
		if err != nil {
			t.Fatalf("Upsert %s: %v", entry.Name, err)
		}
		savedNames[entry.Name] = saved.Name
	}
	if _, err := user.New(store).Update(ctx, user.Profile{
		Name:   "Knace",
		Config: map[string]any{"promptbook": []any{"profile_ref"}},
	}); err != nil {
		t.Fatalf("Update profile: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "promptbook.refs",
		`["chat_extra","profile_ref","chat_extra"]`); err != nil {
		t.Fatalf("set chat refs: %v", err)
	}

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	var names []string
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceUserSupplement {
			names = append(names, b.Name)
		}
	}
	if len(names) != 2 || names[0] != savedNames["profile_ref"] || names[1] != savedNames["chat_extra"] {
		t.Fatalf("supplements = %v, want [%s %s]", names, savedNames["profile_ref"], savedNames["chat_extra"])
	}
}

// TestNotifyAllRebuilds pins the cross-chat invalidation hook.
func TestNotifyAllRebuilds(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	if _, err := m.ContextWindow(ctx, chatID); err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	pb := promptbook.New(store)
	late, err := pb.Upsert(ctx, promptbook.Entry{Name: "late", Text: "Late supplement."})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if _, err := user.New(store).Update(ctx, user.Profile{
		Name:   "Knace",
		Config: map[string]any{"promptbook": []any{"late"}},
	}); err != nil {
		t.Fatalf("Update profile: %v", err)
	}
	// Without invalidation the cached static block would miss it.
	m.NotifyAll(scroll.Change{Kind: scroll.ChangeSettings})

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	found := false
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceUserSupplement && b.Name == late.Name {
			found = true
		}
	}
	if !found {
		t.Fatal("supplement missing after NotifyAll")
	}
}

// TestUserChatDefineBlock pins the "chat defines" static block: it
// appears only when a name is set, and sits after the scenario
// instruction (static order: card → scenario → chat defines).
func TestUserChatDefineBlock(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	if _, err := user.New(store).Update(context.Background(), user.Profile{Name: "Knace"}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	addTurns(t, store, chatID, 1)

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	idxCard, idxScenario, idxDefine := -1, -1, -1
	for i, b := range payload.Blocks {
		switch b.Source {
		case scroll.SourceCardInstruction:
			idxCard = i
		case scroll.SourceScenarioInstruction:
			idxScenario = i
		case scroll.SourceChatDefine:
			idxDefine = i
			if b.Text != "The user is Knace." {
				t.Fatalf("chat define text = %q", b.Text)
			}
		}
	}
	if idxDefine < 0 {
		t.Fatalf("chat define block missing: %+v", payload.Blocks)
	}
	if idxCard >= idxScenario || idxScenario >= idxDefine {
		t.Fatalf("static order wrong: card=%d scenario=%d define=%d", idxCard, idxScenario, idxDefine)
	}
}

// TestChatDefineUsesUserPersona pins that the chat define names the user-row
// persona when one is selected, matching {{user}}, instead of the profile name.
func TestChatDefineUsesUserPersona(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	if _, err := user.New(store).Update(ctx, user.Profile{Name: "Knace"}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	chars := character.New(store)
	persona, err := chars.Create(ctx, character.Character{Name: "Mira", Persona: true})
	if err != nil {
		t.Fatalf("create persona: %v", err)
	}
	if err := store.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 0, Persona: persona.ID}); err != nil {
		t.Fatalf("put user row: %v", err)
	}
	addTurns(t, store, chatID, 1)

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceChatDefine {
			if b.Text != "The user is Mira." {
				t.Fatalf("chat define text = %q", b.Text)
			}
			return
		}
	}
	t.Fatalf("chat define block missing: %+v", payload.Blocks)
}

// TestNoUserChatDefineBlock pins that an empty profile adds no block.
func TestNoUserChatDefineBlock(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	addTurns(t, store, chatID, 1)

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceChatDefine {
			t.Fatalf("chat define block should be absent: %+v", b)
		}
	}
}

func countSection(p scroll.Payload, s scroll.Section) int {
	n := 0
	for _, b := range p.Blocks {
		if b.Section == s {
			n++
		}
	}
	return n
}

// --- Lorebook engine integration ---

func f64(v float64) *float64 { return &v }
func intPtr(v int) *int      { return &v }

func addLore(t *testing.T, store *storage.Manager, chatID int64, name string, spec lorebooks.Spec) storage.ChatLorebook {
	t.Helper()
	if spec.Match == nil {
		spec.Match = &lorebooks.MatchSpec{}
	}
	if spec.Match.Keyword == nil {
		spec.Match.Keyword = &lorebooks.Keyword{List: []string{}}
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatalf("marshal spec: %v", err)
	}
	entry, err := store.AddChatLorebook(context.Background(), chatID, storage.ChatLorebook{
		Name: name, Config: string(raw), Enabled: true,
	})
	if err != nil {
		t.Fatalf("AddChatLorebook: %v", err)
	}
	return entry
}

func updateLore(t *testing.T, store *storage.Manager, chatID, id int64, name string, spec lorebooks.Spec) {
	t.Helper()
	if spec.Match == nil {
		spec.Match = &lorebooks.MatchSpec{}
	}
	if spec.Match.Keyword == nil {
		spec.Match.Keyword = &lorebooks.Keyword{List: []string{}}
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatalf("marshal spec: %v", err)
	}
	if _, err := store.UpdateChatLorebook(context.Background(), chatID, id, storage.ChatLorebook{
		Name: name, Config: string(raw), Enabled: true,
	}); err != nil {
		t.Fatalf("UpdateChatLorebook: %v", err)
	}
}

func blocksBySource(p scroll.Payload, source scroll.Source) []scroll.Block {
	var out []scroll.Block
	for _, b := range p.Blocks {
		if b.Source == source {
			out = append(out, b)
		}
	}
	return out
}

// TestLorebookBakedOnRebuild pins the consolidated static block: always
// + keyword matches render once, after chat defines, with G/R anchors.
func TestLorebookBakedOnRebuild(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	addTurns(t, store, chatID, 2)
	addLore(t, store, chatID, "Gate", lorebooks.Spec{
		Description: "The gate is sealed at dusk.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	addLore(t, store, chatID, "World", lorebooks.Spec{Description: "Magic is rare.", OnTurnCount: intPtr(1)})
	addLore(t, store, chatID, "Off", lorebooks.Spec{
		Enabled: boolPtr(false), Description: "Never shown.",
	})
	// Make the keyword match history so it bakes.
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "we reach the gate", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	store.SetUniverseSetting(ctx, chatID, "scenario.name", "pokemon") // ensure static order context
	if _, err := user.New(store).Update(ctx, user.Profile{Name: "Knace"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})

	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked blocks = %d, want 1", len(baked))
	}
	block := baked[0]
	if block.Name != "references" || block.Section != scroll.SectionStatic {
		t.Fatalf("baked block = %+v", block)
	}
	for _, want := range []string{"# References", "## G1", "The gate is sealed at dusk.", "Magic is rare."} {
		if !strings.Contains(block.Text, want) {
			t.Fatalf("baked text missing %q:\n%s", want, block.Text)
		}
	}
	if strings.Contains(block.Text, "Never shown") {
		t.Fatalf("disabled entry leaked:\n%s", block.Text)
	}
	// Last static block is the consolidated references (after chat defines).
	if got := blocksBySource(payload, scroll.SourceChatDefine); len(got) != 1 {
		t.Fatalf("chat define blocks = %d", len(got))
	}
	lastStatic := -1
	for i, b := range payload.Blocks {
		if b.Section == scroll.SectionStatic {
			lastStatic = i
		}
	}
	if lastStatic < 0 || payload.Blocks[lastStatic].Source != scroll.SourceLorebookBaked {
		t.Fatalf("lorebook not last in static: %+v", payload.Blocks)
	}
	if got := blocksBySource(payload, scroll.SourceLorebookAppend); len(got) != 0 {
		t.Fatalf("unexpected appends on rebuild: %+v", got)
	}
}

// TestLorebookAppendLifecycle pins: a trigger arriving between rebuilds
// appends once, an edit appends an (Updated) directive without
// rebuilding, and deleting an append-only reference drops it.
func TestLorebookAppendLifecycle(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	// Initial rebuild with no lorebook entries.
	addTurns(t, store, chatID, 2)
	if _, err := m.ContextWindow(ctx, chatID); err != nil {
		t.Fatalf("first ContextWindow: %v", err)
	}

	entry := addLore(t, store, chatID, "Gate", lorebooks.Spec{
		Description: "The gate is sealed.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	sync := func() scroll.Payload {
		t.Helper()
		p, err := m.ContextWindow(ctx, chatID)
		if err != nil {
			t.Fatalf("ContextWindow: %v", err)
		}
		return p
	}

	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	p := sync()
	appends := blocksBySource(p, scroll.SourceLorebookAppend)
	if len(appends) != 1 {
		t.Fatalf("appends = %d, want 1", len(appends))
	}
	tag := "[G1,R" + strconv.FormatInt(entry.ID, 10) + "]"
	if appends[0].Name != tag || appends[0].Section != scroll.SectionScroll {
		t.Fatalf("append block = %+v", appends[0])
	}
	if !strings.Contains(appends[0].Text, tag) || !strings.Contains(appends[0].Text, "sealed") {
		t.Fatalf("append text = %q", appends[0].Text)
	}

	// Same pull again (no new rows): no duplicate append.
	if got := blocksBySource(sync(), scroll.SourceLorebookAppend); len(got) != 1 {
		t.Fatalf("duplicate append: %d", len(got))
	}

	// Edit the active reference: an (Updated) directive is appended and
	// the static block is NOT rebuilt.
	updateLore(t, store, chatID, entry.ID, "Gate", lorebooks.Spec{
		Description: "The gate is open now.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	m.Notify(chatID, scroll.Change{
		Kind: scroll.ChangeLorebook, RefID: entry.ID, Action: scroll.LorebookUpdated,
	})
	p = sync()
	appends = blocksBySource(p, scroll.SourceLorebookAppend)
	if len(appends) != 2 {
		t.Fatalf("appends after edit = %d, want 2 (original + update)", len(appends))
	}
	if !strings.Contains(appends[1].Text, "(Updated) The gate is open now.") {
		t.Fatalf("update text = %q", appends[1].Text)
	}
	if got := blocksBySource(p, scroll.SourceLorebookBaked); len(got) != 0 {
		t.Fatalf("edit must not bake: %+v", got)
	}

	// Delete the append-only reference: its append blocks disappear.
	if err := store.DeleteChatLorebook(ctx, chatID, entry.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	m.Notify(chatID, scroll.Change{
		Kind: scroll.ChangeLorebook, RefID: entry.ID, Action: scroll.LorebookDeleted,
	})
	p = sync()
	if got := blocksBySource(p, scroll.SourceLorebookAppend); len(got) != 0 {
		t.Fatalf("append survived delete: %+v", got)
	}
}

// TestSelfMacroExpansion pins {{self}} for card instructions, scenarios,
// post instructions, and universe lorebook entries (the card's own name).
func TestSelfMacroExpansion(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStackCard(t, `{
	  "name": "CYOA",
	  "instructions": [{"name":"rules","instructions":"{{self}} rules.","default_toggle":true}],
	  "post_instructions": [{"name":"tail","instructions":"Stay as {{self}}.","default_toggle":true}],
	  "scenarios": [{"name":"pokemon","instruction":"{{self}} scene.","post_instruction":"{{self}} tail."}],
	  "lorebook": {"Realm": {"description": "{{self}} is old.", "on_turn_count": 1}}
	}`)
	payload := mustContext(t, m, chatID)
	text := ""
	for _, block := range payload.Blocks {
		text += block.Text + "\n"
	}
	for _, want := range []string{"CYOA rules.", "CYOA scene.", "CYOA tail.", "Stay as CYOA.", "CYOA is old."} {
		if !strings.Contains(text, want) {
			t.Fatalf("payload missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "{{self}}") {
		t.Fatalf("self token left literal:\n%s", text)
	}
}

// TestCharacterSelfMacro pins {{self}} in a character description (G5).
func TestCharacterSelfMacro(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	chars := character.New(store)
	sheet, err := chars.Create(context.Background(), character.Character{
		Name: "Mira", Description: character.Entry{Content: "{{self}} is a scout."},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := store.PutPartyMember(context.Background(), chatID, storage.PartyMember{ID: 1, Persona: sheet.ID}); err != nil {
		t.Fatalf("PutPartyMember: %v", err)
	}
	payload := mustContext(t, m, chatID)
	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 || !strings.Contains(baked[0].Text, "Mira is a scout.") {
		t.Fatalf("character self = %+v", baked)
	}
	if strings.Contains(baked[0].Text, "{{self}}") {
		t.Fatalf("self token left literal:\n%s", baked[0].Text)
	}
}

// TestRequiredInstructionScope pins S-07: a required instruction set is part
// of the scannable scope text even when its default_toggle is off, because
// the prompt always renders it.
func TestRequiredInstructionScope(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, `{
	  "name": "CYOA",
	  "instructions": [
	    {"name":"required","instructions":"Magic is common.","required":true,"default_toggle":false}
	  ],
	  "scenarios": [{"name":"pokemon","instruction":"Gyms and routes."}]
	}`)
	addTurns(t, store, chatID, 1)
	addLore(t, store, chatID, "Ley", lorebooks.Spec{
		Description: "Ley lines hum.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"magic is common"}}},
		Scope:       lorebooks.ScopeSpec{Instructions: boolPtr(true)},
	})
	payload := mustContext(t, m, chatID)
	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 || !strings.Contains(baked[0].Text, "Ley lines hum.") {
		t.Fatalf("required-scoped entry did not fire: %+v", baked)
	}
}

// TestCompressedLoreRendering pins S-08: an accepted compressed rendering
// keeps {{self}} expansion (universe) and the character prefix (G5).
func TestCompressedLoreRendering(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStackCard(t, `{
	  "name": "CYOA",
	  "lorebook": {"Realm": {"description": "Long {{self}} text.", "compressed": "Short {{self}} text.", "on_turn_count": 1}}
	}`)
	payload := mustContext(t, m, chatID)
	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked blocks = %d, want 1", len(baked))
	}
	text := baked[0].Text
	if !strings.Contains(text, "Short CYOA text.") {
		t.Fatalf("compressed rendering not expanded:\n%s", text)
	}
	if strings.Contains(text, "{{self}}") || strings.Contains(text, "Long CYOA text.") {
		t.Fatalf("wrong rendering in payload:\n%s", text)
	}
}

// TestCharacterCompressedPrefix pins S-08 for character extra lore: the
// entity prefix survives and {{self}} expands inside the compressed form.
func TestCharacterCompressedPrefix(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	chars := character.New(store)
	one := 1
	sheet, err := chars.Create(ctx, character.Character{
		Name: "Mira",
		Entries: map[string]lorebooks.Spec{
			"gate": {
				Description: "Long gate text.",
				Compressed:  "{{self}} guards it.",
				OnTurnCount: &one,
			},
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := store.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 1, Persona: sheet.ID}); err != nil {
		t.Fatalf("PutPartyMember: %v", err)
	}
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeParty})

	baked := blocksBySource(mustContext(t, m, chatID), scroll.SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked blocks = %d, want 1", len(baked))
	}
	text := baked[0].Text
	if !strings.Contains(text, "Mira / gate:\nMira guards it.") {
		t.Fatalf("compressed character entry lost its prefix:\n%s", text)
	}
	if strings.Contains(text, "{{self}}") || strings.Contains(text, "Long gate text.") {
		t.Fatalf("wrong rendering in payload:\n%s", text)
	}
}

// TestChatLoreAppendOrderStable pins S-11: multiple pending chat edits append
// in ascending reference order, so prompt text (and its cache key) cannot vary
// with map iteration.
func TestChatLoreAppendOrderStable(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	addTurns(t, store, chatID, 1)
	if _, err := m.ContextWindow(ctx, chatID); err != nil {
		t.Fatalf("initial ContextWindow: %v", err)
	}

	first := addLore(t, store, chatID, "Alpha", lorebooks.Spec{
		Description: "Alpha reply.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	second := addLore(t, store, chatID, "Beta", lorebooks.Spec{
		Description: "Beta reply.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	mustContext(t, m, chatID) // both entries append

	updateLore(t, store, chatID, first.ID, "Alpha", lorebooks.Spec{
		Description: "Alpha changed.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	updateLore(t, store, chatID, second.ID, "Beta", lorebooks.Spec{
		Description: "Beta changed.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	// Two edits land in one pull; ascending ids must order the updates.
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeLorebook, RefID: second.ID, Action: scroll.LorebookUpdated})
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeLorebook, RefID: first.ID, Action: scroll.LorebookUpdated})

	appends := blocksBySource(mustContext(t, m, chatID), scroll.SourceLorebookAppend)
	if len(appends) < 2 {
		t.Fatalf("appends = %d, want at least 2", len(appends))
	}
	wantFirst := lorebooks.Tag(lorebooks.HomeChat, first.ID)
	wantSecond := lorebooks.Tag(lorebooks.HomeChat, second.ID)
	gotFirst := appends[len(appends)-2]
	gotSecond := appends[len(appends)-1]
	if gotFirst.Name != wantFirst || gotSecond.Name != wantSecond {
		t.Fatalf("update order = %q then %q, want %q then %q",
			gotFirst.Name, gotSecond.Name, wantFirst, wantSecond)
	}
	if !strings.Contains(gotFirst.Text, "(Updated) Alpha changed.") ||
		!strings.Contains(gotSecond.Text, "(Updated) Beta changed.") {
		t.Fatalf("update text = %q / %q", gotFirst.Text, gotSecond.Text)
	}
}

// TestTurnCadenceCountsUniverseMainResponses pins D-123: the greeting is turn
// 0, and on_turn_count=2 fires at 0, 2, 4..., so one greeting plus one reply
// (index 1) does not fire while a second reply (index 2) does.
func TestTurnCadenceCountsUniverseMainResponses(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	everyTwo := 2
	addLore(t, store, chatID, "EveryTwo", lorebooks.Spec{
		Description: "fires every second universe response",
		OnTurnCount: &everyTwo,
	})
	member := int64(0)
	if _, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", nil, "greeting", "", "greeting"); err != nil {
		t.Fatalf("append greeting: %v", err)
	}
	if _, err := store.AppendChatTurnOrigin(ctx, chatID, "user", &member, "hello", "", ""); err != nil {
		t.Fatalf("append user: %v", err)
	}
	if _, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", nil, "reply one", "", ""); err != nil {
		t.Fatalf("append reply one: %v", err)
	}
	payload := mustContext(t, m, chatID)
	if baked := blocksBySource(payload, scroll.SourceLorebookBaked); len(baked) != 0 {
		t.Fatalf("cadence fired at index 1: %+v", baked)
	}

	if _, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", nil, "reply two", "", ""); err != nil {
		t.Fatalf("append reply two: %v", err)
	}
	payload = mustContext(t, m, chatID)
	if len(blocksBySource(payload, scroll.SourceLorebookBaked)) == 0 &&
		len(blocksBySource(payload, scroll.SourceLorebookAppend)) == 0 {
		t.Fatalf("cadence did not fire at index 2")
	}
}

// TestLorebookAppendCapDefersUntilRebuild pins the soft-append rule: a
// reference larger than the append budget is skipped for this turn (no
// rebuild, no baked insertion); a later structural rebuild re-plans it.
func TestLorebookAppendCapDefersUntilRebuild(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	addTurns(t, store, chatID, 2)
	if _, err := m.ContextWindow(ctx, chatID); err != nil {
		t.Fatalf("first ContextWindow: %v", err)
	}
	addLore(t, store, chatID, "Huge", lorebooks.Spec{
		Description: strings.Repeat("lore ", 2000),
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	if appends := blocksBySource(payload, scroll.SourceLorebookAppend); len(appends) != 0 {
		t.Fatalf("over-cap append was inserted: %+v", appends)
	}
	if baked := blocksBySource(payload, scroll.SourceLorebookBaked); len(baked) != 0 {
		t.Fatalf("a deferred append must not trigger a rebuild: %+v", baked)
	}
	if payload.TurnsSinceRebuild == 0 {
		t.Fatal("deferred append reset the rebuild counter; it must not rebuild")
	}
	deferred := false
	for _, warning := range payload.Warnings {
		if strings.Contains(warning, "append budget deferred") {
			deferred = true
		}
	}
	if !deferred {
		t.Fatalf("missing deferral warning: %v", payload.Warnings)
	}

	// The next structural rebuild is where the reference is reconsidered.
	m.Notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})
	payload, err = m.ContextWindow(ctx, chatID)
	if err != nil {
		t.Fatalf("ContextWindow after notify: %v", err)
	}
	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 || baked[0].Tokens == 0 {
		t.Fatalf("rebuild did not re-plan the deferred reference: %+v warnings=%v",
			baked, payload.Warnings)
	}
}

// TestLorebookAppendOnlyOnce pins that a non-baked reference triggered by
// a new turn is appended exactly once and is not re-inserted on later
// pulls of the same pending scroll.
func TestLorebookAppendOnlyOnce(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	addTurns(t, store, chatID, 2)
	addLore(t, store, chatID, "Gate", lorebooks.Spec{
		Description: "The gate is sealed.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	if got := blocksBySource(mustContext(t, m, chatID), scroll.SourceLorebookBaked); len(got) != 0 {
		t.Fatalf("nothing should bake before the keyword appears: %+v", got)
	}

	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "we reach the gate", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	for i := 0; i < 3; i++ {
		payload := mustContext(t, m, chatID)
		appends := blocksBySource(payload, scroll.SourceLorebookAppend)
		if len(appends) != 1 {
			t.Fatalf("pull %d: appends = %+v", i, appends)
		}
		if !strings.Contains(appends[0].Text, "The gate is sealed.") {
			t.Fatalf("pull %d: append text = %q", i, appends[0].Text)
		}
		if baked := blocksBySource(payload, scroll.SourceLorebookBaked); len(baked) != 0 {
			t.Fatalf("pull %d: reference was also baked: %+v", i, baked)
		}
	}

	// Another matching turn in the same pending scroll must not append the
	// same reference a second time.
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate opens", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	payload := mustContext(t, m, chatID)
	if appends := blocksBySource(payload, scroll.SourceLorebookAppend); len(appends) != 1 {
		t.Fatalf("second matching turn duplicated the append: %+v", appends)
	}
}

// TestLorebookProbabilityDoesNotDuplicateBaked pins that a probability
// re-roll cannot re-insert a reference that is already baked for the
// current scroll.
func TestLorebookProbabilityDoesNotDuplicateBaked(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	addTurns(t, store, chatID, 1)
	addLore(t, store, chatID, "Gate", lorebooks.Spec{
		Description: "The gate hums.",
		Match: &lorebooks.MatchSpec{
			Keyword:    &lorebooks.Keyword{List: []string{"gate"}},
			MatchTurns: intPtr(1),
		},
		Probability: f64(50),
	})
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "the gate stands", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	first := mustContext(t, m, chatID)
	if baked := blocksBySource(first, scroll.SourceLorebookBaked); len(baked) != 1 {
		t.Fatalf("baked = %+v", baked)
	}

	// The next turn does not contain the keyword, so only the probability
	// roll could add it; it must not duplicate the baked reference.
	m.LorebookRand = func() float64 { return 0.1 }
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "nothing relevant", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	second := mustContext(t, m, chatID)
	for _, block := range blocksBySource(second, scroll.SourceLorebookTransient) {
		if strings.Contains(block.Text, "The gate hums.") {
			t.Fatalf("baked reference duplicated into transient: %+v", block)
		}
	}
}

// TestLorebookDeleteBakedRebuilds pins the one removal path that
// rebuilds: deleting/disabling a baked reference.
func TestLorebookDeleteBakedRebuilds(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	addTurns(t, store, chatID, 2)
	entry := addLore(t, store, chatID, "World", lorebooks.Spec{Description: "Magic is rare.", OnTurnCount: intPtr(1)})
	if got := blocksBySource(mustContext(t, m, chatID), scroll.SourceLorebookBaked); len(got) != 1 {
		t.Fatalf("baked blocks = %d, want 1", len(got))
	}

	if err := store.DeleteChatLorebook(ctx, chatID, entry.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	m.Notify(chatID, scroll.Change{
		Kind: scroll.ChangeLorebook, RefID: entry.ID, Action: scroll.LorebookDeleted,
	})
	payload := mustContext(t, m, chatID)
	if got := blocksBySource(payload, scroll.SourceLorebookBaked); len(got) != 0 {
		t.Fatalf("baked reference survived delete: %+v", got)
	}
	if got := blocksBySource(payload, scroll.SourceLorebookAppend); len(got) != 0 {
		t.Fatalf("unexpected appends: %+v", got)
	}
}

// TestLorebookEditBakedAppendsUpdate pins that a baked reference's edit
// is an (Updated) append, leaving the static block as-built.
func TestLorebookEditBakedAppendsUpdate(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)

	addTurns(t, store, chatID, 2)
	entry := addLore(t, store, chatID, "World", lorebooks.Spec{Description: "Magic is rare.", OnTurnCount: intPtr(1)})
	private := mustContext(t, m, chatID)
	baked := blocksBySource(private, scroll.SourceLorebookBaked)[0].Text

	updateLore(t, store, chatID, entry.ID, "World", lorebooks.Spec{Description: "Magic is common.", OnTurnCount: intPtr(1)})
	m.Notify(chatID, scroll.Change{
		Kind: scroll.ChangeLorebook, RefID: entry.ID, Action: scroll.LorebookUpdated,
	})
	payload := mustContext(t, m, chatID)
	if got := blocksBySource(payload, scroll.SourceLorebookBaked); len(got) != 1 || got[0].Text != baked {
		t.Fatalf("baked block was rebuilt: %+v (was %q)", got, baked)
	}
	updates := blocksBySource(payload, scroll.SourceLorebookAppend)
	if len(updates) != 1 || !strings.Contains(updates[0].Text, "(Updated) Magic is common.") {
		t.Fatalf("updated directive = %+v", updates)
	}
}

// TestLorebookProbabilityTransient pins per-pull probability rolls in the
// transient block, before the verbatim tail.
func TestLorebookProbabilityTransient(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)

	addTurns(t, store, chatID, 5)
	addLore(t, store, chatID, "Weather", lorebooks.Spec{
		Probability: f64(50),
		Description: "A storm is rolling in.",
	})
	rolls := []float64{0.1, 0.9, 0.1}
	i := 0
	m.LorebookRand = func() float64 {
		v := rolls[i%len(rolls)]
		i++
		return v
	}

	first := mustContext(t, m, chatID)
	notes := blocksBySource(first, scroll.SourceLorebookTransient)
	if len(notes) != 1 || notes[0].Section != scroll.SectionTransient {
		t.Fatalf("transient = %+v", notes)
	}
	if !strings.Contains(notes[0].Text, "A storm is rolling in.") {
		t.Fatalf("transient text = %q", notes[0].Text)
	}
	// The transient block sits before the first verbatim turn block.
	noteIdx, turnIdx := -1, -1
	for idx, b := range first.Blocks {
		if b.Source == scroll.SourceLorebookTransient {
			noteIdx = idx
		}
		if turnIdx < 0 && b.Section == scroll.SectionVolatile && b.Source == scroll.SourceChatTurn {
			turnIdx = idx
		}
	}
	if noteIdx < 0 || turnIdx < 0 || noteIdx > turnIdx {
		t.Fatalf("transient not before verbatim tail: note=%d turn=%d", noteIdx, turnIdx)
	}

	// Next pull: the roll fails, so the block disappears (re-rolled).
	second := mustContext(t, m, chatID)
	if got := blocksBySource(second, scroll.SourceLorebookTransient); len(got) != 0 {
		t.Fatalf("transient should reroll away: %+v", got)
	}
}

const lorebookCardJSON = `{
  "name": "CYOA",
  "note": "meta",
  "instructions": [
    {"name": "core_rules", "instructions": "Narrate vividly.", "default_toggle": true}
  ],
  "scenarios": [
    {"name": "pokemon", "instruction": "Gyms and routes."}
  ],
  "lorebook": {
    "Realm": {"description": "The realm is old.", "keyword": {"list": []}, "on_turn_count": 1},
    "Beasts": {"description": "Dragons sleep.", "keyword": {"list": ["dragon"]}}
  }
}`

func boolPtr(v bool) *bool { return &v }

// TestLorebookUniverseEntries pins the universe home (G2): baked refs
// and keyword containers from the card.
func TestLorebookUniverseEntries(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStackCard(t, lorebookCardJSON)
	ctx := context.Background()

	addTurns(t, store, chatID, 2)
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "a dragon appears", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	payload := mustContext(t, m, chatID)
	baked := blocksBySource(payload, scroll.SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked blocks = %d", len(baked))
	}
	text := baked[0].Text
	if !strings.Contains(text, "## G2") || !strings.Contains(text, "The realm is old.") || !strings.Contains(text, "Dragons sleep.") {
		t.Fatalf("universe refs missing:\n%s", text)
	}

	// A later turn matches the keyword entry that was already baked, so
	// no duplicate append is added.
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "another dragon", ""); err != nil {
		t.Fatalf("append: %v", err)
	}
	p := mustContext(t, m, chatID)
	if got := blocksBySource(p, scroll.SourceLorebookAppend); len(got) != 0 {
		t.Fatalf("baked universe ref re-appended: %+v", got)
	}
}

// TestPartyCastBlock pins the party participant block: placement after
// chat defines, NPC-only, enabled-only, dangling/empty skipped.
func TestPartyCastBlock(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{
		Name: "Mira", Description: character.Entry{Content: "A wandering scout."},
	})
	if err != nil {
		t.Fatalf("Create character: %v", err)
	}
	ghost, err := chars.Create(ctx, character.Character{Name: "Ghost", Description: character.Entry{Content: "Faint."}})
	if err != nil {
		t.Fatalf("Create ghost: %v", err)
	}
	if _, err := chars.Create(ctx, character.Character{Name: "Blank"}); err != nil {
		t.Fatalf("Create blank: %v", err)
	}
	// Row 1: enabled with instructions; row 2: disabled; row 3: dangling
	// persona; row 4: empty sheet.
	rows := []storage.PartyMember{
		{ID: 1, Persona: mira.ID, Config: `{"instructions":"Stay in character."}`},
		{ID: 2, Persona: ghost.ID, Config: `{"enabled":false}`},
		{ID: 3, Persona: 9999},
		{ID: 4, Persona: 3},
	}
	for _, row := range rows {
		if err := store.PutPartyMember(ctx, chatID, row); err != nil {
			t.Fatalf("PutPartyMember: %v", err)
		}
	}
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Knace"}); err != nil {
		t.Fatalf("profile: %v", err)
	}

	payload := mustContext(t, m, chatID)
	blocks := blocksBySource(payload, scroll.SourcePartyCast)
	if len(blocks) != 1 {
		t.Fatalf("party blocks = %d, want 1", len(blocks))
	}
	b := blocks[0]
	if b.Section != scroll.SectionStatic {
		t.Fatalf("party section = %s", b.Section)
	}
	for _, want := range []string{"# Party", "- Mira", "- Blank"} {
		if !strings.Contains(b.Text, want) {
			t.Fatalf("party text missing %q:\n%s", want, b.Text)
		}
	}
	for _, unwanted := range []string{"Ghost", "A wandering scout."} {
		if strings.Contains(b.Text, unwanted) {
			t.Fatalf("party text leaked %q:\n%s", unwanted, b.Text)
		}
	}
	// Party sits after chat defines and is the last static block.
	defineIdx := -1
	for i, blk := range payload.Blocks {
		if blk.Source == scroll.SourceChatDefine {
			defineIdx = i
		}
	}
	if defineIdx < 0 {
		t.Fatalf("chat define missing: %+v", payload.Blocks)
	}
	partyIdx := -1
	for i, blk := range payload.Blocks {
		if blk.Source == scroll.SourcePartyCast {
			partyIdx = i
		}
	}
	if partyIdx <= defineIdx {
		t.Fatalf("party (%d) before chat define (%d)", partyIdx, defineIdx)
	}
}

func mustContext(t *testing.T, m *scroll.Manager, chatID int64) scroll.Payload {
	t.Helper()
	p, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	return p
}

// testUserDefaults loads the shipped catalog so the engine sees the same
// seeded values a real profile has (C4 removed the built-in fallbacks).
func testUserDefaults(t *testing.T) defaults.User {
	t.Helper()
	d, err := defaults.Load(filepath.Join("..", "..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	u := d.User
	// Layout tests count content blocks; grouping wrappers have separate tests.
	u.InstructGrouping = defaults.InstructGrouping{}
	return u
}

// scrollConfigMap projects the shipped Scroll block into the user.config shape
// so a test can patch one group and exercise the deep merge.
func scrollConfigMap(t *testing.T, u defaults.User) map[string]any {
	t.Helper()
	raw, err := json.Marshal(u.Scroll)
	if err != nil {
		t.Fatalf("marshal scroll: %v", err)
	}
	out := map[string]any{}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("decode scroll: %v", err)
	}
	return out
}
