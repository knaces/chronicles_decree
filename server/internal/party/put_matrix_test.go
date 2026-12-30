package party

import (
	"context"
	"reflect"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestPutOmissionMatrixTable(t *testing.T) {
	env := newPartyEnv(t)
	env.chars["c1"] = Character{ID: "c1", Name: "Char One"}
	env.conns["conn1"] = true
	env.createChat("chat1")
	ctx := context.Background()
	scaffold := func(p Party, members []MemberInput) PutInput {
		return PutInput{
			ExpectedRevision: p.Revision,
			User:             UserInput{Name: p.User.Name, CharacterID: p.User.CharacterID},
			Order:            OrderRoster,
			ResponseMode:     ResponseParallel,
			UniverseReaction: UniverseReactionOff,
			Members:          members,
		}
	}
	env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name: "Alice", CharacterID: "c1", Enabled: boolPtr(false), Present: boolPtr(true),
			TriggerMode: TriggerModeSticky, Triggers: []string{"keyword:hi"},

			ConnectionID: "conn1",
			Overrides:    map[string]any{"instruction_append": "be brief"},
		}},
	})

	cases := []struct {
		name  string
		build func(p Party) PutInput
		check func(t *testing.T, before, after Party)
	}{
		{
			name: "nil pointer/slice/map preserve flow state; scalars replace; empty trigger mode resets normal",
			build: func(p Party) PutInput {
				return scaffold(p, []MemberInput{{ID: "1", Name: "Alice", CharacterID: "", ConnectionID: ""}})
			},
			check: func(t *testing.T, before, after Party) {
				m := after.Members[0]
				if m.TriggerMode != TriggerModeNormal || m.Enabled || !m.Present ||
					!reflect.DeepEqual(m.Triggers, []string{"keyword:hi"}) ||
					!reflect.DeepEqual(m.Overrides, map[string]any{"instruction_append": "be brief"}) ||
					m.ConnectionID != "" || m.CharacterID != "" || m.Name != "Alice" ||
					m.Revision != before.Members[0].Revision+1 {
					t.Fatalf("member after nil omission = %+v", m)
				}
			},
		},
		{
			name: "non-nil empty clears slices maps and pointers",
			build: func(p Party) PutInput {
				return scaffold(p, []MemberInput{{
					ID: "1", Name: "Alice", Enabled: boolPtr(true), Present: boolPtr(false),
					Triggers:     []string{},
					ConnectionID: "", Overrides: map[string]any{},
				}})
			},
			check: func(t *testing.T, before, after Party) {
				m := after.Members[0]
				if !m.Enabled || m.Present || m.Triggers == nil || len(m.Triggers) != 0 ||
					m.Overrides == nil || len(m.Overrides) != 0 {
					t.Fatalf("member after non-nil empty = %+v", m)
				}
			},
		},
		{
			name: "empty member name resolves from character display name",
			build: func(p Party) PutInput {
				return scaffold(p, []MemberInput{{ID: "1", Name: "", CharacterID: "c1", TriggerMode: "normal"}})
			},
			check: func(t *testing.T, before, after Party) {
				m := after.Members[0]
				if m.Name != "Char One" || m.CharacterID != "c1" {
					t.Fatalf("member char fallback = %+v", m)
				}
			},
		},
		{
			name: "explicit name with empty character clears character",
			build: func(p Party) PutInput {
				return scaffold(p, []MemberInput{{ID: "1", Name: "Zed", CharacterID: ""}})
			},
			check: func(t *testing.T, before, after Party) {
				m := after.Members[0]
				if m.Name != "Zed" || m.CharacterID != "" {
					t.Fatalf("member scalar clear = %+v", m)
				}
			},
		},
		{
			name: "user empty name resolves from character display name",
			build: func(p Party) PutInput {
				in := inputFromParty(p)
				in.User = UserInput{Name: "", CharacterID: "c1"}
				return in
			},
			check: func(t *testing.T, before, after Party) {
				if after.User != (User{Name: "Char One", CharacterID: "c1"}) {
					t.Fatalf("user fallback = %+v", after.User)
				}
				if len(after.Members) != 1 || after.Members[0].Name != "Zed" {
					t.Fatalf("user replace touched members: %+v", after.Members)
				}
			},
		},
		{
			name: "user empty replace clears name and character",
			build: func(p Party) PutInput {
				in := inputFromParty(p)
				in.User = UserInput{}
				return in
			},
			check: func(t *testing.T, before, after Party) {
				if after.User != (User{}) {
					t.Fatalf("user clear = %+v", after.User)
				}
			},
		},
		{
			name: "new empty id allocates next non-recycling id with documented defaults",
			build: func(p Party) PutInput {
				in := inputFromParty(p)
				in.Members = append(in.Members, MemberInput{Name: "New"})
				return in
			},
			check: func(t *testing.T, before, after Party) {
				if len(after.Members) != 2 || after.Members[1].ID != "2" {
					t.Fatalf("new member allocation = %+v", after.Members)
				}
				m := after.Members[1]
				if m.Name != "New" || !m.Enabled || m.Present || m.TriggerMode != TriggerModeNormal ||
					!reflect.DeepEqual(m.Triggers, []string{"turn:universe:1", "keyword:{{self}}"}) || m.WordOrder != "any_word" ||
					m.ConnectionID != "" ||
					m.Overrides == nil || len(m.Overrides) != 0 || m.Revision != 1 ||
					m.CreatedAt != env.nowMs() || m.UpdatedAt != env.nowMs() {
					t.Fatalf("new member defaults = %+v", m)
				}
			},
		},
		{
			name: "omitted or nil members clears NPC roster",
			build: func(p Party) PutInput {
				in := inputFromParty(p)
				in.Members = nil
				return in
			},
			check: func(t *testing.T, before, after Party) {
				if after.Members == nil || len(after.Members) != 0 {
					t.Fatalf("members after clear = %#v", after.Members)
				}
			},
		},
	}

	cur := env.get("chat1")
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env.advance(time.Second)
			before := cur
			in := tc.build(before)
			in.ExpectedRevision = before.Revision
			after, err := env.mgr.Put(ctx, "chat1", in)
			if err != nil {
				t.Fatalf("Put: %v", err)
			}
			if after.Revision != before.Revision+1 {
				t.Fatalf("revision = %d, want %d", after.Revision, before.Revision+1)
			}
			tc.check(t, before, after)
			if got := env.get("chat1"); !reflect.DeepEqual(got, after) {
				t.Fatalf("stored party differs from Put result: %+v vs %+v", got, after)
			}
			cur = after
		})
	}

	// expected_revision 0 on an existing party is a conflict carrying current.
	conflictIn := inputFromParty(cur)
	conflictIn.ExpectedRevision = 0
	_, err := env.mgr.Put(ctx, "chat1", conflictIn)
	ae := mustAppError(t, err, apperr.CodeConflict)
	detail, ok := ae.Details["current"].(Party)
	if !ok || !reflect.DeepEqual(detail, cur) {
		t.Fatalf("expected_revision 0 conflict = %+v, want current %+v", ae.Details["current"], cur)
	}
}

