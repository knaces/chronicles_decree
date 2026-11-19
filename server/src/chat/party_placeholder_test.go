package chat_test

import (
	"context"
	"strconv"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
)

// observingTransport records draft state at selected provider calls, so a
// test can inspect the reserved party/universe slots mid-generation.
type observingTransport struct {
	inner  *queueTransport
	onCall func(call int)
	calls  int
}

func (o *observingTransport) Stream(ctx context.Context, rc api.ResolvedConnection, secret string,
	msgs []api.Message, opts api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	o.calls++
	if o.onCall != nil {
		o.onCall(o.calls)
	}
	return o.inner.Stream(ctx, rc, secret, msgs, opts, onDelta)
}

func draftsAt(t *testing.T, m *chat.Manager, chatID int64) []chat.DraftState {
	t.Helper()
	groups, err := m.ListDraftGroups(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	var out []chat.DraftState
	for _, g := range groups {
		out = append(out, g.Drafts...)
	}
	return out
}

func bySlot(drafts []chat.DraftState, slot string) (chat.DraftState, bool) {
	for _, d := range drafts {
		if d.Slot == slot {
			return d, true
		}
	}
	return chat.DraftState{}, false
}

// TestPartyPlaceholdersReserveSlots pins that ordered pending drafts exist
// before each party/universe call starts and are filled or dropped afterwards.
func TestPartyPlaceholdersReserveSlots(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	ids := addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()

	snapshots := map[int][]chat.DraftState{}
	tr := &observingTransport{
		inner: &queueTransport{replies: []string{"Main one.", "Mira one.", "Jax one.", "Universe one."}},
		onCall: func(call int) {
			snapshots[call] = draftsAt(t, m, chatID)
		},
	}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "prompt one", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	// Call 1 is the main reply; call 2 is the first party member. Both party
	// placeholders already exist and the main draft is real.
	main, ok := bySlot(snapshots[2], "main")
	if !ok || main.Pending || main.Total != 1 {
		t.Fatalf("main draft at party start = %+v", main)
	}
	miraSlot := "party:" + strconv.FormatInt(ids[0], 10)
	jaxSlot := "party:" + strconv.FormatInt(ids[1], 10)
	mira, ok := bySlot(snapshots[2], miraSlot)
	if !ok || !mira.Pending || mira.Total != 0 {
		t.Fatalf("mira placeholder = %+v", mira)
	}
	jax, ok := bySlot(snapshots[2], jaxSlot)
	if !ok || !jax.Pending || jax.Total != 0 {
		t.Fatalf("jax placeholder = %+v", jax)
	}
	if mira.Position >= jax.Position {
		t.Fatalf("placeholder order = %v then %v", mira.Position, jax.Position)
	}
	// Call 4 is the grouped universe reaction; its placeholder is pending.
	universe, ok := bySlot(snapshots[4], "universe:1")
	if !ok || !universe.Pending || universe.Total != 0 {
		t.Fatalf("universe placeholder = %+v", universe)
	}
	if universe.Position <= jax.Position {
		t.Fatalf("universe placeholder position %v after %v", universe.Position, jax.Position)
	}

	// After the turn every slot is a real draft.
	final := draftsAt(t, m, chatID)
	for _, slot := range []string{miraSlot, jaxSlot, "universe:1"} {
		d, ok := bySlot(final, slot)
		if !ok || d.Pending || d.Total != 1 {
			t.Fatalf("%s after reply = %+v", slot, d)
		}
	}
}

// TestPartyGroupedDropsUnmatchedPlaceholder pins that a grouped response that
// omits a member leaves no empty reserved row behind.
func TestPartyGroupedDropsUnmatchedPlaceholder(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	ids := addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	tr := &queueTransport{replies: []string{
		"Main one.",
		`<turn character="Mira">Mira one.</turn>`,
	}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "prompt one", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	drafts := draftsAt(t, m, chatID)
	mira, ok := bySlot(drafts, "party:"+strconv.FormatInt(ids[0], 10))
	if !ok || mira.Pending || mira.Total != 1 {
		t.Fatalf("mira draft = %+v", mira)
	}
	if jax, ok := bySlot(drafts, "party:"+strconv.FormatInt(ids[1], 10)); ok {
		t.Fatalf("unmatched placeholder survived: %+v", jax)
	}
}
