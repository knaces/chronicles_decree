// Shared HTTP test fixtures and helpers.
package httpapi_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/modelinfo"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/quickreplies"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/secrets"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/uistate"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// testPNG is a minimal valid 1x1 PNG used by image fixtures.
var testPNG = func() []byte {
	data, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=")
	return data
}()

const cardJSON = `{
  "name": "CYOA",
  "note": "meta",
  "created_by": "Knace",
  "version": "1.0.0",
  "tags": ["adventure"],
  "instructions": [
    {"name": "core_rules", "note": "base", "instructions": "Narrate vividly.", "default_toggle": true},
    {"name": "voice", "note": "off by default", "instructions": "Second person.", "default_toggle": false}
  ],
  "post_instructions": [
    {"name": "format_reminder", "note": "tail", "instructions": "Numbered options.", "default_toggle": true}
  ],
  "scenarios": [
    {"name": "pokemon", "note": "poke",
     "instruction": "Gyms and routes.",
     "post_instruction": "Stamp badges.",
     "first_messages": ["greet one", "greet two", "greet three"]}
  ],
  "regex": {
    "from_provider": [
      {
        "id": "rx_preplan_summary",
        "name": "preplan_summary",
        "targets": ["to_user_response"],
        "boundary_begin": "<preplan>",
        "boundary_end": "</preplan>",
        "find": "<preplan>([\\s\\S]*?)</preplan>",
        "replace": "",
        "command": "/lastreply field=summary text=$1",
        "capture_once": true,
        "enabled": true
      }
    ]
  }
}`

// writeFixtureTree creates a universe root with the CYOA fixture card
// and one universe character card.
func writeFixtureTree(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "templates", "universe")
	dir := filepath.Join(root, "CYOA")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(cardJSON), 0o644); err != nil {
		t.Fatalf("write card: %v", err)
	}
	charsDir := filepath.Join(dir, "characters")
	if err := os.MkdirAll(charsDir, 0o755); err != nil {
		t.Fatalf("mkdir characters: %v", err)
	}
	if err := os.WriteFile(filepath.Join(charsDir, "knight.json"),
		[]byte(`{"name":"Knight","created_by":"knace","version":"1.0","description":{"content":"Oathbound."}}`), 0o644); err != nil {
		t.Fatalf("write character: %v", err)
	}
	return root
}

// seedUniverseFixture stores the fixture tree's cards directly so tests keep
// their hand-authored names (imports would stamp an identity code).
func seedUniverseFixture(t *testing.T, store *storage.Manager, root string) {
	t.Helper()
	if root == "" {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	ctx := context.Background()
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(root, entry.Name())
		cardPath := filepath.Join(dir, entry.Name()+".json")
		if _, err := os.Stat(cardPath); err != nil {
			cardPath = filepath.Join(dir, "universe.json")
		}
		raw, err := os.ReadFile(cardPath)
		if err != nil {
			continue
		}
		var probe struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(raw, &probe); err != nil || strings.TrimSpace(probe.Name) == "" {
			continue
		}
		rec, err := store.SaveUniverse(ctx, storage.UniverseRecord{
			Name: probe.Name, Config: string(raw),
		})
		if err != nil {
			t.Fatalf("seed universe %q: %v", probe.Name, err)
		}
		charsDir := filepath.Join(dir, "characters")
		cards, err := os.ReadDir(charsDir)
		if err != nil {
			continue
		}
		for _, card := range cards {
			if card.IsDir() || !strings.HasSuffix(card.Name(), ".json") {
				continue
			}
			body, err := os.ReadFile(filepath.Join(charsDir, card.Name()))
			if err != nil {
				continue
			}
			key := strings.TrimSuffix(card.Name(), ".json")
			if err := store.PutUniverseCharacter(ctx, rec.ID, key, string(body)); err != nil {
				t.Fatalf("seed character %q: %v", key, err)
			}
		}
	}
}

// newTestDeps builds the full manager stack over temp dirs.
func newTestDeps(t *testing.T, universeRoot string) httpapi.Deps {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	universes := universe.New(store, universeRoot)
	universes.SetClock(fixedClock())
	seedUniverseFixture(t, store, universeRoot)
	users := user.New(store)
	promptbooks := promptbook.New(store)
	replies := quickreplies.New(store)
	characters := character.New(store)
	characters.SetClock(fixedClock())
	secretsMgr, err := secrets.New(store, filepath.Join(t.TempDir(), "secret.key"))
	if err != nil {
		t.Fatalf("secrets.New: %v", err)
	}
	apis := api.New(store)
	apis.SecretChecker = secretsMgr
	secretsMgr.References = apis
	bus := notify.New()
	universes.SetNotifier(bus.Publish)
	users.SetNotifier(bus.Publish)
	promptbooks.SetNotifier(bus.Publish)
	characters.SetNotifier(bus.Publish)
	scrollEngine := scroll.New(store, universes, apis, users, promptbooks, characters)
	scrollEngine.Subscribe(bus)
	lorebooks := lorebookmgr.New(store, universes)
	lorebooks.SetNotifier(bus.Publish)
	scrollEngine.SetLorebooks(lorebooks)
	chats := chat.New(store, universes, apis, scrollEngine)
	chats.SetReplyDeps(api.NewClient(), secretsMgr)
	chats.SetCharacterDeps(characters, users)
	chats.SetLorebookDeps(lorebooks)
	t.Cleanup(func() { chats.Close(context.Background()) })
	return httpapi.Deps{
		Store: store, Universes: universes, Chats: chats,
		APIs: apis, Secrets: secretsMgr, Users: users,
		Promptbook: promptbooks, Characters: characters, Lorebooks: lorebooks,
		QuickReplies: replies,
		UIState:      uistate.New(store),
		ModelInfo:    modelinfo.New(t.TempDir()),
		Defaults:     testDefaults(t),
		ResetProfile: func(_ context.Context, clearConnections bool) (any, error) {
			return map[string]any{"chats": 0, "connections_cleared": clearConnections}, nil
		},
	}
}

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	return newTestServerUniverse(t, writeFixtureTree(t))
}

func newTestServerUniverse(t *testing.T, universeRoot string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	httpapi.Mount(mux, newTestDeps(t, universeRoot))
	return httptest.NewServer(mux)
}

func decodeBody(t *testing.T, res *http.Response) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	return body
}

// doJSON sends a request with an optional JSON body.
func doJSON(t *testing.T, method, url, body string) *http.Response {
	t.Helper()
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	return res
}

// itoa converts an id for URL paths.
func itoa(id int64) string { return strconv.FormatInt(id, 10) }

// testDefaults loads the real shipped catalog so prompt and guided fixtures match
// the files the binary ships (C4 removed the built-in prompt fallbacks).
func testDefaults(t *testing.T) defaults.Defaults {
	t.Helper()
	d, err := defaults.Load(filepath.Join("..", "..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	return d
}
