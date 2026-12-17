package space

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/scroll"
)

func TestPreviewPartyConnectionErrorsPropagate(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Preview Party Connection"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	initial, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	updated, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: initial.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			Name: "Mira", Enabled: internalBoolPtr(true), TriggerMode: "normal",
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	})
	if err != nil {
		t.Fatalf("Party.Put: %v", err)
	}
	memberID := updated.Members[0].ID
	memberScope := "party:" + memberID

	// With no member/chat/profile connection the party preview propagates the
	// resolver's typed not_configured error instead of silently falling back to
	// the chat connection or default profile.
	if _, err := sp.partyPrompts(ctx, created.ID, "", scroll.ConnectionSnapshot{}, map[string]any{}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("party preview missing connection err = %v, want not_configured", err)
	}
	// The resolver is required (no silent fallback when it is absent).
	noResolver := &Space{Party: sp.Party}
	if _, err := noResolver.partyPrompts(ctx, created.ID, "", scroll.ConnectionSnapshot{}, map[string]any{}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("party preview without resolver err = %v, want not_configured", err)
	}

	// Member connection precedence matches execution: an explicit member
	// connection resolves the preview even when the chat has no connection.
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "preview-party-conn", 8192)
	updated, err = sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: updated.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			ID: memberID, Name: "Mira", ConnectionID: conn.ID,
			Enabled: internalBoolPtr(true), TriggerMode: "normal",
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	})
	if err != nil {
		t.Fatalf("Party.Put member connection: %v", err)
	}
	previews, err := sp.partyPrompts(ctx, created.ID, "", scroll.ConnectionSnapshot{}, map[string]any{})
	if err != nil {
		t.Fatalf("party preview member connection: %v", err)
	}
	payload, ok := previews[memberScope]
	if !ok || payload.Profile != scroll.ProfilePartyShort {
		t.Fatalf("member connection preview = %+v (scope present=%v)", payload, ok)
	}
	resolved, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallPartyMember, MemberConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("resolver member connection: %v", err)
	}
	if payload.Profile != resolved.Profile || resolved.ConnectionID != conn.ID || resolved.Grouping != scroll.GroupingPartyRows {
		t.Fatalf("preview profile = %+v, resolver = %+v", payload.Profile, resolved)
	}
}
