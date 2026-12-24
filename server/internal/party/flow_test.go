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
		ResponseMode:     ResponseIndividual,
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

func TestRecordLastSpoke(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members:          []MemberInput{{Name: "Alice"}},
	})
	ctx := context.Background()
	if err := env.mgr.RecordLastSpoke(ctx, "chat1", "1", -1); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative turn = %v, want validation", err)
	}
	if err := env.mgr.RecordLastSpoke(ctx, "chat1", UserMemberID, 1); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("user turn = %v, want validation", err)
	}
	if err := env.mgr.RecordLastSpoke(ctx, "chat1", "999", 1); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown member = %v, want not found", err)
	}

	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	before := env.get("chat1")
	env.advance(time.Second)
	if err := env.mgr.RecordLastSpoke(ctx, "chat1", "1", 7); err != nil {
		t.Fatalf("RecordLastSpoke: %v", err)
	}
	after := env.get("chat1")
	if after.Members[0].LastSpokeTurn != 7 ||
		after.Members[0].Revision != before.Members[0].Revision+1 ||
		after.Members[0].UpdatedAt != env.nowMs() {
		t.Fatalf("member after RecordLastSpoke = %+v", after.Members[0])
	}
	changes := drainPartyChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangePartyFlow || changes[0].ChatID != "chat1" {
		t.Fatalf("changes = %+v", changes)
	}

	// Recording the same turn is a no-op (no revision/updated_at bump/publish).
	env.advance(time.Second)
	if err := env.mgr.RecordLastSpoke(ctx, "chat1", "1", 7); err != nil {
		t.Fatalf("RecordLastSpoke same turn: %v", err)
	}
	if got := env.get("chat1"); !reflect.DeepEqual(got, after) {
		t.Fatalf("same-turn RecordLastSpoke mutated party: %+v", got)
	}
	if extra := drainPartyChanges(ch); len(extra) != 0 {
		t.Fatalf("same-turn RecordLastSpoke published: %+v", extra)
	}
}

func TestSetToggleState(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name:        "Alice",
			Toggles:     map[string]bool{"alert": false, "other": false},
			ToggleState: map[string]any{"other": true},
		}},
	})
	ctx := context.Background()
	if err := env.mgr.SetToggleState(ctx, "chat1", "999", "alert", true); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown member = %v, want not found", err)
	}
	if err := env.mgr.SetToggleState(ctx, "chat1", UserMemberID, "alert", true); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("user toggle = %v, want validation", err)
	}
	if err := env.mgr.SetToggleState(ctx, "chat1", "1", " ", true); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank toggle = %v, want validation", err)
	}
	if err := env.mgr.SetToggleState(ctx, "chat1", "1", "undeclared", true); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("undeclared toggle = %v, want validation", err)
	}

	ch, unsub := env.bus.Subscribe(chat.TopicChanged)
	defer unsub()
	before := env.get("chat1")
	env.advance(time.Second)
	if err := env.mgr.SetToggleState(ctx, "chat1", "1", "alert", true); err != nil {
		t.Fatalf("SetToggleState: %v", err)
	}
	after := env.get("chat1")
	m := after.Members[0]
	wantState := map[string]any{"alert": true, "other": true}
	if !reflect.DeepEqual(m.ToggleState, wantState) ||
		!reflect.DeepEqual(m.Toggles, map[string]bool{"alert": false, "other": false}) ||
		m.Revision != before.Members[0].Revision+1 || m.UpdatedAt != env.nowMs() {
		t.Fatalf("member after SetToggleState = %+v", m)
	}
	changes := drainPartyChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangePartyFlow {
		t.Fatalf("changes = %+v", changes)
	}

	// Setting the same stored bool is a no-op (no revision/updated_at/publish).
	env.advance(time.Second)
	if err := env.mgr.SetToggleState(ctx, "chat1", "1", "alert", true); err != nil {
		t.Fatalf("SetToggleState same bool: %v", err)
	}
	if got := env.get("chat1"); !reflect.DeepEqual(got, after) {
		t.Fatalf("same-bool SetToggleState mutated party: %+v", got)
	}
	if extra := drainPartyChanges(ch); len(extra) != 0 {
		t.Fatalf("same-bool SetToggleState published: %+v", extra)
	}

	if err := env.mgr.SetToggleState(ctx, "chat1", "1", "alert", false); err != nil {
		t.Fatalf("SetToggleState false: %v", err)
	}
	if got := env.get("chat1").Members[0].ToggleState["alert"]; got != false {
		t.Fatalf("alert state = %v, want false", got)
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
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name:        "Alice",
			Present:     boolPtr(true),
			Triggers:    []string{"always"},
			Toggles:     map[string]bool{"alert": false},
			ToggleState: map[string]any{"alert": true},
			Overrides:   map[string]any{"response_connection_id": "conn"},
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
	if got := updated.Members[0].ToggleState["alert"]; got != true {
		t.Fatalf("ApplyOffstage cleared toggle state: %v", got)
	}
	if !reflect.DeepEqual(p, before) || !p.Members[0].Present {
		t.Fatalf("ApplyOffstage mutated original party: %+v", p)
	}
	updated.Members[0].Triggers[0] = "changed"
	updated.Members[0].Toggles["alert"] = true
	updated.Members[0].ToggleState["alert"] = false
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
