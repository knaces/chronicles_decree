package chat

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

type chatEnv struct {
	t       *testing.T
	dir     string
	profile *storage.DB
	store   *Store
	bus     *notify.Bus
	clock   *testClock
	mgr     *Manager

	universes      map[string]UniverseInfo
	connections    map[string]bool
	promptbooks    map[string]bool
	profileEntries map[string]map[string][2]string
}

func newChatEnv(t *testing.T) *chatEnv {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	profileDB, err := storage.Open(ctx, filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	clock := newTestClock()
	store := NewStore(filepath.Join(dir, "chats"), StoreOptions{IdleTTL: time.Hour, Clock: clock.Now})
	bus := notify.New()
	env := &chatEnv{
		t:              t,
		dir:            dir,
		profile:        profileDB,
		store:          store,
		bus:            bus,
		clock:          clock,
		universes:      map[string]UniverseInfo{},
		connections:    map[string]bool{},
		promptbooks:    map[string]bool{},
		profileEntries: map[string]map[string][2]string{},
	}
	hooks := Hooks{
		ResolveUniverse: func(ctx context.Context, id string) (UniverseInfo, error) {
			info, ok := env.universes[id]
			if !ok {
				return UniverseInfo{}, apperr.NotFound("universe not found")
			}
			return info, nil
		},
		ConnectionExists: func(ctx context.Context, id string) (bool, error) {
			return env.connections[id], nil
		},
		PromptbookExists: func(ctx context.Context, id string) (bool, error) {
			return env.promptbooks[id], nil
		},
		ResolveProfileLoreEntry: func(ctx context.Context, bookID, entryID string) (string, string, bool, error) {
			entries := env.profileEntries[bookID]
			if entries == nil {
				return "", "", false, nil
			}
			val, ok := entries[entryID]
			if !ok {
				return "", "", false, nil
			}
			return val[0], val[1], true, nil
		},
	}
	env.mgr = NewManager(profileDB, store, bus, clock.Now, Options{Hooks: hooks})
	t.Cleanup(func() {
		_ = env.mgr.Close()
		_ = env.store.Close()
		_ = profileDB.Close()
		bus.Close()
	})
	return env
}

// commitVariants commits one primary reply holding texts in order, the last one
// selected.
func (e *chatEnv) commitVariants(chatID string, position int64, texts ...string) Row {
	e.t.Helper()
	ctx := context.Background()
	if _, err := e.mgr.ReserveStage(ctx, chatID, "main", position); err != nil {
		e.t.Fatalf("ReserveStage: %v", err)
	}
	last := len(texts) - 1
	row, ok, err := e.mgr.CommitStage(ctx, chatID, "main", StageCommitInput{
		Text: texts[last], Meta: RowMeta{Phase: "reply"},
		PriorVariants: map[string][]string{"main": texts[:last]},
	})
	if err != nil || !ok {
		e.t.Fatalf("CommitStage = %v, %v", ok, err)
	}
	return row
}

func (e *chatEnv) nowMs() int64 { return e.clock.Now().UnixMilli() }

func (e *chatEnv) addUniverse(id, display string, scenarios ...UniverseScenario) {
	e.universes[id] = UniverseInfo{DisplayName: display, Scenarios: scenarios}
}

func (e *chatEnv) createChat(in CreateInput) Chat {
	e.t.Helper()
	c, err := e.mgr.Create(context.Background(), in)
	if err != nil {
		e.t.Fatalf("Create(%+v): %v", in, err)
	}
	return c
}

func (e *chatEnv) state(chatID string, limit int) ChatState {
	e.t.Helper()
	st, err := e.mgr.State(context.Background(), chatID, limit)
	if err != nil {
		e.t.Fatalf("State(%q): %v", chatID, err)
	}
	return st
}

func (e *chatEnv) appendRow(chatID string, in RowInput) Row {
	e.t.Helper()
	r, err := e.mgr.AppendRow(context.Background(), chatID, in)
	if err != nil {
		e.t.Fatalf("AppendRow(%q, %+v): %v", chatID, in, err)
	}
	return r
}

func (e *chatEnv) rows(chatID string) []Row {
	e.t.Helper()
	st := e.state(chatID, 200)
	return st.Rows
}

func (e *chatEnv) subscribeChanges() (<-chan notify.Event, func()) {
	return e.bus.Subscribe(TopicChanged)
}

func drainChanges(ch <-chan notify.Event) []scroll.Change {
	var out []scroll.Change
	for {
		select {
		case ev, ok := <-ch:
			if !ok {
				return out
			}
			if chg, ok := ev.Payload.(scroll.Change); ok {
				out = append(out, chg)
			}
		default:
			return out
		}
	}
}

func (e *chatEnv) seedRowCompression(chatID, rowID, summary, compressed, model string, leaseExpires int64) {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("Acquire %q: %v", chatID, err)
	}
	defer sess.Release()
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE chat_row SET summary = ?, compressed_text = ?, compressed_at = ?, compressed_model = ?
			 WHERE id = ?`,
			summary, compressed, e.nowMs(), model, rowID); err != nil {
			return err
		}
		if leaseExpires > 0 {
			if _, err := tx.Exec(ctx,
				`INSERT INTO compression_lease (turn_id, owner, token, granted_at, expires_at)
				 VALUES (?, 'owner', 'token', ?, ?)
				 ON CONFLICT(turn_id) DO UPDATE SET expires_at = excluded.expires_at`,
				rowID, e.nowMs(), leaseExpires); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		e.t.Fatalf("seed compression: %v", err)
	}
}

func (e *chatEnv) chatRowInDB(chatID, rowID string) Row {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("Acquire %q: %v", chatID, err)
	}
	defer sess.Release()
	var out Row
	if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		var gerr error
		out, gerr = e.mgr.getRowTx(ctx, tx, rowID)
		return gerr
	}); err != nil {
		e.t.Fatalf("read row %q: %v", rowID, err)
	}
	return out
}

func (e *chatEnv) leaseExists(chatID, rowID string) bool {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("Acquire %q: %v", chatID, err)
	}
	defer sess.Release()
	var count int
	if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM compression_lease WHERE turn_id = ?`, rowID).Scan(&count)
	}); err != nil {
		e.t.Fatalf("lease count: %v", err)
	}
	return count > 0
}

