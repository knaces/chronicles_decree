package httpapi_test

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/src/httpapi"
)

type pinSyncSlot struct {
	Key        string `json:"key"`
	Committed  int64  `json:"committed"`
	Pending    bool   `json:"pending"`
	Candidates []struct {
		Text string `json:"text"`
	} `json:"candidates"`
}

type pinSyncSnapshot struct {
	Epoch   json.RawMessage `json:"epoch"`
	Seq     int64           `json:"seq"`
	History []struct {
		ID int64 `json:"id"`
	} `json:"history"`
	CurrentTurn struct {
		AnchorID int64         `json:"anchor_id"`
		Slots    []pinSyncSlot `json:"slots"`
	} `json:"current_turn"`
}

// pinChatServer creates a real HTTP surface with one chat and a test provider.
func pinChatServer(t *testing.T, provider *httptest.Server) *httptest.Server {
	t.Helper()
	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"`+provider.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create api: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"test","api_id":1,"config":{"model":"test-model","params":{"chat":{"stream":true}}}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create connection: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","connection_id":1}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	return ts
}

// TestSyncSnapshotMidStream pins reload during generation: the sync
// snapshot must carry the committed prompt and the in-flight candidate text.
func TestSyncSnapshotMidStream(t *testing.T) {
	t.Parallel()

	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		once.Do(func() { close(started) })
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	req, err := http.NewRequest(http.MethodPost, ts.URL+"/chats/1/reply?stream=1", strings.NewReader(`{"text":"hi"}`))
	if err != nil {
		t.Fatalf("new reply request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("reply request: %v", err)
	}
	defer res.Body.Close()
	var releaseOnce sync.Once
	releaseProvider := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseProvider()

	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider stream did not start")
	}
	reader := bufio.NewReader(res.Body)
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("read reply stream: %v", err)
		}
		if strings.HasPrefix(line, "event: delta") {
			break
		}
	}

	syncRes := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", "")
	if syncRes.StatusCode != http.StatusOK {
		syncRes.Body.Close()
		t.Fatalf("sync status = %d, want 200 during an active stream", syncRes.StatusCode)
	}
	var snap pinSyncSnapshot
	if err := json.NewDecoder(syncRes.Body).Decode(&snap); err != nil {
		syncRes.Body.Close()
		t.Fatalf("decode sync snapshot: %v", err)
	}
	syncRes.Body.Close()
	if len(snap.Epoch) == 0 {
		t.Fatal("snapshot has no epoch")
	}
	if snap.CurrentTurn.AnchorID == 0 {
		t.Fatalf("snapshot has no current-turn anchor: %+v", snap.CurrentTurn)
	}
	main := pinSlot(snap, "main")
	if main == nil {
		t.Fatalf("snapshot has no main slot: %+v", snap.CurrentTurn.Slots)
	}
	if main.Committed != 0 || !main.Pending {
		t.Fatalf("mid-stream main slot is not pending: %+v", main)
	}
	if len(main.Candidates) == 0 || !strings.Contains(main.Candidates[0].Text, "Hel") {
		t.Fatalf("mid-stream candidate text missing: %+v", main.Candidates)
	}
}

// TestSyncSnapshotSeparatesCurrentTurn pins history/current placement: the
// committed last turn stays addressable as the current turn, and its
// committed ids are stable in history.
func TestSyncSnapshotSeparatesCurrentTurn(t *testing.T) {
	t.Parallel()

	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"reply\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply?stream=1", `{"text":"hi"}`)
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("reply status = %d", res.StatusCode)
	}
	turns := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	var listed struct {
		Turns []struct {
			ID   int64  `json:"id"`
			Role string `json:"role"`
			Text string `json:"text"`
		} `json:"turns"`
	}
	if err := json.NewDecoder(turns.Body).Decode(&listed); err != nil {
		turns.Body.Close()
		t.Fatalf("decode turns: %v", err)
	}
	turns.Body.Close()
	var userID, replyID int64
	for _, turn := range listed.Turns {
		switch {
		case turn.Role == "user":
			userID = turn.ID
		case turn.Role == "assistant" && turn.Text == "reply":
			replyID = turn.ID
		}
	}
	if userID == 0 || replyID == 0 {
		t.Fatalf("missing committed turns: %+v", listed.Turns)
	}

	syncRes := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", "")
	if syncRes.StatusCode != http.StatusOK {
		syncRes.Body.Close()
		t.Fatalf("sync status = %d, want 200", syncRes.StatusCode)
	}
	var snap pinSyncSnapshot
	if err := json.NewDecoder(syncRes.Body).Decode(&snap); err != nil {
		syncRes.Body.Close()
		t.Fatalf("decode sync snapshot: %v", err)
	}
	syncRes.Body.Close()
	if snap.CurrentTurn.AnchorID != userID {
		t.Fatalf("current-turn anchor = %d, want newest prompt %d", snap.CurrentTurn.AnchorID, userID)
	}
	main := pinSlot(snap, "main")
	if main == nil {
		t.Fatalf("snapshot has no main slot: %+v", snap.CurrentTurn.Slots)
	}
	if main.Committed != replyID {
		t.Fatalf("main slot committed id = %d, want %d", main.Committed, replyID)
	}
	seen := map[int64]bool{}
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Committed == 0 {
			continue
		}
		if seen[slot.Committed] {
			t.Fatalf("committed turn %d appears in more than one current slot", slot.Committed)
		}
		seen[slot.Committed] = true
	}
	if !seen[replyID] {
		t.Fatalf("current slots do not reference committed reply %d", replyID)
	}
}

