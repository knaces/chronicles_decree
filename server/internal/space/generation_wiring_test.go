package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func TestInternalSpaceGenerationWiringAndCommands(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	seedInternalImageConnection(t, sp)
	if sp.Generation == nil {
		t.Fatal("space Generation manager not wired")
	}
	if sp.ActionTags == nil {
		t.Fatal("space ActionTags registry not wired")
	}
	tags := sp.ActionTags.Tags()
	foundDB := false
	for _, tag := range tags {
		if tag == "db" {
			foundDB = true
		}
	}
	if !foundDB {
		t.Fatalf("ActionTags = %v, want db tag", tags)
	}
	if sp.PromptSource() == nil {
		t.Fatal("Space.PromptSource() is nil")
	}

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Wiring Chat"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	// Continue checks the stage runner before row preconditions: a wired
	// runner yields generate_required, while an unwired one yields
	// not_configured.
	if err := sp.Chat.Continue(ctx, created.ID); !apperr.Is(err, apperr.CodeGenerateRequired) {
		if apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("chat stage runner is not wired: %v", err)
		}
		t.Fatalf("Continue err = %v, want generate_required", err)
	}

	meta := commands.RequestMeta{ChatID: created.ID, Context: commands.ContextComposer}
	res, err := sp.Commands.Execute(ctx, "/image scene", meta)
	if err != nil {
		t.Fatalf("/image: %v", err)
	}
	actionID, _ := res.Data["action_id"].(string)
	if res.Kind != commands.ResultJobStart || actionID == "" || res.Data["type"] != "image" {
		t.Fatalf("/image result = %+v, want queued image action", res)
	}
	owner := generation.Owner{Kind: generation.OwnerChat, ID: created.ID}
	act, err := sp.Generation.GetAction(ctx, owner, actionID)
	if err != nil {
		t.Fatalf("GetAction(%s): %v", actionID, err)
	}
	if act.ID != actionID || act.Type != "image" || act.Owner != owner {
		t.Fatalf("recorded image action = %+v", act)
	}

	res, err = sp.Commands.Execute(ctx, "/party", meta)
	if err != nil {
		t.Fatalf("/party: %v", err)
	}
	partyActionID, _ := res.Data["action_id"].(string)
	if res.Kind != commands.ResultJobStart || partyActionID == "" || res.Data["type"] != "party" {
		t.Fatalf("/party result = %+v, want queued party action", res)
	}
}

func TestSpaceHistorySettingsResolution(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "History Chat"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	hs, err := sp.HistorySettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("HistorySettings defaults: %v", err)
	}
	if hs.MainTurns != 200 || hs.OlderTurns != 100 || hs.MainImages != 50 || hs.OlderImages != 50 {
		t.Fatalf("default history settings = %+v, want 200/100/50/50", hs)
	}

	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"history.main_turns": 120,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch history: %v", err)
	}
	hs, err = sp.HistorySettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("HistorySettings profile override: %v", err)
	}
	if hs.MainTurns != 120 || hs.OlderTurns != 100 {
		t.Fatalf("profile override history = %+v, want main_turns=120", hs)
	}

	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"history.main_turns":  50,
		"history.main_images": 7,
	}, nil); err != nil {
		t.Fatalf("PatchSettings history: %v", err)
	}
	hs, err = sp.HistorySettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("HistorySettings chat override: %v", err)
	}
	if hs.MainTurns != 50 || hs.MainImages != 7 || hs.OlderTurns != 100 || hs.OlderImages != 50 {
		t.Fatalf("chat override history = %+v, want main_turns=50 main_images=7", hs)
	}

	settings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings second: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"history.older_turns": 0,
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("history.older_turns=0 err = %v, want validation", err)
	}

	settings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings third: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, nil,
		[]string{"history.main_turns"}); err != nil {
		t.Fatalf("clear history.main_turns: %v", err)
	}
	hs, err = sp.HistorySettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("HistorySettings after clear: %v", err)
	}
	if hs.MainTurns != 120 {
		t.Fatalf("cleared history.main_turns = %d, want profile 120", hs.MainTurns)
	}
}

