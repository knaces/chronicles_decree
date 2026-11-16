package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
)

func TestGreetingDraftCommit(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	groups, err := m.ListDraftGroups(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	if len(groups) != 1 || groups[0].GroupID != "greeting" || len(groups[0].Drafts) != 1 {
		t.Fatalf("greeting group = %+v", groups)
	}
	draft := groups[0].Drafts[0]
	if draft.Total < 2 || draft.CanRegenerate || !draft.Meta.System {
		t.Fatalf("greeting draft = %+v", draft)
	}

	if _, err := m.SelectDraftVariant(ctx, info.ID, draft.DraftKey, 1); err != nil {
		t.Fatalf("select greeting: %v", err)
	}
	edited, err := m.UpdateDraftVariant(ctx, info.ID, draft.DraftKey, 1, "edited greeting")
	if err != nil {
		t.Fatalf("edit greeting: %v", err)
	}
	if edited.Variants[1] != "edited greeting" {
		t.Fatalf("variant = %q", edited.Variants[1])
	}
	if err := m.CommitGroup(ctx, info.ID, draft.GroupID, true); err != nil {
		t.Fatalf("commit greeting: %v", err)
	}

	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 {
		t.Fatalf("turns = %+v", turns)
	}
	first := turns[0]
	if first.Role != "assistant" || first.Member != nil || first.Origin != "greeting" {
		t.Fatalf("greeting turn = %+v", first)
	}
	if first.Text != "edited greeting" || first.Meta.OwnerKind != "greeting" {
		t.Fatalf("greeting turn = %+v", first)
	}
	if groups, _ := m.ListDraftGroups(ctx, info.ID); len(groups) != 0 {
		t.Fatalf("greeting draft not cleared: %+v", groups)
	}

	member := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &member, "hello"); err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after prompt: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("greeting duplicated: %+v", turns)
	}
}

func TestGreetingDraftReseedsOnScenarioChange(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	if _, err := m.ListDraftGroups(ctx, info.ID); err != nil {
		t.Fatalf("seed greeting: %v", err)
	}
	pokemon := "pokemon"
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &pokemon}); err != nil {
		t.Fatalf("scenario switch: %v", err)
	}
	groups, err := m.ListDraftGroups(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	if len(groups) != 1 || len(groups[0].Drafts) != 1 {
		t.Fatalf("reseeded greeting = %+v", groups)
	}
	if groups[0].Drafts[0].Total != 3 || groups[0].Drafts[0].Index != 0 {
		t.Fatalf("reseeded greeting = %+v", groups[0].Drafts[0])
	}
}
