package party

import (
	"context"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/scroll"
)

func runPublishCallback(t *testing.T, env *partyEnv, chatID string, op func() error) {
	t.Helper()
	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	done := make(chan error, 1)
	go func() {
		select {
		case ev, ok := <-ch:
			if !ok {
				done <- errors.New("notification channel closed")
				return
			}
			if _, ok := ev.Payload.(scroll.Change); !ok {
				done <- errors.New("unexpected notification payload")
				return
			}
			if _, err := env.mgr.Get(context.Background(), chatID); err != nil {
				done <- err
				return
			}
			done <- nil
		case <-time.After(2 * time.Second):
			done <- errors.New("timed out waiting for notification")
		}
	}()
	if err := op(); err != nil {
		t.Fatalf("operation: %v", err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("subscriber callback Get: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("subscriber callback deadlocked calling party Get during publish")
	}
}

func TestPublishReleasesChatSessionBeforeNotify(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	ctx := context.Background()
	p := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name: "Alice", TriggerMode: TriggerModeSticky,
			Toggles: map[string]bool{"alert": false},
		}},
	})
	runPublishCallback(t, env, "chat1", func() error {
		_, err := env.mgr.Put(ctx, "chat1", PutInput{
			ExpectedRevision: p.Revision,
			User:             UserInput{Name: "User2"},
			Order:            OrderRoster,
			ResponseMode:     ResponseIndividual,
			UniverseReaction: UniverseReactionOff,
			Members:          []MemberInput{{ID: "1", Name: "Alice", TriggerMode: TriggerModeSticky}},
		})
		return err
	})
	runPublishCallback(t, env, "chat1", func() error {
		return env.mgr.SetPresent(ctx, "chat1", "1", true)
	})
	runPublishCallback(t, env, "chat1", func() error {
		return env.mgr.RecordLastSpoke(ctx, "chat1", "1", 3)
	})
	runPublishCallback(t, env, "chat1", func() error {
		return env.mgr.SetToggleState(ctx, "chat1", "1", "alert", true)
	})
	env.put("chat1", PutInput{
		ExpectedRevision: env.get("chat1").Revision,
		User:             UserInput{Name: "User2"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			ID: "1", Name: "Alice", Present: boolPtr(false),
			TriggerMode: TriggerModeSticky, Triggers: []string{"keyword:go"},
		}},
	})
	sel, err := env.mgr.Select(ctx, "chat1", TriggerContext{LatestReply: "go"})
	if err != nil {
		t.Fatalf("Select: %v", err)
	}
	runPublishCallback(t, env, "chat1", func() error {
		return env.mgr.ApplyPresence(ctx, "chat1", sel)
	})
}

func TestPutNotifySuccessValidationConflict(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	ctx := context.Background()
	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	valid := PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members:          []MemberInput{{Name: "Alice"}},
	}
	p := env.put("chat1", valid)
	changes := drainPartyChanges(ch)
	if len(changes) != 1 || changes[0] != (scroll.Change{ChatID: "chat1", Kind: scroll.ChangeParty}) {
		t.Fatalf("success changes = %+v", changes)
	}

	// Validation error: no mutation, no publish.
	bad := inputFromParty(p)
	bad.Members[0].Triggers = []string{"turn:bad:2"}
	if _, err := env.mgr.Put(ctx, "chat1", bad); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("validation Put = %v, want validation", err)
	}
	if got := drainPartyChanges(ch); len(got) != 0 {
		t.Fatalf("validation Put published: %+v", got)
	}

	// Revision conflict (expected_revision 0 on existing): no mutation, no publish.
	conflict := inputFromParty(p)
	conflict.ExpectedRevision = 0
	if _, err := env.mgr.Put(ctx, "chat1", conflict); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("conflict Put = %v, want conflict", err)
	}
	if got := drainPartyChanges(ch); len(got) != 0 {
		t.Fatalf("conflict Put published: %+v", got)
	}
	if got := env.get("chat1"); got.Revision != p.Revision {
		t.Fatalf("failed Puts changed revision: %+v", got)
	}
}
