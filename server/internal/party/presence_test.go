package party

import (
	"context"
	"reflect"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/scroll"
)

func TestApplyPresencePersistsEnteringSticky(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{Name: "Sticky", TriggerMode: TriggerModeSticky, Triggers: []string{"keyword:enter"}},
			{Name: "Normal", Triggers: []string{"probability:1"}},
		},
	})
	ctx := context.Background()
	sel, err := env.mgr.Select(ctx, "chat1", TriggerContext{Story: heard("please ENTER now")})
	if err != nil {
		t.Fatalf("Select: %v", err)
	}
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1", "2"}) {
		t.Fatalf("selected = %v, want [1 2]", got)
	}
	if !reflect.DeepEqual(sel.PresenceChanges, map[string]bool{"1": true}) {
		t.Fatalf("presence changes = %+v, want {1:true}", sel.PresenceChanges)
	}

	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	before := env.get("chat1")
	env.advance(time.Second)
	if err := env.mgr.ApplyPresence(ctx, "chat1", sel); err != nil {
		t.Fatalf("ApplyPresence: %v", err)
	}
	after := env.get("chat1")
	m := after.Members[0]
	if !m.Present || m.Revision != before.Members[0].Revision+1 ||
		m.UpdatedAt != env.nowMs() || after.Revision != before.Revision ||
		after.UpdatedAt != before.UpdatedAt {
		t.Fatalf("member after ApplyPresence = %+v (party %+v)", m, after)
	}
	if after.Members[1].Present || after.Members[1].Revision != before.Members[1].Revision {
		t.Fatalf("normal member presence changed: %+v", after.Members[1])
	}
	changes := drainPartyChanges(ch)
	if len(changes) != 1 || changes[0] != (scroll.Change{ChatID: "chat1", Kind: scroll.ChangePartyFlow}) {
		t.Fatalf("changes = %+v", changes)
	}

	// Present sticky member is now selected every turn regardless of triggers.
	sel2, err := env.mgr.Select(ctx, "chat1", TriggerContext{})
	if err != nil {
		t.Fatalf("Select after apply: %v", err)
	}
	if got := selectionIDs(sel2.Members); !reflect.DeepEqual(got, []string{"1", "2"}) {
		t.Fatalf("selected after apply = %v, want [1 2]", got)
	}
	if len(sel2.PresenceChanges) != 0 {
		t.Fatalf("present sticky reported presence change: %+v", sel2.PresenceChanges)
	}

	// Reapplying already-persisted presence is a no-op.
	env.advance(time.Second)
	if err := env.mgr.ApplyPresence(ctx, "chat1", sel); err != nil {
		t.Fatalf("ApplyPresence idempotent: %v", err)
	}
	if got := env.get("chat1"); !reflect.DeepEqual(got, after) {
		t.Fatalf("idempotent ApplyPresence mutated party: %+v", got)
	}
	if extra := drainPartyChanges(ch); len(extra) != 0 {
		t.Fatalf("idempotent ApplyPresence published: %+v", extra)
	}
}

func TestApplyPresenceValidationAndRollback(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{Name: "Alice", TriggerMode: TriggerModeSticky},
			{Name: "Bob", TriggerMode: TriggerModeSticky},
		},
	})
	ctx := context.Background()
	before := env.get("chat1")
	if err := env.mgr.ApplyPresence(ctx, "chat1", Selection{
		PresenceChanges: map[string]bool{"1": false},
	}); err != nil {
		t.Fatalf("ApplyPresence false entries: %v", err)
	}
	if got := env.get("chat1"); !reflect.DeepEqual(got, before) {
		t.Fatalf("false presence entries mutated party: %+v", got)
	}
	if err := env.mgr.ApplyPresence(ctx, "chat1", Selection{
		PresenceChanges: map[string]bool{UserMemberID: true},
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ApplyPresence user = %v, want validation", err)
	}
	// Unknown member rolls back the whole transaction (Bob stays absent).
	if err := env.mgr.ApplyPresence(ctx, "chat1", Selection{
		PresenceChanges: map[string]bool{"1": true, "999": true},
	}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ApplyPresence unknown = %v, want not found", err)
	}
	if got := env.get("chat1"); !reflect.DeepEqual(got, before) {
		t.Fatalf("failed ApplyPresence mutated party: %+v", got)
	}
}

func TestOffstageClearPersistsAndClearsNextSelection(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	p := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name: "Sticky", Present: boolPtr(true), TriggerMode: TriggerModeSticky,
			Triggers: []string{"keyword:enter"},
		}},
	})
	ctx := context.Background()
	sel, err := env.mgr.Select(ctx, "chat1", TriggerContext{})
	if err != nil || len(selectionIDs(sel.Members)) != 1 {
		t.Fatalf("present sticky should select: %+v, %v", sel, err)
	}
	// OFFSTAGE flow: compute cleared party then persist via SetPresent.
	updated, found := ApplyOffstage(p, "1")
	if !found || updated.Members[0].Present {
		t.Fatalf("ApplyOffstage = %+v, %v", updated, found)
	}
	if err := env.mgr.SetPresent(ctx, "chat1", "1", updated.Members[0].Present); err != nil {
		t.Fatalf("SetPresent false: %v", err)
	}
	stored := env.get("chat1")
	if stored.Members[0].Present {
		t.Fatal("OFFSTAGE clear did not persist Present=false")
	}
	sel, err = env.mgr.Select(ctx, "chat1", TriggerContext{})
	if err != nil {
		t.Fatalf("Select after OFFSTAGE: %v", err)
	}
	if len(sel.Members) != 0 || len(sel.PresenceChanges) != 0 {
		t.Fatalf("cleared sticky selected without trigger: %+v", sel)
	}
	// Trigger re-enters sticky presence and reports the change.
	sel, err = env.mgr.Select(ctx, "chat1", TriggerContext{Story: heard("enter")})
	if err != nil {
		t.Fatalf("Select re-enter: %v", err)
	}
	if got := selectionIDs(sel.Members); !reflect.DeepEqual(got, []string{"1"}) ||
		!reflect.DeepEqual(sel.PresenceChanges, map[string]bool{"1": true}) {
		t.Fatalf("re-enter selection = %+v", sel)
	}
}

func TestApplyPresenceExcludesDisabledAndUnresolvable(t *testing.T) {
	p := Party{
		Order: OrderRoster, ResponseMode: ResponseParallel, UniverseReaction: UniverseReactionOff,
		Members: []Member{
			{ID: "1", Enabled: false, TriggerMode: TriggerModeSticky, Triggers: []string{"probability:1"}},
			{ID: "2", Enabled: true, TriggerMode: TriggerModeSticky, Triggers: []string{"probability:1"}},
		},
	}
	sel := SelectParty(p, TriggerContext{Unresolvable: map[string]bool{"2": true}})
	if len(sel.Members) != 0 || len(sel.PresenceChanges) != 0 {
		t.Fatalf("disabled/unresolvable sticky selection = %+v", sel)
	}
}
