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

func TestSetPresent(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members:          []MemberInput{{Name: "Alice"}},
	})
	ctx := context.Background()
	if err := env.mgr.SetPresent(ctx, "chat1", UserMemberID, false); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SetPresent user false = %v, want validation", err)
	}
	if err := env.mgr.SetPresent(ctx, "chat1", UserMemberID, true); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SetPresent user true = %v, want validation", err)
	}
	if err := env.mgr.SetPresent(ctx, "chat1", "999", true); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("SetPresent unknown = %v, want not found", err)
	}

	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	before := env.get("chat1")
	env.advance(time.Second)
	if err := env.mgr.SetPresent(ctx, "chat1", "1", true); err != nil {
		t.Fatalf("SetPresent true: %v", err)
	}
	after := env.get("chat1")
	m := after.Members[0]
	if !m.Present || m.Revision != before.Members[0].Revision+1 || m.UpdatedAt != env.nowMs() {
		t.Fatalf("member after SetPresent = %+v", m)
	}
	changes := drainPartyChanges(ch)
	if len(changes) != 1 || changes[0] != (scroll.Change{ChatID: "chat1", Kind: scroll.ChangePartyFlow}) {
		t.Fatalf("changes = %+v", changes)
	}

	// Setting the current value is an idempotent no-op.
	if err := env.mgr.SetPresent(ctx, "chat1", "1", true); err != nil {
		t.Fatalf("SetPresent idempotent: %v", err)
	}
	if got := env.get("chat1"); !reflect.DeepEqual(got, after) {
		t.Fatalf("idempotent SetPresent mutated party: %+v", got)
	}
	if extra := drainPartyChanges(ch); len(extra) != 0 {
		t.Fatalf("idempotent SetPresent published changes: %+v", extra)
	}
}

func TestApplyOffstageAndIsOffstageOutput(t *testing.T) {
	cases := map[string]bool{
		"OFFSTAGE":      true,
		"  offstage \n": true,
		"OffStage":      true,
		"not OFFSTAGE":  false,
		"OFFSTAGE!":     false,
		"":              false,
		"OFF STAGE":     false,
	}
	for in, want := range cases {
		if got := IsOffstageOutput(in); got != want {
			t.Fatalf("IsOffstageOutput(%q) = %v, want %v", in, got, want)
		}
	}

	env := newPartyEnv(t)
	env.conns["conn"] = true
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name:      "Alice",
			Present:   boolPtr(true),
			Triggers:  []string{"probability:1"},
			Overrides: map[string]any{"response_connection_id": "conn"},
		}},
	})
	p := env.get("chat1")
	before := clonePartyDeep(p)
	updated, found := ApplyOffstage(p, "1")
	if !found {
		t.Fatal("ApplyOffstage found = false")
	}
	if updated.Members[0].Present {
		t.Fatal("ApplyOffstage did not clear Present")
	}
	if !reflect.DeepEqual(p, before) || !p.Members[0].Present {
		t.Fatalf("ApplyOffstage mutated original party: %+v", p)
	}
	updated.Members[0].Triggers[0] = "changed"
	updated.Members[0].Overrides["response_connection_id"] = "changed"
	if !reflect.DeepEqual(p, before) {
		t.Fatalf("ApplyOffstage result shares collections with input")
	}

	if _, ok := ApplyOffstage(p, "missing"); ok {
		t.Fatal("ApplyOffstage found unknown member")
	}
	if _, ok := ApplyOffstage(p, UserMemberID); ok {
		t.Fatal("ApplyOffstage found user row")
	}
	cp, ok := ApplyOffstage(p, "missing")
	if ok || !reflect.DeepEqual(cp, p) {
		t.Fatalf("ApplyOffstage missing changed party: %+v", cp)
	}
}
