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
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: "Scout."})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:           strPtr(chat.PartyResponseIndividual),
		PartySingleResponsePre:  strPtr("SINGLE PRE for {{party}}"),
		PartySingleResponsePost: strPtr("SINGLE POST"),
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
	if msgs[0].Role != "system" || !strings.Contains(msgs[0].Content, "SINGLE PRE for Mira") {
		t.Fatalf("first message = %+v", msgs[0])
	}
	if msgs[1].Role != "system" || !strings.Contains(msgs[1].Content, "Mira") ||
		!strings.Contains(msgs[1].Content, "Scout.") {
		t.Fatalf("character definition = %+v", msgs[1])
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" || !strings.Contains(last.Content, "SINGLE POST") ||
		!strings.Contains(last.Content, "Continue the scene") {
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
	for _, msg := range msgs {
		if strings.Contains(msg.Content, "Narrate.") {
			t.Fatalf("normal universe instruction leaked into party prompt: %+v", msg)
		}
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
				"party_single_response_pre":  "USER SINGLE PRE",
				"party_group_response_pre":   "USER GROUP PRE",
				"universe_user_response_pre": "PROFILE USER PRE",
				"universe_party_response_method": map[string]any{
					"specialized":         true,
					"max_history_context": 8000.0,
				},
				"universe_response_party_pacing": map[string]any{"index": 2.0},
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
	if !strings.Contains(eff.PartySingleResponsePre, "USER SINGLE PRE") {
		t.Fatalf("profile append missing: %q", eff.PartySingleResponsePre)
	}
	if !strings.Contains(eff.PartyGroupResponsePre, "USER GROUP PRE") {
		t.Fatalf("profile group append wrong: %q", eff.PartyGroupResponsePre)
	}
	if strings.Contains(eff.PartyGroupResponsePre, "CARD GROUP PRE") {
		t.Fatalf("universe card leaked into party prompt: %q", eff.PartyGroupResponsePre)
	}
	if eff.PartyResponseConnectionID != 5 || eff.PartyGenerationConnectionID != 6 {
		t.Fatalf("connection defaults = %+v", eff)
	}
	if !strings.Contains(eff.UniverseUserResponsePre, "PROFILE USER PRE") {
		t.Fatalf("profile universe pre missing: %q", eff.UniverseUserResponsePre)
	}
	if !eff.UniversePartyResponseMethod.Specialized ||
		eff.UniversePartyResponseMethod.MaxHistoryContext != 8000 {
		t.Fatalf("profile universe method = %+v", eff.UniversePartyResponseMethod)
	}
	if eff.UniverseResponsePartyPacing.Index != 2 || len(eff.UniverseResponsePartyPacing.Select) == 0 {
		t.Fatalf("profile pacing = %+v", eff.UniverseResponsePartyPacing)
	}

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartySingleResponsePre:      strPtr("CHAT SINGLE PRE"),
		UniverseUserResponsePost:    strPtr("CHAT USER POST"),
		UniverseResponsePartyPacing: &chat.PacingPatch{Index: intPtr(3)},
	}}); err != nil {
		t.Fatalf("chat override: %v", err)
	}
	eff, err = m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after override: %v", err)
	}
	if !strings.Contains(eff.PartySingleResponsePre, "CHAT SINGLE PRE") ||
		!strings.Contains(eff.PartySingleResponsePre, "USER SINGLE PRE") {
		t.Fatalf("chat append should layer over profile: %q", eff.PartySingleResponsePre)
	}
	if !strings.Contains(eff.UniverseUserResponsePost, "CHAT USER POST") {
		t.Fatalf("chat universe post missing: %q", eff.UniverseUserResponsePost)
	}
	if eff.UniverseResponsePartyPacing.Index != 3 || len(eff.UniverseResponsePartyPacing.Select) == 0 {
		t.Fatalf("chat pacing override = %+v", eff.UniverseResponsePartyPacing)
	}

	// Explicit chat connections must exist and be chat-type.
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "http://127.0.0.1:9", Protocol: "openai",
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
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: "Scout."})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	users := user.New(store)
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "http://127.0.0.1:9", Protocol: "openai",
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

	// Grouped party generation uses the profile generation connection.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:   strPtr(chat.PartyResponseGrouped),
		GroupConnection: strPtr(chat.PartyConnParty),
	}}); err != nil {
		t.Fatalf("group settings: %v", err)
	}
	tr = &queueTransport{replies: []string{"Main.", "<Mira: hi>"}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go again", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply grouped: %v", err)
	}
	if len(tr.rcs) < 2 || tr.rcs[1].ID != genConn.ID {
		t.Fatalf("group generation connection = %+v, want %d", tr.rcs, genConn.ID)
	}
}
