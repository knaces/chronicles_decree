package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func TestInternalProfileScrollConnectionOverridesAndFallback(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "scroll-conn", 8192)

	// Shipped defaults apply when no profile override exists.
	base, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection default: %v", err)
	}
	if base.Scroll == nil || base.Scroll.Budget.RecentRounds == nil || *base.Scroll.Budget.RecentRounds != 4 ||
		base.Scroll.Cache.TTLSeconds != 86400 {
		t.Fatalf("default scroll fallback = %+v", base.Scroll)
	}

	// Effective profile scroll.connection.* overrides feed the connection
	// fallback live (explicit zeros preserved).
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"scroll.connection.budget.recent_rounds":        2,
		"scroll.connection.budget.current_turn_percent": 0,
		"scroll.connection.cache.ttl_secs":              123,
		"scroll.connection.cache.previous_response_id":  "off",
		"scroll.connection.cache.billing_mode":          "subscription",
		"scroll.connection.cache.keepalive":             "off",
		"scroll.connection.cache.override.profile":      "deepseek-disk",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch scroll overrides: %v", err)
	}
	overridden, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection override: %v", err)
	}
	if overridden.Scroll == nil || overridden.Scroll.Budget.RecentRounds == nil ||
		*overridden.Scroll.Budget.RecentRounds != 2 ||
		overridden.Scroll.Budget.CurrentTurnPercent == nil ||
		*overridden.Scroll.Budget.CurrentTurnPercent != 0 ||
		overridden.Scroll.Cache.TTLSeconds != 123 ||
		overridden.Scroll.Cache.PreviousResponseID != "off" ||
		overridden.Scroll.Cache.BillingMode != "subscription" ||
		overridden.Scroll.Cache.Keepalive != "off" ||
		overridden.Scroll.Cache.Override == nil ||
		overridden.Scroll.Cache.Override.Profile != "deepseek-disk" {
		t.Fatalf("profile scroll fallback override = %+v", overridden.Scroll)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Scroll Override Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	resolved, err := sp.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: created.ID, CallKind: generation.CallScene,
	})
	if err != nil {
		t.Fatalf("resolve scene: %v", err)
	}
	if resolved.Scroll.Scroll == nil || resolved.Scroll.Scroll.Budget.RecentRounds == nil ||
		*resolved.Scroll.Scroll.Budget.RecentRounds != 2 ||
		resolved.Scroll.Scroll.Cache.TTLSeconds != 123 {
		t.Fatalf("resolver scroll fallback = %+v", resolved.Scroll.Scroll)
	}

	// A non-empty connection scroll block is a whole-block replacement: profile
	// fallback fields (ttl 123) do not leak into it, and explicit zero
	// recent_rounds/current_turn_percent stay zero.
	overrideConn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name: "scroll-override-conn", Type: "chat", APIID: apiID, Model: "gpt-test",
		ContextSize: 4096, MaxConcurrency: 1,
		Scroll: json.RawMessage(`{"budget":{"mode":"advanced","recent_rounds":0,"current_turn_percent":0},"cache":{"previous_response_id":"auto","prompt_cache_key":"off","billing_mode":"payg","keepalive":"auto","override":{"profile":"mimo-hybrid"}}}`),
	})
	if err != nil {
		t.Fatalf("CreateConnection override: %v", err)
	}
	whole, err := sp.ScrollConnection(ctx, overrideConn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection whole override: %v", err)
	}
	if whole.Scroll == nil {
		t.Fatal("whole override scroll nil")
	}
	if whole.Scroll.Budget.Mode != "advanced" || whole.Scroll.Budget.RecentRounds == nil ||
		*whole.Scroll.Budget.RecentRounds != 0 ||
		whole.Scroll.Budget.CurrentTurnPercent == nil || *whole.Scroll.Budget.CurrentTurnPercent != 0 ||
		whole.Scroll.Cache.TTLSeconds != 0 || whole.Scroll.Cache.PreviousResponseID != "auto" ||
		whole.Scroll.Cache.PromptCacheKey != "off" ||
		whole.Scroll.Cache.BillingMode != "payg" || whole.Scroll.Cache.Keepalive != "auto" ||
		whole.Scroll.Cache.Override == nil || whole.Scroll.Cache.Override.Profile != "mimo-hybrid" {
		t.Fatalf("whole-block override = %+v", whole.Scroll)
	}

	// Clearing the profile override restores the shipped fallback.
	profileSnap, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get second: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, nil, []string{
		"scroll.connection.budget.recent_rounds",
		"scroll.connection.budget.current_turn_percent",
		"scroll.connection.cache.ttl_secs",
		"scroll.connection.cache.previous_response_id",
		"scroll.connection.cache.billing_mode",
		"scroll.connection.cache.keepalive",
		"scroll.connection.cache.override",
	}); err != nil {
		t.Fatalf("Profile.Patch clear scroll overrides: %v", err)
	}
	cleared, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection cleared: %v", err)
	}
	if cleared.Scroll == nil || cleared.Scroll.Budget.RecentRounds == nil ||
		*cleared.Scroll.Budget.RecentRounds != 4 || cleared.Scroll.Cache.TTLSeconds != 86400 ||
		cleared.Scroll.Cache.BillingMode != "payg" || cleared.Scroll.Cache.Keepalive != "auto" ||
		cleared.Scroll.Cache.Override != nil {
		t.Fatalf("cleared scroll fallback = %+v", cleared.Scroll)
	}
}