func TestConnectionResolverPrecedenceAndProfiles(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	apiRow, err := sp.Providers.GetAPI(ctx, apiID)
	if err != nil {
		t.Fatal(err)
	}
	hosted := "https://api.example.test/v1" // the cache reference leaves local models out
	if _, err := sp.Providers.UpdateAPI(ctx, apiID, apiRow.Revision, provider.APIPatch{BaseURL: &hosted}); err != nil {
		t.Fatal(err)
	}
	connA := createConnectionInternal(t, sp, apiID, "chat-a", 8192)
	connB, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name: "other-b", Type: "chat", APIID: apiID, Model: "gpt-other",
		ContextSize: 512, MaxConcurrency: 1,
		Party: json.RawMessage(`{"specialize":true,"max_window":1024}`),
	})
	if err != nil {
		t.Fatalf("CreateConnection connB: %v", err)
	}
	connC, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name: "same-c", Type: "chat", APIID: apiID, Model: "gpt-test",
		ContextSize: 8192, MaxConcurrency: 1,
		Party: json.RawMessage(`{"specialize":true,"max_window":2048}`),
	})
	if err != nil {
		t.Fatalf("CreateConnection connC: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Resolver Chat", ConnectionID: connA.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}

	scene, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallScene,
	})
	if err != nil {
		t.Fatalf("resolve scene: %v", err)
	}
	if scene.ConnectionID != connA.ID || scene.Profile != scroll.ProfileScene ||
		scene.Snapshot.ID != connA.ID || scene.Scroll.ID != connA.ID {
		t.Fatalf("scene resolution = %+v", scene)
	}

	partyMember, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember,
	})
	if err != nil {
		t.Fatalf("resolve party member default: %v", err)
	}
	if partyMember.ConnectionID != connA.ID || partyMember.Profile != scroll.ProfilePartyPiggyback ||
		partyMember.Grouping != "" || partyMember.Specialize || partyMember.Scroll.ID != connA.ID {
		t.Fatalf("default party member resolution = %+v", partyMember)
	}
	if partyMember.Scroll.CacheGoneSecs != 480 || scene.Scroll.CacheGoneSecs != 0 {
		t.Fatalf("cache gone after %d s, story %d", partyMember.Scroll.CacheGoneSecs, scene.Scroll.CacheGoneSecs)
	}
	universeUser, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallUniverseUser,
	})
	if err != nil {
		t.Fatalf("resolve universe user default: %v", err)
	}
	if universeUser.ConnectionID != connA.ID || universeUser.Profile != scroll.ProfileUniverseParty ||
		universeUser.Grouping != "" {
		t.Fatalf("default universe resolution = %+v", universeUser)
	}

	// A chat takes the profile role connections when it is made or when its own
	// are cleared, never by itself. One beats the chat connection; different
	// provider identity plus specialize yields the short profile, which uses
	// that connection\'s context size.
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"party.role.response_connection_id":   connB.ID,
		"party.role.generation_connection_id": connA.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch role response: %v", err)
	}
	unmoved, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember,
	})
	if err != nil || unmoved.ConnectionID != connA.ID {
		t.Fatalf("a new default reached an existing chat: %+v, %v", unmoved, err)
	}
	own, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, own.Revision, nil, []string{
		"party.response_connection_id", "party.generation_connection_id",
	}); err != nil {
		t.Fatalf("take over the role defaults: %v", err)
	}
	roleMember, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember,
	})
	if err != nil {
		t.Fatalf("resolve party member role: %v", err)
	}
	if roleMember.ConnectionID != connB.ID || roleMember.Profile != scroll.ProfilePartyShort ||
		roleMember.Grouping != scroll.GroupingPartyRows || !roleMember.Specialize ||
		roleMember.Scroll.ContextSize != 512 {
		t.Fatalf("role party member resolution = %+v", roleMember)
	}

	// Member override beats the profile role connection; whitespace override
	// falls back to the member connection id.
	overrideMember, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember,
		MemberOverrides: map[string]any{"response_connection_id": "  " + connA.ID + "  "},
	})
	if err != nil {
		t.Fatalf("resolve override member: %v", err)
	}
	if overrideMember.ConnectionID != connA.ID || overrideMember.Profile != scroll.ProfilePartyPiggyback ||
		overrideMember.Grouping != "" {
		t.Fatalf("override party member resolution = %+v", overrideMember)
	}
	fallbackConn, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember,
		MemberConnectionID: connA.ID,
		MemberOverrides:    map[string]any{"response_connection_id": "   "},
	})
	if err != nil {
		t.Fatalf("resolve fallback member connection: %v", err)
	}
	if fallbackConn.ConnectionID != connA.ID || fallbackConn.Profile != scroll.ProfilePartyPiggyback {
		t.Fatalf("fallback member connection resolution = %+v", fallbackConn)
	}

	// Chat party response override beats the profile role connection.
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"party.response_connection_id": connA.ID,
	}, nil); err != nil {
		t.Fatalf("PatchSettings party response: %v", err)
	}
	chatOverride, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember,
	})
	if err != nil {
		t.Fatalf("resolve chat party override: %v", err)
	}
	if chatOverride.ConnectionID != connA.ID || chatOverride.Profile != scroll.ProfilePartyPiggyback {
		t.Fatalf("chat party override resolution = %+v", chatOverride)
	}

	// Profile role generation connection drives universe short profiles; a
	// same-identity specialized connection still selects universe-short.
	// A saved max_window has no effect.
	profileSnap, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get second: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"party.role.response_connection_id":   connB.ID,
		"party.role.generation_connection_id": connB.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch role generation: %v", err)
	}
	own, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings second: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, own.Revision, nil, []string{
		"party.response_connection_id", "party.generation_connection_id",
	}); err != nil {
		t.Fatalf("take over the role defaults again: %v", err)
	}
	roleUniverse, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallUniverseUser,
	})
	if err != nil {
		t.Fatalf("resolve universe role: %v", err)
	}
	if roleUniverse.ConnectionID != connB.ID || roleUniverse.Profile != scroll.ProfileUniverseShort ||
		roleUniverse.Grouping != scroll.GroupingPartyRows ||
		roleUniverse.Scroll.ContextSize != 512 {
		t.Fatalf("universe role resolution = %+v", roleUniverse)
	}
	specializedSame, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallUniverseIndividual,
		MemberConnectionID: connC.ID,
	})
	if err != nil {
		t.Fatalf("resolve universe individual member: %v", err)
	}
	if specializedSame.ConnectionID != connC.ID || specializedSame.Profile != scroll.ProfileUniverseShort ||
		specializedSame.Grouping != scroll.GroupingPartyRows || !specializedSame.Specialize ||
		specializedSame.Scroll.ContextSize != 8192 {
		t.Fatalf("specialized universe member resolution = %+v", specializedSame)
	}

	// Clear profile role defaults: a chat without a connection surfaces typed
	// not_configured errors instead of falling back silently.
	profileSnap, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get third: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, nil,
		[]string{"party.role.response_connection_id", "party.role.generation_connection_id"}); err != nil {
		t.Fatalf("Profile.Patch clear roles: %v", err)
	}
	noConnChat, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "No Connection Chat"})
	if err != nil {
		t.Fatalf("Chat.Create no conn: %v", err)
	}
	if _, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: noConnChat.ID, CallKind: generation.CallScene,
	}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("scene without connection err = %v, want not_configured", err)
	}
	if _, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: noConnChat.ID, CallKind: generation.CallPartyMember,
	}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("party member without connection err = %v, want not_configured", err)
	}
}

func TestSpaceCloseClosesGenerationManager(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	if err := sp.Close(); err != nil {
		t.Fatalf("Space.Close: %v", err)
	}
	if err := sp.Close(); err != nil {
		t.Fatalf("Space.Close second: %v", err)
	}
}
