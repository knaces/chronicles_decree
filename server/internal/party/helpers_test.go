package party

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

type partyEnv struct {
	t     *testing.T
	dir   string
	store *chat.Store
	bus   *notify.Bus
	mgr   *Manager
	now   time.Time

	chars         map[string]Character
	conns         map[string]bool
	personaID     string
	personaName   string
	personaErr    error
	personaFn     func(ctx context.Context) (string, string, error)
	resolveCharFn func(ctx context.Context, id string) (Character, error)
	connFn        func(ctx context.Context, id string) (bool, error)
	chatExistsFn  func(ctx context.Context, chatID string) error
}

func newPartyEnv(t *testing.T) *partyEnv {
	t.Helper()
	dir := t.TempDir()
	store := chat.NewStore(filepath.Join(dir, "chats"), chat.StoreOptions{})
	bus := notify.New()
	env := &partyEnv{
		t:     t,
		dir:   dir,
		store: store,
		bus:   bus,
		now:   time.UnixMilli(1_700_000_000_000),
		chars: map[string]Character{},
		conns: map[string]bool{},
	}
	hooks := Hooks{
		ChatExists: func(ctx context.Context, chatID string) error {
			if env.chatExistsFn != nil {
				return env.chatExistsFn(ctx, chatID)
			}
			return nil
		},
		ResolveCharacter: func(ctx context.Context, id string) (Character, error) {
			if env.resolveCharFn != nil {
				return env.resolveCharFn(ctx, id)
			}
			c, ok := env.chars[id]
			if !ok {
				return Character{}, apperr.NotFound("character not found")
			}
			return c, nil
		},
		ProfilePersona: func(ctx context.Context) (string, string, error) {
			if env.personaFn != nil {
				return env.personaFn(ctx)
			}
			return env.personaID, env.personaName, env.personaErr
		},
		ConnectionExists: func(ctx context.Context, id string) (bool, error) {
			if env.connFn != nil {
				return env.connFn(ctx, id)
			}
			return env.conns[id], nil
		},
	}
	env.mgr = NewManager(store, bus, func() time.Time { return env.now }, hooks)
	t.Cleanup(func() {
		_ = store.Close()
		bus.Close()
	})
	return env
}

func (e *partyEnv) advance(d time.Duration) {
	e.now = e.now.Add(d)
}

func (e *partyEnv) nowMs() int64 { return e.now.UnixMilli() }

func (e *partyEnv) createChat(chatID string) {
	e.t.Helper()
	e.createEmptyChatData(chatID)
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("acquire chat %q: %v", chatID, err)
	}
	defer sess.Release()
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		return e.mgr.InitTx(ctx, tx)
	}); err != nil {
		e.t.Fatalf("InitTx(%q): %v", chatID, err)
	}
}

func (e *partyEnv) createEmptyChatData(chatID string) {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("acquire chat %q: %v", chatID, err)
	}
	defer sess.Release()
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO chat_settings (id, created_at, updated_at) VALUES (1, 0, 0)`)
		return err
	}); err != nil {
		e.t.Fatalf("settings of %q: %v", chatID, err)
	}
}

func (e *partyEnv) withWrite(chatID string, fn func(ctx context.Context, tx storage.Tx) error) {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("acquire chat %q: %v", chatID, err)
	}
	defer sess.Release()
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		return fn(ctx, tx)
	}); err != nil {
		e.t.Fatalf("write chat %q: %v", chatID, err)
	}
}

func (e *partyEnv) withRead(chatID string, fn func(ctx context.Context, tx storage.Tx) error) {
	e.t.Helper()
	ctx := context.Background()
	sess, err := e.store.Acquire(ctx, chatID)
	if err != nil {
		e.t.Fatalf("acquire chat %q: %v", chatID, err)
	}
	defer sess.Release()
	if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		return fn(ctx, tx)
	}); err != nil {
		e.t.Fatalf("read chat %q: %v", chatID, err)
	}
}

func (e *partyEnv) get(chatID string) Party {
	e.t.Helper()
	p, err := e.mgr.Get(context.Background(), chatID)
	if err != nil {
		e.t.Fatalf("Get(%q): %v", chatID, err)
	}
	return p
}

func (e *partyEnv) put(chatID string, in PutInput) Party {
	e.t.Helper()
	p, err := e.mgr.Put(context.Background(), chatID, in)
	if err != nil {
		e.t.Fatalf("Put(%q): %v", chatID, err)
	}
	return p
}

func mustAppError(t *testing.T, err error, code apperr.Code) *apperr.Error {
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

func boolPtr(b bool) *bool { return &b }
func inputFromParty(p Party) PutInput {
	in := PutInput{
		ExpectedRevision: p.Revision,
		User:             UserInput{Name: p.User.Name, CharacterID: p.User.CharacterID},
		Fallback:         p.Fallback,
		Order:            p.Order,
		ResponseMode:     p.ResponseMode,
		UniverseReaction: p.UniverseReaction,
		Members:          make([]MemberInput, 0, len(p.Members)),
	}
	for _, m := range p.Members {
		in.Members = append(in.Members, MemberInput{
			ID:           m.ID,
			Name:         m.Name,
			CharacterID:  m.CharacterID,
			Enabled:      boolPtr(m.Enabled),
			Present:      boolPtr(m.Present),
			TriggerMode:  m.TriggerMode,
			Triggers:     vals.CloneSliceNonNil(m.Triggers),
			ConnectionID: m.ConnectionID,
			Overrides:    vals.CloneMapNonNil(m.Overrides),
		})
	}
	return in
}

func drainPartyChanges(ch <-chan notify.Event) []scroll.Change {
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

func assertNoChatFile(t *testing.T, store *chat.Store, chatID string) {
	t.Helper()
	path, err := store.Path(chatID)
	if err != nil {
		t.Fatalf("Path(%q): %v", chatID, err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("chat file %q exists after read/validation error (err=%v)", path, err)
	}
}

func mustJSONContainsAll(t *testing.T, v any, keys ...string) {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal %s: %v", raw, err)
	}
	for _, k := range keys {
		if _, ok := m[k]; !ok {
			t.Fatalf("JSON %s missing key %q", raw, k)
		}
	}
}

// heard is the story when its newest reply is text.
func heard(text string) lore.Context {
	return lore.Context{Chat: []lore.Turn{{Role: "assistant", Text: text}}}
}
