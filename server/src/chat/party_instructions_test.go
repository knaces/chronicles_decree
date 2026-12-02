package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/user"
)

// TestPartyPromptAssembly pins the standard party prompt shape:
// system pre -> system character definition -> history -> user post.
// Normal universe instructions must not leak into party prompts.
func TestPartyPromptAssembly(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
		PartyGeneration: &chat.PartyGenerationPatch{
			Single:                strPtr("SINGLE PRE for {{party}}"),
			PostInstruct:          strPtr("SINGLE POST"),
			PostInstructPiggyback: strPtr("SINGLE POST"),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "<Mira: hello>"}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("transport calls = %d, want main + party", len(tr.calls))
	}
	msgs := tr.calls[1]
	if len(msgs) < 3 {
		t.Fatalf("party messages = %+v", msgs)
	}
	// The scene reply and every party reaction must start with the same
	// cached prefix, otherwise the provider cannot reuse its KV cache.
	if len(tr.calls[0]) == 0 || msgs[0].Content != tr.calls[0][0].Content {
		t.Fatalf("party prompt lost the shared scene prefix:\nmain: %+v\nparty: %+v", tr.calls[0], msgs)
	}
	var pre *api.Message
	for i := range msgs {
		if strings.Contains(msgs[i].Content, "SINGLE PRE for Mira") {
			pre = &msgs[i]
		}
	}
	if pre == nil || pre.Role != "system" {
		t.Fatalf("party pre missing: %+v", msgs)
	}
	// The party pre and the character definition are adjacent system blocks,
	// so the shared pipeline merges them into one system message.
	if !strings.Contains(pre.Content, "Scout.") {
		t.Fatalf("character definition not merged into the party pre: %+v", pre)
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" || !strings.Contains(last.Content, "SINGLE POST") {
		t.Fatalf("final user post = %+v", last)
	}
	history := false
	for _, msg := range msgs {
		if strings.Contains(msg.Content, "previous") {
			history = true
		}
	}
	if !history {
		t.Fatalf("party prompt missing chat history: %+v", msgs)
	}
}

// TestPartyGroupedExpandsPartyContext pins {{party}} in grouped pre/post:
// the comma list of the reacting members, not a single name.
func TestPartyGroupedExpandsPartyContext(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
		PartyGeneration: &chat.PartyGenerationPatch{
			Group:                 strPtr("GROUP PRE for {{party}}"),
			PostInstruct:          strPtr("GROUP POST for {{party}}"),
			PostInstructPiggyback: strPtr("GROUP POST for {{party}}"),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{replies: []string{"Main reply.", grouped}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + grouped party", len(tr.calls))
	}
	msgs := tr.calls[1]
	foundPre := false
	for _, msg := range msgs {
		if strings.Contains(msg.Content, "GROUP PRE for Mira, Jax") {
			foundPre = true
		}
	}
	if !foundPre {
		t.Fatalf("grouped pre missing: %+v", msgs)
	}
	last := msgs[len(msgs)-1]
	if !strings.Contains(last.Content, "GROUP POST for Mira, Jax") {
		t.Fatalf("grouped post = %+v", last)
	}
	for _, msg := range msgs {
		if strings.Contains(msg.Content, "{{party}}") {
			t.Fatalf("unexpanded party token: %+v", msg)
		}
	}
}

// TestSinglePartyMemberUsesIndividualPrompt pins that a grouped setting with
// only one triggered member uses the single instruction's own <turn> wrapper
// instead of the grouped multi-character prompt.
func TestSinglePartyMemberUsesIndividualPrompt(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseGrouped),
		PartyGeneration: &chat.PartyGenerationPatch{
			Single:       strPtr("SINGLE PRE for {{party}}"),
			Group:        strPtr("GROUP PRE for {{party}}"),
			PostInstruct: strPtr("SINGLE POST for {{party}}"),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + single party", len(tr.calls))
	}
	for _, msg := range tr.calls[1] {
		if strings.Contains(msg.Content, "GROUP PRE") || strings.Contains(msg.Content, "GROUP POST") {
			t.Fatalf("single member used grouped prompt: %+v", msg)
		}
	}
	foundPre := false
	foundTurn := false
	for _, msg := range tr.calls[1] {
		if strings.Contains(msg.Content, "SINGLE PRE for Mira") {
			foundPre = true
		}
		if strings.Contains(msg.Content, `<turn character="Mira">`) {
			foundTurn = true
		}
	}
	if !foundPre {
		t.Fatalf("single pre missing: %+v", tr.calls[1])
	}
	if !foundTurn {
		t.Fatalf("single prompt missing its turn wrapper: %+v", tr.calls[1])
	}
}