func TestInternalExplicitZeroScrollSettingsResolution(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "zero-scroll-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Zero Scroll Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"scroll.lore.transient_percent":                 0,
		"scroll.lore.append_percent":                    0,
		"scroll.lore.append_tokens":                     0,
		"scroll.recall.max_tokens":                      1200,
		"scroll.connection.budget.recent_rounds":        0,
		"scroll.connection.budget.current_turn_percent": 0,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch zero scroll: %v", err)
	}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if !snap.Scroll.Lore.Configured || snap.Scroll.Lore.TransientPercent != 0 ||
		snap.Scroll.Lore.AppendPercent != 0 || snap.Scroll.Lore.AppendTokens != 0 {
		t.Fatalf("explicit zero lore settings = %+v", snap.Scroll.Lore)
	}
	if snap.Scroll.RecallTokens != 1200 {
		t.Fatalf("recall tokens = %d", snap.Scroll.RecallTokens)
	}
	resolvedLore := scroll.ResolveLoreSettings(snap.Scroll.Lore)
	if resolvedLore.TransientPercent != 0 || resolvedLore.AppendPercent != 0 || resolvedLore.AppendTokens != 0 {
		t.Fatalf("ResolveLoreSettings rewrote explicit zeros: %+v", resolvedLore)
	}
	sc, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	if sc.Scroll == nil || sc.Scroll.Budget.RecentRounds == nil || *sc.Scroll.Budget.RecentRounds != 0 ||
		sc.Scroll.Budget.CurrentTurnPercent == nil || *sc.Scroll.Budget.CurrentTurnPercent != 0 {
		t.Fatalf("explicit zero connection budget = %+v", sc.Scroll)
	}
}

func TestInternalPromptPreviewPartyParity(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "parity-conn", 8192)

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Mira",
		Data: character.SheetData{
			Description: character.Entry{Spec: lore.Spec{Description: "MIRA DESCRIPTION"}},
			Personality: "MIRA PERSONALITY",
			Example:     "MIRA EXAMPLE",
		},
	})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"prompting.party.single":             "SINGLE {{party}}",
		"prompting.party.group":              "GROUP {{party}}",
		"prompting.party.post":               "SHORT POST",
		"prompting.party.post_piggyback":     "PIGGY POST",
		"prompting.party.example":            "PROFILE EXAMPLE",
		"prompting.party.member_info":        "PROFILE MEMBER INFO",
		"prompting.party.instruction_append": "PROFILE APPEND",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch party prompts: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Parity Chat", ConnectionID: conn.ID})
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
			Name: "Mira", CharacterID: sheet.ID,
			Enabled: internalBoolPtr(true), TriggerMode: party.TriggerModeNormal,
			Overrides: map[string]any{party.OverrideInstructionAppend: "MEMBER APPEND"},
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionGrouped,
	})
	if err != nil {
		t.Fatalf("Party.Put: %v", err)
	}
	memberScope := promptscopePartyScope(updated.Members[0].ID)
	preview, err := sp.ContextPreview(ctx, created.ID)
	if err != nil {
		t.Fatalf("ContextPreview: %v", err)
	}
	partyPayload, ok := preview.PartyPrompts[memberScope]
	if !ok {
		t.Fatalf("missing party preview %s: %v", memberScope, mapKeys(preview.PartyPrompts))
	}
	partyText := joinPreviewBlocks(partyPayload.Blocks)
	for _, want := range []string{
		"SINGLE {{party}}", "PROFILE APPEND", "MEMBER APPEND",
		"MIRA DESCRIPTION", "MIRA PERSONALITY", "PROFILE EXAMPLE", "Example of how Mira speaks and acts:\nMIRA EXAMPLE",
		"PROFILE MEMBER INFO", "PIGGY POST",
	} {
		if !strings.Contains(partyText, want) {
			t.Fatalf("party preview missing %q:\n%s", want, partyText)
		}
	}
	if strings.Contains(partyText, "SHORT POST") {
		t.Fatalf("piggyback preview used short post:\n%s", partyText)
	}
	// Grouped universe preview receives member info/example decoration too.
	universePayload, ok := preview.PartyPrompts["universe:party:group"]
	if !ok {
		t.Fatalf("missing grouped universe preview: %v", mapKeys(preview.PartyPrompts))
	}
	universeText := joinPreviewBlocks(universePayload.Blocks)
	for _, want := range []string{"MIRA DESCRIPTION", "MIRA PERSONALITY", "PROFILE MEMBER INFO"} {
		if !strings.Contains(universeText, want) {
			t.Fatalf("universe preview missing %q:\n%s", want, universeText)
		}
	}

	// Grouped response mode selects the group prompt variant in preview.
	updated, err = sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: updated.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			ID: updated.Members[0].ID, Name: "Mira", CharacterID: sheet.ID,
			Enabled: internalBoolPtr(true), TriggerMode: party.TriggerModeNormal,
			Overrides: map[string]any{party.OverrideInstructionAppend: "MEMBER APPEND"},
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseGrouped,
		UniverseReaction: party.UniverseReactionGrouped,
	})
	if err != nil {
		t.Fatalf("Party.Put grouped: %v", err)
	}
	groupedPreview, err := sp.ContextPreview(ctx, created.ID)
	if err != nil {
		t.Fatalf("ContextPreview grouped: %v", err)
	}
	groupPayload, ok := groupedPreview.PartyPrompts["party:group"]
	if !ok {
		t.Fatalf("missing grouped party preview: %v", mapKeys(groupedPreview.PartyPrompts))
	}
	groupText := joinPreviewBlocks(groupPayload.Blocks)
	if !strings.Contains(groupText, "GROUP {{party}}") || !strings.Contains(groupText, "PROFILE APPEND") ||
		!strings.Contains(groupText, "MEMBER APPEND") || !strings.Contains(groupText, "PIGGY POST") {
		t.Fatalf("grouped preview prompt layering:\n%s", groupText)
	}
}

func promptscopePartyScope(memberID string) string {
	return "party:" + memberID
}