// TestSyncEventsSSE pins the live chat stream: monotonic ids, a TMP turn id
// during streaming, and the DB id after turn_committed.
func TestSyncEventsSSE(t *testing.T) {
	t.Parallel()

	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		once.Do(func() { close(started) })
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	req, err := http.NewRequest(http.MethodPost, ts.URL+"/chats/1/reply?stream=1", strings.NewReader(`{"text":"hi"}`))
	if err != nil {
		t.Fatalf("new reply request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("reply request: %v", err)
	}
	defer res.Body.Close()
	var releaseOnce sync.Once
	releaseProvider := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseProvider()

	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider stream did not start")
	}
	reader := bufio.NewReader(res.Body)
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("read reply stream: %v", err)
		}
		if strings.HasPrefix(line, "event: delta") {
			break
		}
	}

	stream, err := http.Get(ts.URL + "/chats/1/sync/events?after=0&epoch=0")
	if err != nil {
		t.Fatalf("open sync stream: %v", err)
	}
	defer stream.Body.Close()
	if stream.StatusCode != http.StatusOK {
		t.Fatalf("sync stream status = %d", stream.StatusCode)
	}
	events := bufio.NewReader(stream.Body)
	snapID, snapEvent, snapData := readSSE(t, events)
	if snapEvent != "sync_snapshot" {
		t.Fatalf("first event = %q, want sync_snapshot", snapEvent)
	}
	var snap pinSyncSnapshot
	if err := json.Unmarshal([]byte(snapData), &snap); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if snapID != snap.Seq {
		t.Fatalf("snapshot id = %d, payload seq = %d", snapID, snap.Seq)
	}

	releaseProvider()
	last := snapID
	var deltaSeen, commitSeen bool
	var tmpID, dbID string
	for (!deltaSeen || !commitSeen) && last < 100000 {
		id, name, data := readSSE(t, events)
		if id <= last {
			t.Fatalf("non-monotonic event id: %d after %d", id, last)
		}
		last = id
		var payload struct {
			TurnID string `json:"turn_id"`
			TmpID  string `json:"tmp_id"`
			Slot   string `json:"slot"`
		}
		if err := json.Unmarshal([]byte(data), &payload); err != nil {
			t.Fatalf("decode %s: %v", name, err)
		}
		switch name {
		case "stream_delta":
			if payload.Slot == "main" && strings.HasPrefix(payload.TurnID, "TMP_") {
				tmpID = payload.TurnID
				deltaSeen = true
			}
		case "turn_committed":
			if payload.Slot == "main" {
				if payload.TmpID != tmpID {
					t.Fatalf("turn_committed tmp = %q, want %q", payload.TmpID, tmpID)
				}
				if _, err := strconv.ParseInt(payload.TurnID, 10, 64); err != nil {
					t.Fatalf("turn_committed id = %q", payload.TurnID)
				}
				dbID = payload.TurnID
				commitSeen = true
			}
		}
	}
	if !deltaSeen || !commitSeen || dbID == "" {
		t.Fatalf("missing events: delta=%v commit=%v db=%q", deltaSeen, commitSeen, dbID)
	}
}

