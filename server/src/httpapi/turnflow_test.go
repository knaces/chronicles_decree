// D-169 S1 HTTP contracts: `start` (slot_start) only after the boundary row
// exists, and a commit that lands after a snapshot is replayed by seq instead
// of being lost.
package httpapi_test

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// syncEventPayload is the subset of a chat sync event this file asserts.
type syncEventPayload struct {
	AnchorID    int64  `json:"anchor_id"`
	Slot        string `json:"slot"`
	TurnID      string `json:"turn_id"`
	CommittedID int64  `json:"committed_id"`
}

// TestTurnFlowStartAfterBoundaryRow pins the write order the client seals on:
// current_turn_reset and slot_start for the main stage arrive only after the
// boundary row is committed, so a snapshot taken on `start` already holds it.
func TestTurnFlowStartAfterBoundaryRow(t *testing.T) {
	t.Parallel()

	release := make(chan struct{})
	var once sync.Once
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		once.Do(func() {})
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"reply\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	stream, err := http.Get(ts.URL + "/chats/1/sync/events?after=0&epoch=0")
	if err != nil {
		t.Fatalf("open sync stream: %v", err)
	}
	defer stream.Body.Close()
	events := bufio.NewReader(stream.Body)
	_, name, _ := readSSE(t, events)
	if name != "sync_snapshot" {
		t.Fatalf("first event = %q, want sync_snapshot", name)
	}

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply", `{"text":"hi"}`)
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusAccepted {
		t.Fatalf("reply status = %d, want 202", res.StatusCode)
	}

	var anchor int64
	var sawReset bool
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		_, name, data := readSSE(t, events)
		var payload syncEventPayload
		if err := json.Unmarshal([]byte(data), &payload); err != nil {
			t.Fatalf("decode %s: %v", name, err)
		}
		switch name {
		case "current_turn_reset":
			if payload.AnchorID == 0 {
				t.Fatalf("reset has no anchor: %s", data)
			}
			anchor = payload.AnchorID
			sawReset = true
			// The anchor row is already committed before the reset.
			if !turnExists(t, ts, anchor) {
				t.Fatalf("current_turn_reset preceded its boundary row %d", anchor)
			}
		case "slot_start":
			if payload.Slot != "main" {
				continue
			}
			if !sawReset {
				t.Fatal("slot_start arrived before current_turn_reset")
			}
			if !turnExists(t, ts, anchor) {
				t.Fatalf("slot_start preceded the boundary row %d", anchor)
			}
			// Snapshot on start: the boundary row is visible, no reply yet.
			snap := getSyncSnapshot(t, ts)
			if snap.CurrentTurn.AnchorID != anchor {
				t.Fatalf("snapshot anchor = %d, want %d", snap.CurrentTurn.AnchorID, anchor)
			}
			main := pinSlot(snap, "main")
			if main == nil || main.Committed != 0 || !main.Pending {
				t.Fatalf("snapshot main at start = %+v, want pending", main)
			}
			close(release)
			return
		}
	}
	t.Fatal("no slot_start observed")
}

// TestTurnFlowSnapshotConsistentAcrossCommit pins the cursor contract: a
// snapshot taken before a commit exposes a seq below the commit event, so the
// event stream replays the row instead of losing it.
func TestTurnFlowSnapshotConsistentAcrossCommit(t *testing.T) {
	t.Parallel()

	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"reply\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	stream, err := http.Get(ts.URL + "/chats/1/sync/events?after=0&epoch=0")
	if err != nil {
		t.Fatalf("open sync stream: %v", err)
	}
	defer stream.Body.Close()
	events := bufio.NewReader(stream.Body)
	snapID, name, data := readSSE(t, events)
	if name != "sync_snapshot" {
		t.Fatalf("first event = %q", name)
	}
	var snap pinSyncSnapshot
	if err := json.Unmarshal([]byte(data), &snap); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if len(snap.History) != 0 {
		t.Fatalf("fresh chat history = %+v", snap.History)
	}

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply", `{"text":"hi"}`)
	io.Copy(io.Discard, res.Body)
	res.Body.Close()

	var committedID int64
	last := snapID
	deadline := time.Now().Add(10 * time.Second)
	for committedID == 0 && time.Now().Before(deadline) {
		id, name, data := readSSE(t, events)
		if id <= last {
			t.Fatalf("non-monotonic event id: %d after %d", id, last)
		}
		last = id
		if name != "turn_committed" {
			continue
		}
		var payload syncEventPayload
		if err := json.Unmarshal([]byte(data), &payload); err != nil {
			t.Fatalf("decode turn_committed: %v", err)
		}
		if payload.Slot == "main" {
			committedID = payload.CommittedID
		}
	}
	if committedID == 0 {
		t.Fatal("no main commit observed")
	}
	// The commit is replayable: its seq is above the snapshot cursor.
	if last <= snapID {
		t.Fatalf("commit seq %d is not above the snapshot seq %d", last, snapID)
	}
	final := getSyncSnapshot(t, ts)
	if final.Seq < last {
		t.Fatalf("snapshot seq = %d, want at least the commit seq %d", final.Seq, last)
	}
	found := false
	for _, row := range final.History {
		if row.ID == committedID {
			found = true
		}
	}
	if !found {
		t.Fatalf("committed row %d missing from history: %+v", committedID, final.History)
	}
}

// getSyncSnapshot reads the snapshot after a commit.
func getSyncSnapshot(t *testing.T, ts *httptest.Server) pinSyncSnapshot {
	t.Helper()
	res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("sync status = %d", res.StatusCode)
	}
	var snap pinSyncSnapshot
	if err := json.NewDecoder(res.Body).Decode(&snap); err != nil {
		t.Fatalf("decode sync snapshot: %v", err)
	}
	return snap
}

// turnExists reports whether one chatlog id is already committed.
func turnExists(t *testing.T, ts *httptest.Server, id int64) bool {
	t.Helper()
	res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	defer res.Body.Close()
	var listed struct {
		Turns []struct {
			ID int64 `json:"id"`
		} `json:"turns"`
	}
	if err := json.NewDecoder(res.Body).Decode(&listed); err != nil {
		t.Fatalf("decode turns: %v", err)
	}
	for _, turn := range listed.Turns {
		if turn.ID == id {
			return true
		}
	}
	return false
}
