package chat_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

func ignoreEvent(chat.ReplyEvent) error { return nil }

// newGreetingStack builds a session with an active scenario and greeting.
func newGreetingStack(t *testing.T) (*chat.Manager, *fakeScroll, *storage.Manager, int64) {
	t.Helper()
	m, fs, store := newStack(t)
	ctx := context.Background()
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "https://provider.test/v1", API: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Name: "test", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "test-model"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
		ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	return m, fs, store, info.ID
}

// TestConcurrentFirstPromptsSingleGreeting pins the greeting guard under
// parallel appends: exactly one greeting is materialized.
func TestConcurrentFirstPromptsSingleGreeting(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newGreetingStack(t)
	ctx := context.Background()

	const prompts = 20
	var wg sync.WaitGroup
	errs := make(chan error, prompts)
	for i := 0; i < prompts; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			member := int64(0)
			_, err := m.AppendTurn(ctx, chatID, "user", &member, fmt.Sprintf("prompt-%d", n))
			if err != nil {
				errs <- err
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("AppendTurn: %v", err)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	greetings, users := 0, 0
	for _, turn := range turns {
		if turn.Role == "assistant" && turn.Member == nil && turn.Text == "greet one" {
			greetings++
		}
		if turn.Role == "user" {
			users++
		}
	}
	if greetings != 1 {
		t.Fatalf("greetings = %d, want exactly 1", greetings)
	}
	if users != prompts {
		t.Fatalf("user turns = %d, want %d", users, prompts)
	}
	if turns[0].Text != "greet one" {
		t.Fatalf("greeting is not first: %+v", turns[0])
	}
}

// TestSwipeCommitAppendsOnce pins the transactional commit: the first
// commit appends one turn, a repeated commit is a no-op.
func TestSwipeCommitAppendsOnce(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"reply"}}, fakeSecrets{})
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
	}}

	if err := m.Reply(ctx, chatID, "hi", ignoreEvent); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.Regenerate(ctx, chatID, ignoreEvent); err != nil {
		t.Fatalf("Regenerate: %v", err)
	}
	if err := m.CommitSwipe(ctx, chatID); err != nil {
		t.Fatalf("CommitSwipe: %v", err)
	}
	if err := m.CommitSwipe(ctx, chatID); err != nil {
		t.Fatalf("second CommitSwipe: %v", err)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("turns = %d, want user + one committed reply: %+v", len(turns), turns)
	}
	if turns[0].Role != "user" || turns[1].Role != "assistant" {
		t.Fatalf("turn roles = %+v", turns)
	}
}

// TestSettingsPatchAtomic pins all-or-nothing settings writes: a later
// invalid section must not leave earlier keys applied.
func TestSettingsPatchAtomic(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	// Invalid scenario + a would-be toggle write: nothing lands.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Scenario:     strPtr("missing"),
		Instructions: map[string]bool{"core_rules": false},
	}); err == nil {
		t.Fatal("invalid scenario accepted")
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("GetUniverseSettings: %v", err)
	}
	if _, ok := settings[chat.SettingToggles]; ok {
		t.Fatalf("toggle write leaked despite validation failure: %+v", settings)
	}

	// Valid scenario + invalid image connection: the scenario must not
	// be persisted either.
	bad := int64(9999)
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Scenario: strPtr("pokemon"),
		Image:    &chat.ImageSettingsPatch{ImageConnectionID: &bad},
	}); err == nil {
		t.Fatal("invalid image connection accepted")
	}
	settings, err = store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("GetUniverseSettings: %v", err)
	}
	if settings[chat.SettingScenario] == "pokemon" {
		t.Fatalf("scenario leaked despite validation failure: %+v", settings)
	}
}

// TestRecoverInterruptedImages pins startup recovery for orphaned rows.
func TestRecoverInterruptedImages(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	queued, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 1000, Status: "queued", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage queued: %v", err)
	}
	generating, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 2000, Status: "generating", Origin: "auto",
	})
	if err != nil {
		t.Fatalf("CreateImage generating: %v", err)
	}
	ready, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 3000, Status: "ready", Origin: "manual", Path: "images/1/1.png",
	})
	if err != nil {
		t.Fatalf("CreateImage ready: %v", err)
	}

	n, err := m.RecoverInterruptedImages(ctx)
	if err != nil {
		t.Fatalf("RecoverInterruptedImages: %v", err)
	}
	if n != 2 {
		t.Fatalf("recovered = %d, want 2", n)
	}
	for _, id := range []int64{queued, generating} {
		rec, err := store.GetImage(ctx, chatID, id)
		if err != nil {
			t.Fatalf("GetImage %d: %v", id, err)
		}
		if rec.Status != "error" || !strings.Contains(rec.Error, "interrupted") {
			t.Fatalf("image %d = %+v", id, rec)
		}
	}
	rec, err := store.GetImage(ctx, chatID, ready)
	if err != nil {
		t.Fatalf("GetImage ready: %v", err)
	}
	if rec.Status != "ready" {
		t.Fatalf("ready image was touched: %+v", rec)
	}
}

// TestDeleteSessionRemovesImageAssets pins the delete cascade.
func TestDeleteSessionRemovesImageAssets(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	dir := filepath.Join(store.DataDir(), "images", strconv.FormatInt(chatID, 10))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "1.png"), []byte("png"), 0o644); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if err := m.DeleteSession(ctx, chatID); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("image dir survived delete: %v", err)
	}
}

// TestImageAssetContainment pins the path guard for served assets.
func TestImageAssetContainment(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	escape, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 1000, Status: "ready", Path: "../escape.png", MIME: "image/png",
	})
	if err != nil {
		t.Fatalf("CreateImage escape: %v", err)
	}
	if _, _, err := m.ImageAssetPath(ctx, chatID, escape); err == nil {
		t.Fatal("path outside the data dir was accepted")
	}

	valid := filepath.ToSlash(filepath.Join("images", strconv.FormatInt(chatID, 10), "1.png"))
	id, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: 2000, Status: "ready", Path: valid, MIME: "image/png",
	})
	if err != nil {
		t.Fatalf("CreateImage valid: %v", err)
	}
	abs, _, err := m.ImageAssetPath(ctx, chatID, id)
	if err != nil {
		t.Fatalf("ImageAssetPath: %v", err)
	}
	root, _ := filepath.Abs(store.DataDir())
	if !strings.HasPrefix(abs, root) {
		t.Fatalf("asset path %q is outside %q", abs, root)
	}
}