// TestProfilePartyPromptSemantics pins Phase 1 of D-138: a materialized profile
// prompt is a full value (replaces the base, never appends), an explicit empty
// profile field disables the instruction, absent fields inherit, and the chat
// layer still appends on top.
func TestProfilePartyPromptSemantics(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"party_generation": map[string]any{
			"single": "PROFILE SINGLE",
			"group":  "",
		},
		"universe_generation": map[string]any{
			"party": map[string]any{
				"post_instruct": "",
				"pacing":        map[string]any{"index": float64(2)},
			},
		},
	}}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	eff, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	if eff.PartyGeneration.Single != "PROFILE SINGLE" {
		t.Fatalf("profile text should replace the base exactly once: %q", eff.PartyGeneration.Single)
	}
	if strings.Contains(eff.PartyGeneration.Single, "You are {{party}}") {
		t.Fatalf("base text appended under the profile value: %q", eff.PartyGeneration.Single)
	}
	if eff.PartyGeneration.Group != "" {
		t.Fatalf("explicit empty profile field should disable: %q", eff.PartyGeneration.Group)
	}
	if eff.PartyGeneration.SingleSticky == "" {
		t.Fatal("absent profile field should inherit the base")
	}
	if eff.UniverseGeneration.Party.PostInstruct != "" {
		t.Fatalf("explicit empty universe post should disable: %q", eff.UniverseGeneration.Party.PostInstruct)
	}
	if eff.UniverseGeneration.Party.Pacing.Index != 2 ||
		len(eff.UniverseGeneration.Party.Pacing.Select) == 0 {
		t.Fatalf("profile pacing = %+v", eff.UniverseGeneration.Party.Pacing)
	}

	// The profile editor saves a full value; the party layer reads it back
	// unchanged (no base append and no trimming of internal text).
	full := "FIRST PARAGRAPH\n\nSECOND PARAGRAPH"
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"party_generation": map[string]any{"single": full},
	}}); err != nil {
		t.Fatalf("save full profile text: %v", err)
	}
	profile, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after save: %v", err)
	}
	if profile.PartyGeneration.Single != full {
		t.Fatalf("saved profile text did not round-trip: %q", profile.PartyGeneration.Single)
	}

	// Chat text appends to the profile value exactly once.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyGeneration: &chat.PartyGenerationPatch{Single: strPtr("CHAT SINGLE")},
	}}); err != nil {
		t.Fatalf("chat override: %v", err)
	}
	eff, err = m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after chat: %v", err)
	}
	if eff.PartyGeneration.Single != full+"\n\nCHAT SINGLE" {
		t.Fatalf("chat text should append once: %q", eff.PartyGeneration.Single)
	}
}

// TestProfilePartyTopLevelWinsOverLegacyNested pins the migration path: the
// legacy nested party.party_generation value is replaced by the profile domain
// and then by the top-level party_generation block, never concatenated.
func TestProfilePartyTopLevelWinsOverLegacyNested(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"party": map[string]any{
			"party_generation": map[string]any{"single": "NESTED"},
		},
		"party_generation": map[string]any{"single": "TOP"},
	}}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	m.SetCharacterDeps(nil, users)
	eff, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	if eff.PartyGeneration.Single != "TOP" {
		t.Fatalf("top-level party_generation should win: %q", eff.PartyGeneration.Single)
	}
}

