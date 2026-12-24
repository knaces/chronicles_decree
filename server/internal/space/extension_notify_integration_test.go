package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

func TestInternalSpaceExtensionNotifierAndEngineNoInvalidation(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "notify-conn", 8192)
	events, unsubscribe := sp.Notify.Subscribe(chat.TopicChanged)
	defer unsubscribe()

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Notify World",
		Data: universe.CardData{
			Scenarios: []universe.Scenario{{Name: "start", Greetings: []string{"Hi there"}}},
			Extensions: []universe.ExtensionDefinition{{
				UID: "demo.stats",
				Raw: json.RawMessage(`{
					"ext_uid":"demo.stats","name":"Demo",
					"namespaces":[{"name":"stats"}],
					"init":{"stats":{"hero":{"hp":10}}}
				}`),
			}},
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Notify Chat", UniverseID: card.ID, Scenario: "start", ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	// Init records write no extension change notification.
	assertNoTopicEvent(t, events, 40*time.Millisecond)

	state, err := sp.Chat.State(ctx, created.ID, 0)
	if err != nil || len(state.Rows) == 0 {
		t.Fatalf("Chat.State: %+v, %v", state, err)
	}
	if _, err := sp.Chat.Branch(ctx, created.ID, state.Rows[0].ID, "Notify Branch"); err != nil {
		t.Fatalf("Chat.Branch: %v", err)
	}
	// Branch clone copies extension records without notifications.
	assertNoTopicEvent(t, events, 40*time.Millisecond)

	// Engine entry and response chain for the scene scope.
	connSnap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	connSnap.Scroll.Cache.PreviousResponseID = "on"
	win := scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	key, err := scroll.ResolveEntryKey(win, snap, connSnap)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	p1, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil {
		t.Fatalf("initial Pull: %v", err)
	}
	if !previewHasExtensionValue(p1, `{"hp":10}`) {
		t.Fatalf("initial payload missing extension state hp 10: %v", blockTexts(p1.Blocks))
	}
	sp.Scroll.RecordResponse(key, "resp-ext")
	pCheck, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil {
		t.Fatalf("Pull after RecordResponse: %v", err)
	}
	if pCheck.PreviousResponseID != "resp-ext" {
		t.Fatalf("response chain not active: PreviousResponseID=%q", pCheck.PreviousResponseID)
	}

	meta := commands.RequestMeta{ChatID: created.ID, Context: commands.ContextComposer}
	if _, err := sp.Commands.Execute(ctx, "/store demo.stats stats hero get", meta); err != nil {
		t.Fatalf("/store get: %v", err)
	}
	assertNoTopicEvent(t, events, 30*time.Millisecond)

	if _, err := sp.Commands.Execute(ctx, `/store demo.stats stats hero set --rev 1 {"hp":22}`, meta); err != nil {
		t.Fatalf("/store set: %v", err)
	}
	setEvent := receiveTopicEvent(t, events, 2*time.Second)
	setChange, ok := setEvent.Payload.(scroll.Change)
	if !ok || setChange.Kind != scroll.ChangeExtension || setChange.ChatID != created.ID ||
		setChange.RefID != "demo.stats/stats/hero" {
		t.Fatalf("/store set event = %+v (payload %#v)", setEvent, setEvent.Payload)
	}
	time.Sleep(30 * time.Millisecond)

	p2, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil {
		t.Fatalf("Pull after extension set: %v", err)
	}
	if p2.Rebuilt || !p2.Cached || p2.PrefixHash != p1.PrefixHash || p2.PreviousResponseID != "resp-ext" {
		t.Fatalf("extension change invalidated entry: rebuilt=%v cached=%v prefix=%q/%q prev=%q",
			p2.Rebuilt, p2.Cached, p2.PrefixHash, p1.PrefixHash, p2.PreviousResponseID)
	}
	if !previewHasExtensionValue(p2, `{"hp":22}`) || previewHasExtensionValue(p2, `{"hp":10}`) {
		t.Fatalf("extension state not re-rendered on next pull: %v", blockTexts(p2.Blocks))
	}

	if _, err := sp.Commands.Execute(ctx, "/store demo.stats stats hero delete --rev 2", meta); err != nil {
		t.Fatalf("/store delete: %v", err)
	}
	deleteEvent := receiveTopicEvent(t, events, 2*time.Second)
	deleteChange, ok := deleteEvent.Payload.(scroll.Change)
	if !ok || deleteChange.Kind != scroll.ChangeExtension || deleteChange.ChatID != created.ID ||
		deleteChange.RefID != "demo.stats/stats/hero" {
		t.Fatalf("/store delete event = %+v (payload %#v)", deleteEvent, deleteEvent.Payload)
	}
}

func previewHasExtensionValue(p scroll.Payload, want string) bool {
	for _, block := range p.Blocks {
		if block.Source == scroll.SourceExtensionState && strings.Contains(block.Text, want) {
			return true
		}
	}
	return false
}

func blockTexts(blocks []scroll.Block) []string {
	out := make([]string, 0, len(blocks))
	for _, block := range blocks {
		out = append(out, string(block.Source)+": "+block.Text)
	}
	return out
}

func assertNoTopicEvent(t *testing.T, events <-chan Event, wait time.Duration) {
	t.Helper()
	deadline := time.After(wait)
	for {
		select {
		case ev, ok := <-events:
			if !ok {
				return
			}
			t.Fatalf("unexpected chat.changed event: %+v", ev)
		case <-deadline:
			return
		}
	}
}

func receiveTopicEvent(t *testing.T, events <-chan Event, timeout time.Duration) Event {
	t.Helper()
	select {
	case ev, ok := <-events:
		if !ok {
			t.Fatal("topic channel closed while waiting for event")
		}
		return ev
	case <-time.After(timeout):
		t.Fatal("timed out waiting for chat.changed event")
		return Event{}
	}
}