func TestPutRequiredFieldValidationTable(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	ctx := context.Background()
	p := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members:          []MemberInput{{Name: "Alice"}},
	})
	cases := []struct {
		name   string
		mutate func(*PutInput)
	}{
		{"empty order", func(in *PutInput) { in.Order = "" }},
		{"invalid order", func(in *PutInput) { in.Order = "bogus" }},
		{"empty response mode", func(in *PutInput) { in.ResponseMode = "" }},
		{"invalid response mode", func(in *PutInput) { in.ResponseMode = "bogus" }},
		{"empty universe reaction", func(in *PutInput) { in.UniverseReaction = "" }},
		{"invalid universe reaction", func(in *PutInput) { in.UniverseReaction = "bogus" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := inputFromParty(p)
			tc.mutate(&in)
			if _, err := env.mgr.Put(ctx, "chat1", in); !apperr.Is(err, apperr.CodeValidation) {
				t.Fatalf("Put err = %v, want validation", err)
			}
			if got := env.get("chat1"); !reflect.DeepEqual(got, p) {
				t.Fatalf("invalid Put mutated party: %+v", got)
			}
		})
	}
}

func TestMemberOverridesInstructionAppend(t *testing.T) {
	env := newPartyEnv(t)
	env.conns["conn1"] = true
	env.createChat("chat1")
	ctx := context.Background()
	p := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name: "Alice",
			Overrides: map[string]any{
				OverrideInstructionAppend:      "  stay in character  ",
				OverrideResponseConnectionID:   "conn1",
				OverrideGenerationConnectionID: "  conn1  ",
			},
		}},
	})
	m := p.Members[0]
	if got := m.Overrides[OverrideInstructionAppend]; got != "stay in character" {
		t.Fatalf("instruction_append = %#v, want trimmed", got)
	}
	if got := m.Overrides[OverrideResponseConnectionID]; got != "conn1" {
		t.Fatalf("response_connection_id = %#v", got)
	}
	if got := m.Overrides[OverrideGenerationConnectionID]; got != "conn1" {
		t.Fatalf("generation_connection_id = %#v", got)
	}

	// Empty instruction_append is allowed and stays stored as "".
	in := inputFromParty(p)
	in.Members[0].Overrides = map[string]any{OverrideInstructionAppend: "   "}
	p2 := env.put("chat1", in)
	if got, ok := p2.Members[0].Overrides[OverrideInstructionAppend]; !ok || got != "" {
		t.Fatalf("empty instruction_append = %#v (present=%v), want stored empty string", got, ok)
	}

	// Non-string instruction_append rejects.
	in = inputFromParty(p2)
	in.Members[0].Overrides = map[string]any{OverrideInstructionAppend: 3}
	if _, err := env.mgr.Put(ctx, "chat1", in); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("non-string instruction_append = %v, want validation", err)
	}
}

