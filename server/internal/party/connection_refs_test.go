package party

import (
	"context"
	"reflect"
	"sort"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func sortedConnectionRefs(in []string) []string {
	out := append([]string(nil), in...)
	sort.Strings(out)
	return out
}

func TestConnectionRefsTxCollectsMemberAndOverrideConnectionIDs(t *testing.T) {
	env := newPartyEnv(t)
	env.conns["conn-a"] = true
	env.conns["conn-b"] = true
	env.conns["conn-c"] = true
	env.createChat("chat1")
	p := env.get("chat1")
	env.put("chat1", PutInput{
		ExpectedRevision: p.Revision,
		User:             UserInput{Name: "Alice"},
		Order:            OrderRoster,
		ResponseMode:     ResponseIndividual,
		UniverseReaction: UniverseReactionOff,
		Members: []MemberInput{
			{
				Name: "Bob", ConnectionID: "conn-a",
				Overrides: map[string]any{
					"response_connection_id":   "conn-b",
					"generation_connection_id": "conn-c",
				},
			},
			{
				Name: "Cara", ConnectionID: "conn-a",
				Overrides: map[string]any{"response_connection_id": "conn-b"},
			},
		},
	})
	// Give the user row stored connection/override values directly; user rows
	// normally carry none, but the scan includes them when present.
	env.withWrite("chat1", func(ctx context.Context, tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE party_member
			 SET connection_id = '  conn-user  ',
			     overrides_json = '{"response_connection_id":" conn-ov ","generation_connection_id":""}'
			 WHERE member_id = 'user'`)
		return err
	})

	var refs []string
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var err error
		refs, err = env.mgr.ConnectionRefsTx(ctx, tx)
		return err
	})
	want := []string{"conn-user", "conn-ov", "conn-a", "conn-b", "conn-c"}
	if !reflect.DeepEqual(sortedConnectionRefs(refs), sortedConnectionRefs(want)) {
		t.Fatalf("ConnectionRefsTx = %v, want set %v", refs, want)
	}
	seen := map[string]bool{}
	for _, ref := range refs {
		if seen[ref] {
			t.Fatalf("duplicate connection ref %q in %v", ref, refs)
		}
		seen[ref] = true
	}
}

func TestConnectionRefsTxTolerantMalformedAndEmpty(t *testing.T) {
	env := newPartyEnv(t)
	ctx := context.Background()
	env.createChat("chat1")

	var refs []string
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var err error
		refs, err = env.mgr.ConnectionRefsTx(ctx, tx)
		return err
	})
	if len(refs) != 0 {
		t.Fatalf("fresh chat refs = %v, want empty", refs)
	}

	env.withWrite("chat1", func(ctx context.Context, tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE party_member
			 SET connection_id = '   ',
			     overrides_json = '{"response_connection_id":123,"generation_connection_id":null}'
			 WHERE member_id = 'user'`)
		return err
	})
	env.withRead("chat1", func(ctx context.Context, tx storage.Tx) error {
		var err error
		refs, err = env.mgr.ConnectionRefsTx(ctx, tx)
		return err
	})
	if len(refs) != 0 {
		t.Fatalf("malformed/blank refs = %v, want empty", refs)
	}

	// Nil manager and nil transaction surfaces typed internal errors.
	var nilMgr *Manager
	if _, err := nilMgr.ConnectionRefsTx(ctx, nil); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("nil manager err = %v, want internal", err)
	}
	if _, err := env.mgr.ConnectionRefsTx(ctx, nil); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("nil tx err = %v, want internal", err)
	}
}
