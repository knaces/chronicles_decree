package seed_test

import (
	"slices"
	"testing"

	"chronicles-decree/server/internal/quickreply"
)

const seedQuickRepliesFixture = `{"version": "1", "entries": [
  {"id": "advance", "name": "7L7_Advance", "text": "(OOC: Advance)", "scope": ["narrative"], "created_by": "System", "version": "1.0.0"},
  {"id": "topic", "name": "7L7_Topic", "text": "(OOC: Topic)", "scope": ["free-form"], "created_by": "System", "version": "1.0.0"}
]}`

func quickReplyStatuses(t *testing.T, e *testEnv) map[string]string {
	t.Helper()
	list, err := e.m.Provenance(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, p := range list {
		if p.Unit == "quick_replies" {
			out[p.Path] = p.Status
		}
	}
	return out
}

func TestNewProfileStartsWithQuickReplies(t *testing.T) {
	e := setupEnvWith(t, map[string]string{"quick_replies.jsonc": seedQuickRepliesFixture})
	qr := quickreply.New(e.db, fixedClock, quickreply.Hooks{})
	e.m.SetQuickReplies(qr)
	if _, err := e.m.ApplyMissing(e.ctx); err != nil {
		t.Fatal(err)
	}
	list, err := qr.List(e.ctx)
	if err != nil || len(list) != 2 || list[0].ID != "advance" || !slices.Equal(list[1].Scope, []string{"free-form"}) {
		t.Fatalf("new profile = %+v, %v", list, err)
	}

	if err := qr.Delete(e.ctx, "advance", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := qr.Update(e.ctx, "topic", 1, quickreply.Input{Name: "Topic", Text: "Mine"}); err != nil {
		t.Fatal(err)
	}
	if applied, err := e.m.ApplyMissing(e.ctx); err != nil || len(applied) != 0 {
		t.Fatalf("a deleted button came back: %v, %v", applied, err)
	}
	if got := quickReplyStatuses(t, e); got["quick_replies.advance"] != "missing" || got["quick_replies.topic"] != "edited" {
		t.Fatalf("statuses = %v", got)
	}
	if _, err := e.m.Reimport(e.ctx, nil, []string{"quick_replies.advance"}); err != nil {
		t.Fatal(err)
	}
	if got := quickReplyStatuses(t, e); got["quick_replies.advance"] != "seeded" || got["quick_replies.topic"] != "edited" {
		t.Fatalf("after restoring one = %v", got)
	}
	if _, err := e.m.Reimport(e.ctx, []string{"quick_replies"}, nil); err != nil {
		t.Fatal(err)
	}
	if got := quickReplyStatuses(t, e); got["quick_replies.topic"] != "seeded" {
		t.Fatalf("after restoring all = %v", got)
	}
}

func TestExistingProfileIsOnlyOfferedQuickReplies(t *testing.T) {
	e := setupEnvWith(t, map[string]string{"quick_replies.jsonc": seedQuickRepliesFixture})
	if _, err := e.m.ApplyMissing(e.ctx); err != nil { // before the app had any
		t.Fatal(err)
	}
	qr := quickreply.New(e.db, fixedClock, quickreply.Hooks{})
	e.m.SetQuickReplies(qr)
	if _, err := e.m.ApplyMissing(e.ctx); err != nil {
		t.Fatal(err)
	}
	if list, err := qr.List(e.ctx); err != nil || len(list) != 0 {
		t.Fatalf("existing profile got %+v, %v", list, err)
	}
	if got := quickReplyStatuses(t, e); got["quick_replies.advance"] != "missing" {
		t.Fatalf("statuses = %v", got)
	}
}