func TestPutTriggerValidationTable(t *testing.T) {
	env := newPartyEnv(t)
	env.createChat("chat1")
	ctx := context.Background()
	p := env.put("chat1", PutInput{
		ExpectedRevision: 1,
		User:             UserInput{Name: "User"},
		Order:            OrderRoster,
		ResponseMode:     ResponseParallel,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{{
			Name:     "Alice",
			Triggers: []string{"probability:1"},
		}},
	})
	invalidTokens := []string{
		"keyword:", "keyword:  ", "keyword: , ", "keyword:sword,",
		"turn:", "turn:universe", "turn:universe:0", "turn:universe:-1",
		"turn:universe:x", "turn:bad:2", "turn:universe:2:3",
		"probability:", "probability:nope", "probability:1.1",
		"probability:-0.1", "probability:NaN", "probability:Inf",
		"toggle:", "toggle:alert", "bogus:x", "always", "angry",
	}
	for _, token := range invalidTokens {
		in := inputFromParty(p)
		in.Members[0].Triggers = []string{token}
		if _, err := env.mgr.Put(ctx, "chat1", in); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("invalid trigger %q err = %v, want validation", token, err)
		}
		if got := env.get("chat1"); !reflect.DeepEqual(got, p) {
			t.Fatalf("invalid trigger %q mutated party", token)
		}
	}

	validTokens := []string{
		"probability:1", "keyword:sword, magic", "turn:universe:2", "turn:round:1",
		"turn:any:3", "probability:0.5", "probability:0", "keyword:{{self}}",
	}
	cur := p
	for _, token := range validTokens {
		in := inputFromParty(cur)
		in.Members[0].Triggers = []string{token}
		next, err := env.mgr.Put(ctx, "chat1", in)
		if err != nil {
			t.Fatalf("valid trigger %q err = %v", token, err)
		}
		if len(next.Members[0].Triggers) != 1 || next.Members[0].Triggers[0] != token {
			t.Fatalf("stored trigger = %#v, want %q", next.Members[0].Triggers, token)
		}
		cur = next
	}

}