// TestEffectivePartySettingsPrecedence pins chat > universe card >
// user profile > built-in.
func TestEffectivePartySettingsPrecedence(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"party": map[string]any{
				"party_generation": map[string]any{
					"single": "USER SINGLE PRE",
					"group":  "USER GROUP PRE",
				},
				"universe_generation": map[string]any{
					"user": map[string]any{
						"header": "PROFILE USER HEADER",
					},
					"party": map[string]any{
						"pacing": map[string]any{"index": 2.0},
					},
				},
			},
			"connections": map[string]any{
				"party_response_connection":   5.0,
				"party_generation_connection": 6.0,
			},
		},
	}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	eff, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	if !strings.Contains(eff.PartyGeneration.Single, "USER SINGLE PRE") {
		t.Fatalf("profile append missing: %q", eff.PartyGeneration.Single)
	}
	if !strings.Contains(eff.PartyGeneration.Group, "USER GROUP PRE") {
		t.Fatalf("profile group append wrong: %q", eff.PartyGeneration.Group)
	}
	if strings.Contains(eff.PartyGeneration.Group, "CARD GROUP PRE") {
		t.Fatalf("universe card leaked into party prompt: %q", eff.PartyGeneration.Group)
	}
	if eff.PartyResponseConnectionID != 5 || eff.PartyGenerationConnectionID != 6 {
		t.Fatalf("connection defaults = %+v", eff)
	}
	if !strings.Contains(eff.UniverseGeneration.User.Header, "PROFILE USER HEADER") {
		t.Fatalf("profile universe header missing: %q", eff.UniverseGeneration.User.Header)
	}
	if eff.UniverseGeneration.Party.Pacing.Index != 2 || len(eff.UniverseGeneration.Party.Pacing.Select) == 0 {
		t.Fatalf("profile pacing = %+v", eff.UniverseGeneration.Party.Pacing)
	}

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyGeneration: &chat.PartyGenerationPatch{
			Single: strPtr("CHAT SINGLE PRE"),
		},
		UniverseGeneration: &chat.UniverseGenerationPatch{
			User: &chat.UniverseUserGenerationPatch{
				Header: strPtr("CHAT USER HEADER"),
			},
			Party: &chat.UniversePartyGenerationPatch{
				Pacing: &chat.PacingPatch{Index: intPtr(3)},
			},
		},
	}}); err != nil {
		t.Fatalf("chat override: %v", err)
	}
	eff, err = m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after override: %v", err)
	}
	if !strings.Contains(eff.PartyGeneration.Single, "CHAT SINGLE PRE") ||
		!strings.Contains(eff.PartyGeneration.Single, "USER SINGLE PRE") {
		t.Fatalf("chat append should layer over profile: %q", eff.PartyGeneration.Single)
	}
	if eff.UniverseGeneration.User.Header != "CHAT USER HEADER" {
		t.Fatalf("chat universe header should replace: %q", eff.UniverseGeneration.User.Header)
	}
	if eff.UniverseGeneration.Party.Pacing.Index != 3 || len(eff.UniverseGeneration.Party.Pacing.Select) == 0 {
		t.Fatalf("chat pacing override = %+v", eff.UniverseGeneration.Party.Pacing)
	}

	// Explicit chat connections must exist and be chat-type.
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "override", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "test"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	bad := int64(9999)
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponseConnectionID: &bad,
	}}); err == nil {
		t.Fatal("unknown party connection should fail")
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponseConnectionID: &conn.ID,
	}}); err != nil {
		t.Fatalf("chat connection override: %v", err)
	}
	eff, err = m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after connection override: %v", err)
	}
	if eff.PartyResponseConnectionID != conn.ID {
		t.Fatalf("chat connection override = %d, want %d", eff.PartyResponseConnectionID, conn.ID)
	}
}

// TestPartyConnectionResolution pins member > chat override > profile
// default > chat for single responses, and profile default for groups.
func TestPartyConnectionResolution(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	users := user.New(store)
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	respConn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "response", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "resp"},
	})
	if err != nil {
		t.Fatalf("CreateConnection response: %v", err)
	}
	genConn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "generation", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "gen"},
	})
	if err != nil {
		t.Fatalf("CreateConnection generation: %v", err)
	}
	if _, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"connections": map[string]any{
				"party_response_connection":   float64(respConn.ID),
				"party_generation_connection": float64(genConn.ID),
			},
		},
	}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	m.SetCharacterDeps(chars, users)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Mira: %v", err)
	}

	// Single member response uses the profile response connection.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
	}}); err != nil {
		t.Fatalf("individual settings: %v", err)
	}
	tr := &queueTransport{replies: []string{"Main.", "<Mira: hi>"}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply individual: %v", err)
	}
	if len(tr.rcs) < 2 || tr.rcs[1].ID != respConn.ID {
		t.Fatalf("single response connection = %+v, want %d", tr.rcs, respConn.ID)
	}

	// Grouped party generation uses the profile generation connection. A
	// second member is required: one triggered member degrades to single.
	jax, err := chars.Create(ctx, character.Character{Name: "Jax", Description: character.Entry{Content: "Guard."}})
	if err != nil {
		t.Fatalf("char Jax: %v", err)
	}
	if _, err := m.AddPartyMember(ctx, chatID, jax.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:   strPtr(chat.PartyResponseGrouped),
		GroupConnection: strPtr(chat.PartyConnParty),
	}}); err != nil {
		t.Fatalf("group settings: %v", err)
	}
	tr = &queueTransport{replies: []string{"Main.", "<turn character=\"Mira\">hi</turn><turn character=\"Jax\">yo</turn>"}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go again", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply grouped: %v", err)
	}
	if len(tr.rcs) < 2 || tr.rcs[1].ID != genConn.ID {
		t.Fatalf("group generation connection = %+v, want %d", tr.rcs, genConn.ID)
	}
}
