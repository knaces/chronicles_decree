package space

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
)

func TestInternalSpaceConnectionReferenceGuardAndPartySettings(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	connChat := createConnectionInternal(t, sp, apiID, "conn-chat", 4096)
	connResp := createConnectionInternal(t, sp, apiID, "conn-resp", 4096)
	connGen := createConnectionInternal(t, sp, apiID, "conn-gen", 4096)
	connMember := createConnectionInternal(t, sp, apiID, "conn-member", 4096)
	connOverride := createConnectionInternal(t, sp, apiID, "conn-override", 4096)

	assertReferenced := func(id string, revision int64) {
		t.Helper()
		err := sp.Providers.DeleteConnectionWithRevision(ctx, id, revision)
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Fatalf("DeleteConnectionWithRevision(%s) = %v, want conflict", id, err)
		}
		ae, _ := apperr.From(err)
		if !strings.Contains(ae.Message, "connection is referenced") {
			t.Fatalf("delete conflict message = %q, want connection is referenced", ae.Message)
		}
		if _, gerr := sp.Providers.GetConnection(ctx, id); gerr != nil {
			t.Fatalf("rejected delete removed connection %s: %v", id, gerr)
		}
	}

	// Chat settings connection_id reference.
	chatA, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Chat A", ConnectionID: connChat.ID})
	if err != nil {
		t.Fatalf("Chat.Create A: %v", err)
	}
	assertReferenced(connChat.ID, connChat.Revision)
	settingsA, err := sp.Chat.GetSettings(ctx, chatA.ID)
	if err != nil {
		t.Fatalf("GetSettings A: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, chatA.ID, settingsA.Revision, nil, []string{"connection_id"}); err != nil {
		t.Fatalf("clear chat connection_id: %v", err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, connChat.ID, connChat.Revision); err != nil {
		t.Fatalf("delete chat connection after clear: %v", err)
	}

	// Party connection settings keys: validation, guard, clear, delete.
	chatB, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Chat B"})
	if err != nil {
		t.Fatalf("Chat.Create B: %v", err)
	}
	settingsB, err := sp.Chat.GetSettings(ctx, chatB.ID)
	if err != nil {
		t.Fatalf("GetSettings B: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, chatB.ID, settingsB.Revision, map[string]any{
		"party.response_connection_id": "missing-connection",
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch missing party.response_connection_id err = %v, want validation", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, chatB.ID, settingsB.Revision, map[string]any{
		"party.generation_connection_id": "missing-connection",
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch missing party.generation_connection_id err = %v, want validation", err)
	}
	validPartySettings, err := sp.Chat.PatchSettings(ctx, chatB.ID, settingsB.Revision, map[string]any{
		"party.response_connection_id":   connResp.ID,
		"party.generation_connection_id": connGen.ID,
	}, nil)
	if err != nil {
		t.Fatalf("patch valid party connection settings: %v", err)
	}
	if validPartySettings.Values["party.response_connection_id"] != connResp.ID ||
		validPartySettings.Values["party.generation_connection_id"] != connGen.ID {
		t.Fatalf("party connection settings = %v", validPartySettings.Values)
	}
	assertReferenced(connResp.ID, connResp.Revision)
	assertReferenced(connGen.ID, connGen.Revision)
	clearedPartySettings, err := sp.Chat.PatchSettings(ctx, chatB.ID, validPartySettings.Revision, nil, []string{
		"party.response_connection_id", "party.generation_connection_id",
	})
	if err != nil {
		t.Fatalf("clear party connection settings: %v", err)
	}
	for _, key := range []string{"party.response_connection_id", "party.generation_connection_id"} {
		if _, present := clearedPartySettings.Values[key]; present {
			t.Fatalf("cleared settings still present: %v", clearedPartySettings.Values)
		}
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, connResp.ID, connResp.Revision); err != nil {
		t.Fatalf("delete response connection after clear: %v", err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, connGen.ID, connGen.Revision); err != nil {
		t.Fatalf("delete generation connection after clear: %v", err)
	}

	// Party member connection_id reference.
	chatC, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Chat C"})
	if err != nil {
		t.Fatalf("Chat.Create C: %v", err)
	}
	partyC, err := sp.Party.Get(ctx, chatC.ID)
	if err != nil {
		t.Fatalf("Party.Get C: %v", err)
	}
	partyCUpdated, err := sp.Party.Put(ctx, chatC.ID, party.PutInput{
		ExpectedRevision: partyC.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			Name: "Mira", ConnectionID: connMember.ID, TriggerMode: "normal",
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	})
	if err != nil {
		t.Fatalf("Party.Put C: %v", err)
	}
	assertReferenced(connMember.ID, connMember.Revision)
	if _, err := sp.Party.Put(ctx, chatC.ID, party.PutInput{
		ExpectedRevision: partyCUpdated.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			ID: partyCUpdated.Members[0].ID, Name: "Mira", TriggerMode: "normal",
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	}); err != nil {
		t.Fatalf("Party.Put C clear connection: %v", err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, connMember.ID, connMember.Revision); err != nil {
		t.Fatalf("delete member connection after clear: %v", err)
	}

	// Party member override connection reference.
	chatD, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Chat D"})
	if err != nil {
		t.Fatalf("Chat.Create D: %v", err)
	}
	partyD, err := sp.Party.Get(ctx, chatD.ID)
	if err != nil {
		t.Fatalf("Party.Get D: %v", err)
	}
	partyDUpdated, err := sp.Party.Put(ctx, chatD.ID, party.PutInput{
		ExpectedRevision: partyD.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			Name: "Mira", TriggerMode: "normal",
			Overrides: map[string]any{"response_connection_id": connOverride.ID},
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	})
	if err != nil {
		t.Fatalf("Party.Put D: %v", err)
	}
	assertReferenced(connOverride.ID, connOverride.Revision)
	if _, err := sp.Party.Put(ctx, chatD.ID, party.PutInput{
		ExpectedRevision: partyDUpdated.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			ID: partyDUpdated.Members[0].ID, Name: "Mira", TriggerMode: "normal",
			Overrides: map[string]any{},
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	}); err != nil {
		t.Fatalf("Party.Put D clear override: %v", err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, connOverride.ID, connOverride.Revision); err != nil {
		t.Fatalf("delete override connection after clear: %v", err)
	}
}

func createTypedConnectionInternal(t *testing.T, sp *Space, apiID, name, connType string, contextSize int) provider.Connection {
	t.Helper()
	conn, err := sp.Providers.CreateConnection(context.Background(), provider.ConnectionInput{
		Name:           name,
		Type:           connType,
		APIID:          apiID,
		Model:          "gpt-test",
		ContextSize:    contextSize,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection(%s,%s): %v", name, connType, err)
	}
	return conn
}

func TestInternalSpaceProfileConnectionRefsValidationAndDeleteGuard(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	chatConn := createTypedConnectionInternal(t, sp, apiID, "profile-chat", "chat", 4096)
	normalChatConn := createTypedConnectionInternal(t, sp, apiID, "profile-normal-chat", "chat", 4096)
	roleResp := createTypedConnectionInternal(t, sp, apiID, "profile-role-resp", "chat", 4096)
	roleGen := createTypedConnectionInternal(t, sp, apiID, "profile-role-gen", "chat", 4096)
	guidedConn := createTypedConnectionInternal(t, sp, apiID, "profile-guided", "chat", 4096)
	imageConn := createTypedConnectionInternal(t, sp, apiID, "profile-image", "image", 4096)

	initial, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	assertValidation := func(patch map[string]any, wantDetail string) {
		t.Helper()
		_, perr := sp.Profile.Patch(ctx, initial.Revision, patch, nil)
		if !apperr.Is(perr, apperr.CodeValidation) {
			t.Fatalf("Profile.Patch(%v) err = %v, want validation", patch, perr)
		}
		ae, _ := apperr.From(perr)
		if ae.Message != "invalid profile config" {
			t.Fatalf("validation message = %q, want invalid profile config", ae.Message)
		}
		detail, _ := ae.Details["detail"].(string)
		if detail != wantDetail {
			t.Fatalf("validation detail = %q, want %q", detail, wantDetail)
		}
		current, gerr := sp.Profile.Get(ctx)
		if gerr != nil {
			t.Fatalf("Profile.Get after invalid patch: %v", gerr)
		}
		if current.Revision != initial.Revision {
			t.Fatalf("invalid patch mutated revision: %d != %d", current.Revision, initial.Revision)
		}
	}

	// Missing connection ids fail validation without mutating config.
	assertValidation(map[string]any{"chat.connection_id": "missing-connection"},
		"chat.connection_id: connection not found")
	assertValidation(map[string]any{"image.connection_id": "missing-connection"},
		"image.connection_id: connection not found")
	assertValidation(map[string]any{"party.role.response_connection_id": "missing-connection"},
		"party.role.response_connection_id: connection not found")
	assertValidation(map[string]any{"party.role.generation_connection_id": "missing-connection"},
		"party.role.generation_connection_id: connection not found")
	assertValidation(map[string]any{"guided.connection_id": "missing-connection"},
		"guided.connection_id: connection not found")

	// Connection type mismatches fail validation.
	assertValidation(map[string]any{"chat.connection_id": imageConn.ID},
		"chat.connection_id: must reference a chat connection")
	assertValidation(map[string]any{"image.connection_id": chatConn.ID},
		"image.connection_id: must reference an image connection")
	assertValidation(map[string]any{"party.role.response_connection_id": imageConn.ID},
		"party.role.response_connection_id: must reference a chat connection")
	assertValidation(map[string]any{"party.role.generation_connection_id": imageConn.ID},
		"party.role.generation_connection_id: must reference a chat connection")
	assertValidation(map[string]any{"guided.connection_id": imageConn.ID},
		"guided.connection_id: must reference a chat connection")

	// Valid references are accepted and stored.
	valid, err := sp.Profile.Patch(ctx, initial.Revision, map[string]any{
		"chat.connection_id":                  normalChatConn.ID,
		"image.connection_id":                 imageConn.ID,
		"party.role.response_connection_id":   roleResp.ID,
		"party.role.generation_connection_id": roleGen.ID,
		"guided.connection_id":                guidedConn.ID,
	}, nil)
	if err != nil {
		t.Fatalf("Profile.Patch valid refs: %v", err)
	}
	if valid.Revision != initial.Revision+1 {
		t.Fatalf("valid patch revision = %d, want %d", valid.Revision, initial.Revision+1)
	}
	wantValues := map[string]string{
		"chat.connection_id":                  normalChatConn.ID,
		"image.connection_id":                 imageConn.ID,
		"party.role.response_connection_id":   roleResp.ID,
		"party.role.generation_connection_id": roleGen.ID,
		"guided.connection_id":                guidedConn.ID,
	}
	for key, want := range wantValues {
		got, ok := config.GetPath(valid.Values, key)
		if !ok || got != want {
			t.Fatalf("profile %s = %v (present=%v), want %q", key, got, ok, want)
		}
	}

	// Every profile reference blocks connection deletion with a conflict.
	assertDeleteBlocked := func(conn provider.Connection) {
		t.Helper()
		derr := sp.Providers.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision)
		if !apperr.Is(derr, apperr.CodeConflict) {
			t.Fatalf("DeleteConnectionWithRevision(%s) = %v, want conflict", conn.ID, derr)
		}
		ae, _ := apperr.From(derr)
		if !strings.Contains(ae.Message, "connection is referenced") {
			t.Fatalf("delete conflict message = %q, want connection is referenced", ae.Message)
		}
		if _, gerr := sp.Providers.GetConnection(ctx, conn.ID); gerr != nil {
			t.Fatalf("rejected delete removed connection %s: %v", conn.ID, gerr)
		}
	}
	for _, conn := range []provider.Connection{normalChatConn, imageConn, roleResp, roleGen, guidedConn} {
		assertDeleteBlocked(conn)
	}

	// Clearing the profile references releases deletion.
	cleared, err := sp.Profile.Patch(ctx, valid.Revision, nil, []string{
		"chat.connection_id",
		"image.connection_id",
		"party.role.response_connection_id",
		"party.role.generation_connection_id",
		"guided.connection_id",
	})
	if err != nil {
		t.Fatalf("Profile.Patch clear refs: %v", err)
	}
	if cleared.Revision != valid.Revision+1 {
		t.Fatalf("clear revision = %d, want %d", cleared.Revision, valid.Revision+1)
	}
	for key := range wantValues {
		if _, ok := config.GetPath(cleared.Values, key); ok {
			t.Fatalf("cleared profile still has %s", key)
		}
	}
	for _, conn := range []provider.Connection{normalChatConn, imageConn, roleResp, roleGen, guidedConn} {
		if err := sp.Providers.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision); err != nil {
			t.Fatalf("delete connection %s after clear: %v", conn.ID, err)
		}
	}
}
