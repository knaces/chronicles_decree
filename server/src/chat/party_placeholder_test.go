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

func slotsAt(t *testing.T, m *chat.Manager, chatID int64) []chat.SyncSlot {
	t.Helper()
	snap, err := m.SyncSnapshot(context.Background(), chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	return snap.CurrentTurn.Slots
}

func bySlot(slots []chat.SyncSlot, key string) (chat.SyncSlot, bool) {
	for _, slot := range slots {
		if slot.Key == key {
			return slot, true
		}
	}
	return chat.SyncSlot{}, false
}

// TestPartyPlaceholdersReserveSlots pins that ordered pending slots exist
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

	snapshots := map[int][]chat.SyncSlot{}
	tr := &observingTransport{
		inner: &queueTransport{replies: []string{"Main one.", "Mira one.", "Jax one.", "Universe one."}},
		onCall: func(call int) {
			snapshots[call] = slotsAt(t, m, chatID)
		},
	}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "prompt one", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	// Call 1 is the main reply; call 2 is the first party member. Both party
	// slots already exist and the main slot is committed.
	main, ok := bySlot(snapshots[2], "main")
	if !ok || main.Pending || main.Committed == 0 || len(main.Candidates) != 1 {
		t.Fatalf("main slot at party start = %+v", main)
	}
	miraSlot := "party:" + strconv.FormatInt(ids[0], 10)
	jaxSlot := "party:" + strconv.FormatInt(ids[1], 10)
	mira, ok := bySlot(snapshots[2], miraSlot)
	if !ok || !mira.Pending || mira.Committed != 0 || len(mira.Candidates) != 0 {
		t.Fatalf("mira placeholder = %+v", mira)
	}
	jax, ok := bySlot(snapshots[2], jaxSlot)
	if !ok || !jax.Pending || jax.Committed != 0 || len(jax.Candidates) != 0 {
		t.Fatalf("jax placeholder = %+v", jax)
	}
	if mira.Reserved >= jax.Reserved {
		t.Fatalf("placeholder order = %v then %v", mira.Reserved, jax.Reserved)
	}
	// Call 4 is the grouped universe reaction; its slot is pending.
	universe, ok := bySlot(snapshots[4], "universe:1")
	if !ok || !universe.Pending || universe.Committed != 0 || len(universe.Candidates) != 0 {
		t.Fatalf("universe placeholder = %+v", universe)
	}
	if universe.Reserved <= jax.Reserved {
		t.Fatalf("universe placeholder position %v after %v", universe.Reserved, jax.Reserved)
	}

	// After the turn every slot is a committed row with candidate text.
	final := slotsAt(t, m, chatID)
	for _, slot := range []string{miraSlot, jaxSlot, "universe:1"} {
		d, ok := bySlot(final, slot)
		if !ok || d.Pending || d.Committed == 0 || len(d.Candidates) != 1 {
			t.Fatalf("%s after reply = %+v", slot, d)
		}
	}
}

// TestPartyGroupedDropsUnmatchedPlaceholder pins that a grouped response that
// omits a member leaves no empty reserved slot behind.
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
	slots := slotsAt(t, m, chatID)
	mira, ok := bySlot(slots, "party:"+strconv.FormatInt(ids[0], 10))
	if !ok || mira.Pending || mira.Committed == 0 || len(mira.Candidates) != 1 {
		t.Fatalf("mira slot = %+v", mira)
	}
	if jax, ok := bySlot(slots, "party:"+strconv.FormatInt(ids[1], 10)); ok {
		t.Fatalf("unmatched placeholder survived: %+v", jax)
	}
	if group, ok := bySlot(slots, "party:group"); ok {
		t.Fatalf("group stream slot survived: %+v", group)
	}
}