func (e *chatEnv) directRowEdit(chatID, rowID, text string, bumpRevision bool) {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("Acquire %q: %v", chatID, err)
	}
	defer sess.Release()
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		if bumpRevision {
			_, err := tx.Exec(ctx, `UPDATE chat_row SET text = ?, revision = revision + 1 WHERE id = ?`, text, rowID)
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE chat_row SET text = ? WHERE id = ?`, text, rowID)
		return err
	}); err != nil {
		e.t.Fatalf("direct row edit: %v", err)
	}
}

func (e *chatEnv) chatFiles() []string {
	e.t.Helper()
	entries, err := os.ReadDir(filepath.Join(e.dir, "chats"))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		e.t.Fatalf("read chats dir: %v", err)
	}
	var names []string
	for _, ent := range entries {
		if strings.HasPrefix(ent.Name(), "Chat_") && strings.HasSuffix(ent.Name(), ".db") {
			names = append(names, ent.Name())
		}
	}
	return names
}

func mustAppErr(t *testing.T, err error, code apperr.Code) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("error = nil, want %s", code)
	}
	ae, ok := apperr.From(err)
	if !ok || ae.Code != code {
		t.Fatalf("error = %v, want apperr %s", err, code)
	}
	return ae
}

func decodeRawMap(t *testing.T, raw json.RawMessage) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal %s: %v", string(raw), err)
	}
	return m
}

func settingsInt(t *testing.T, s Settings, key string) int {
	t.Helper()
	v, ok := s.Values[key]
	if !ok {
		t.Fatalf("settings missing %q: %v", key, s.Values)
	}
	f, ok := v.(float64)
	if !ok {
		t.Fatalf("settings %q = %#v, want number", key, v)
	}
	return int(f)
}

func settingsStrings(t *testing.T, s Settings, key string) []string {
	t.Helper()
	v, ok := s.Values[key]
	if !ok {
		t.Fatalf("settings missing %q: %v", key, s.Values)
	}
	arr, ok := v.([]any)
	if !ok {
		t.Fatalf("settings %q = %#v, want array", key, v)
	}
	out := make([]string, len(arr))
	for i, x := range arr {
		str, ok := x.(string)
		if !ok {
			t.Fatalf("settings %q[%d] = %#v, want string", key, i, x)
		}
		out[i] = str
	}
	return out
}

type recordingRunner struct {
	mu   sync.Mutex
	reqs []StageRunRequest
	fn   func(ctx context.Context, req StageRunRequest) error
}

func (r *recordingRunner) RunStages(ctx context.Context, req StageRunRequest) error {
	r.mu.Lock()
	r.reqs = append(r.reqs, req)
	fn := r.fn
	r.mu.Unlock()
	if fn != nil {
		return fn(ctx, req)
	}
	return nil
}

func (r *recordingRunner) requests() []StageRunRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]StageRunRequest(nil), r.reqs...)
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("condition not satisfied before timeout")
}