// TestSyncCapabilitiesAndHealth pins the capability handshake and the cheap
// epoch/seq check.
func TestSyncCapabilitiesAndHealth(t *testing.T) {
	t.Parallel()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"reply\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	caps := doJSON(t, http.MethodGet, ts.URL+"/capabilities", "")
	var capBody struct {
		ChatSync int `json:"chat_sync"`
	}
	if err := json.NewDecoder(caps.Body).Decode(&capBody); err != nil {
		caps.Body.Close()
		t.Fatalf("decode capabilities: %v", err)
	}
	caps.Body.Close()
	if capBody.ChatSync != 1 {
		t.Fatalf("capabilities = %+v", capBody)
	}

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply?stream=1", `{"text":"hi"}`)
	io.Copy(io.Discard, res.Body)
	res.Body.Close()

	syncRes := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", "")
	var snap pinSyncSnapshot
	if err := json.NewDecoder(syncRes.Body).Decode(&snap); err != nil {
		syncRes.Body.Close()
		t.Fatalf("decode sync: %v", err)
	}
	syncRes.Body.Close()

	checkURL := ts.URL + "/chats/1/sync/check?epoch=" + strconv.FormatInt(snap.Seq, 10) + "&seq=0"
	_ = checkURL
	var epoch int64
	if err := json.Unmarshal(snap.Epoch, &epoch); err != nil {
		t.Fatalf("decode epoch: %v", err)
	}
	check := doJSON(t, http.MethodGet,
		ts.URL+"/chats/1/sync/check?epoch="+strconv.FormatInt(epoch, 10)+"&seq="+strconv.FormatInt(snap.Seq, 10), "")
	var health struct {
		Healthy bool `json:"healthy"`
	}
	if err := json.NewDecoder(check.Body).Decode(&health); err != nil {
		check.Body.Close()
		t.Fatalf("decode health: %v", err)
	}
	check.Body.Close()
	if !health.Healthy {
		t.Fatal("matching epoch/seq reported unhealthy")
	}
	check = doJSON(t, http.MethodGet,
		ts.URL+"/chats/1/sync/check?epoch="+strconv.FormatInt(epoch+1, 10)+"&seq="+strconv.FormatInt(snap.Seq, 10), "")
	if err := json.NewDecoder(check.Body).Decode(&health); err != nil {
		check.Body.Close()
		t.Fatalf("decode stale health: %v", err)
	}
	check.Body.Close()
	if health.Healthy {
		t.Fatal("stale epoch reported healthy")
	}
}

// TestSyncSSESnapshotOnReconnect pins the stream's reconnect fallback: an
// old cursor and an epoch mismatch both open with a fresh snapshot.
func TestSyncSSESnapshotOnReconnect(t *testing.T) {
	t.Parallel()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"reply\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply?stream=1", `{"text":"hi"}`)
	io.Copy(io.Discard, res.Body)
	res.Body.Close()

	syncRes := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", "")
	var snap pinSyncSnapshot
	if err := json.NewDecoder(syncRes.Body).Decode(&snap); err != nil {
		syncRes.Body.Close()
		t.Fatalf("decode sync: %v", err)
	}
	syncRes.Body.Close()
	var epoch int64
	if err := json.Unmarshal(snap.Epoch, &epoch); err != nil {
		t.Fatalf("decode epoch: %v", err)
	}

	urls := []string{
		ts.URL + "/chats/1/sync/events?after=0&epoch=" + strconv.FormatInt(epoch, 10),
		ts.URL + "/chats/1/sync/events?after=" + strconv.FormatInt(snap.Seq, 10) +
			"&epoch=" + strconv.FormatInt(epoch+1, 10),
	}
	for _, url := range urls {
		stream, err := http.Get(url)
		if err != nil {
			t.Fatalf("open sync stream: %v", err)
		}
		if stream.StatusCode != http.StatusOK {
			stream.Body.Close()
			t.Fatalf("sync stream status = %d", stream.StatusCode)
		}
		_, name, _ := readSSE(t, bufio.NewReader(stream.Body))
		stream.Body.Close()
		if name != "sync_snapshot" {
			t.Fatalf("reconnect event = %q, want sync_snapshot (%s)", name, url)
		}
	}
}

// readSSE reads one SSE frame and returns its id, event name, and data.
func readSSE(t *testing.T, r *bufio.Reader) (int64, string, string) {
	t.Helper()
	var id int64
	name := ""
	data := ""
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("read sse: %v", err)
		}
		line = strings.TrimRight(line, "\r\n")
		switch {
		case strings.HasPrefix(line, "id: "):
			v, err := strconv.ParseInt(strings.TrimPrefix(line, "id: "), 10, 64)
			if err != nil {
				t.Fatalf("bad sse id %q", line)
			}
			id = v
		case strings.HasPrefix(line, "event: "):
			name = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case line == "":
			return id, name, data
		}
	}
}

func pinSlot(snap pinSyncSnapshot, key string) *pinSyncSlot {
	for i := range snap.CurrentTurn.Slots {
		if snap.CurrentTurn.Slots[i].Key == key {
			return &snap.CurrentTurn.Slots[i]
		}
	}
	return nil
}
