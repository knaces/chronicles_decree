package space

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/scroll"
)

func TestNormalChatRoleDefaultOverrideClearAndMissing(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	connA := createConnectionInternal(t, sp, apiID, "normal-chat-a", 8192)
	connB := createConnectionInternal(t, sp, apiID, "normal-chat-b", 4096)
	imageConn := createTypedConnectionInternal(t, sp, apiID, "normal-chat-image", "image", 4096)

	// Profile chat.connection_id role default is validated (chat type only).
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profile.Revision, map[string]any{
		"chat.connection_id": imageConn.ID,
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("image chat role validation err = %v, want validation", err)
	}
	profile, err = sp.Profile.Patch(ctx, profile.Revision, map[string]any{
		"chat.connection_id": connB.ID,
	}, nil)
	if err != nil {
		t.Fatalf("Profile.Patch chat.connection_id: %v", err)
	}

	// Explicit creation choice stores the live chat override and wins over the
	// profile default until cleared.
	explicit, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Explicit", ConnectionID: connA.ID})
	if err != nil {
		t.Fatalf("Chat.Create explicit: %v", err)
	}
	resolved, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: explicit.ID, CallKind: generation.CallScene,
	})
	if err != nil || resolved.ConnectionID != connA.ID {
		t.Fatalf("scene explicit override = %+v, %v; want %s", resolved, err, connA.ID)
	}
	settings, err := sp.Chat.GetSettings(ctx, explicit.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	cleared, err := sp.Chat.PatchSettings(ctx, explicit.ID, settings.Revision, nil, []string{"connection_id"})
	if err != nil {
		t.Fatalf("clear chat connection_id: %v", err)
	}
	if cleared.Values["connection_id"] != connB.ID {
		t.Fatalf("cleared chat did not take the default: %v", cleared.Values)
	}
	resolved, err = sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: explicit.ID, CallKind: generation.CallScene,
	})
	if err != nil || resolved.ConnectionID != connB.ID {
		t.Fatalf("scene inherited profile default = %+v, %v; want %s", resolved, err, connB.ID)
	}

	// A chat created without an explicit connection takes over the profile
	// role default and previews use
	// the same resolution.
	inherited, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Inherited"})
	if err != nil {
		t.Fatalf("Chat.Create inherited: %v", err)
	}
	inheritedSettings, err := sp.Chat.GetSettings(ctx, inherited.ID)
	if err != nil {
		t.Fatalf("GetSettings inherited: %v", err)
	}
	if inheritedSettings.Values["connection_id"] != connB.ID {
		t.Fatalf("new chat did not take the default connection_id: %v", inheritedSettings.Values)
	}
	resolved, err = sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: inherited.ID, CallKind: generation.CallScene,
	})
	if err != nil || resolved.ConnectionID != connB.ID || resolved.Scroll.ContextSize != 4096 {
		t.Fatalf("scene inherited default = %+v, %v; want %s ctx 4096", resolved, err, connB.ID)
	}
	if _, err := sp.PayloadPreview(ctx, inherited.ID, PromptPayloadPreviewOptions{}); err != nil {
		t.Fatalf("PayloadPreview with profile default: %v", err)
	}
	if _, err := sp.ContextPreview(ctx, inherited.ID); err != nil {
		t.Fatalf("ContextPreview with profile default: %v", err)
	}

	// Party call falls back to the effective chat connection (profile default
	// when the chat override is absent) and piggybacks on matching identity.
	partyMember, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: inherited.ID, CallKind: generation.CallPartyMember,
	})
	if err != nil || partyMember.ConnectionID != connB.ID || partyMember.Profile != scroll.ProfilePartyPiggyback {
		t.Fatalf("party profile-default fallback = %+v, %v", partyMember, err)
	}

	// Creating or patching a chat with an image connection rejects validation.
	if _, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Bad Type", ConnectionID: imageConn.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("create with image connection err = %v, want validation", err)
	}
	settings, err = sp.Chat.GetSettings(ctx, inherited.ID)
	if err != nil {
		t.Fatalf("GetSettings bad type: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, inherited.ID, settings.Revision, map[string]any{
		"connection_id": imageConn.ID,
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch image connection err = %v, want validation", err)
	}

	// Without a profile default, a new chat has no connection and blocks with a
	// typed not_configured error (no silent substitute); chats that hold one
	// keep it.
	profile, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get clear: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profile.Revision, nil, []string{"chat.connection_id"}); err != nil {
		t.Fatalf("Profile.Patch clear chat.connection_id: %v", err)
	}
	if kept, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: inherited.ID, CallKind: generation.CallScene,
	}); err != nil || kept.ConnectionID != connB.ID {
		t.Fatalf("clearing the default reached an existing chat: %+v, %v", kept, err)
	}
	unset, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Unset"})
	if err != nil {
		t.Fatalf("Chat.Create unset: %v", err)
	}
	if _, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: unset.ID, CallKind: generation.CallScene,
	}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("scene missing default err = %v, want not_configured", err)
	}
	if _, err := sp.PayloadPreview(ctx, unset.ID, PromptPayloadPreviewOptions{}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("PayloadPreview missing default err = %v, want not_configured", err)
	}
	if _, err := sp.ContextPreview(ctx, unset.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("ContextPreview missing default err = %v, want not_configured", err)
	}
	settings, err = sp.Chat.GetSettings(ctx, explicit.ID)
	if err != nil {
		t.Fatalf("GetSettings explicit missing default: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, explicit.ID, settings.Revision, map[string]any{
		"connection_id": connA.ID,
	}, nil); err != nil {
		t.Fatalf("restore explicit override: %v", err)
	}
	resolved, err = sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: explicit.ID, CallKind: generation.CallScene,
	})
	if err != nil || resolved.ConnectionID != connA.ID {
		t.Fatalf("explicit override with missing profile default = %+v, %v", resolved, err)
	}
}

func TestPromptbookRefsClearedDoesNotReinheritProfileDefault(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "promptbook-clear-conn", 8192)
	entry, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Default PB", Placement: "instruction", Text: "default pb"})
	if err != nil {
		t.Fatalf("Promptbook.Create: %v", err)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profile.Revision, map[string]any{
		"prompting.promptbook": []any{entry.ID},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch promptbook: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Promptbook Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if len(snap.Promptbook) != 1 || snap.Promptbook[0].ID != entry.ID {
		t.Fatalf("materialized promptbook = %+v", snap.Promptbook)
	}
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"promptbook.refs": []string{},
	}, nil); err != nil {
		t.Fatalf("clear promptbook.refs: %v", err)
	}
	snap, err = sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot after clear: %v", err)
	}
	if len(snap.Promptbook) != 0 {
		t.Fatalf("cleared promptbook.refs re-inherited profile default: %+v", snap.Promptbook)
	}
}
