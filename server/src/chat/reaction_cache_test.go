package chat_test

import (
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/user"
)

// groupedPartyChat boots a chat with two party members and grouped/universe
// grouped responses, ready for one main + one grouped party + one reaction
// call.
func groupedPartyChat(t *testing.T) (*chat.Manager, *fakeScroll, int64) {
	t.Helper()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	jax, err := chars.Create(ctx, character.Character{Name: "Jax", Description: character.Entry{Content: "Pilot."}})
	if err != nil {
		t.Fatalf("char Jax: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, ""); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.AddPartyMember(ctx, chatID, jax.ID, ""); err != nil {
		t.Fatalf("add Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	return m, fs, chatID
}

// TestReactionPiggybackStoresMainResponseID pins the piggyback rule: a
// reaction that shares the chat payload refreshes the main cache entry.
func TestReactionPiggybackStoresMainResponseID(t *testing.T) {
	t.Parallel()
	m, fs, chatID := groupedPartyChat(t)
	ctx := context.Background()

	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{
		replies:     []string{"Main reply.", grouped, "Universe reacts."},
		responseIDs: []string{"resp-main", "resp-party", "resp-universe"},
	}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.rcs) < 3 {
		t.Fatalf("calls = %d, want 3", len(tr.rcs))
	}
	connID := tr.rcs[0].ID
	if got := fs.responseIDs[connID]; got != "resp-universe" {
		t.Fatalf("main response id = %q, want the piggyback reaction id", got)
	}
	if len(fs.partyResponseIDs) != 0 {
		t.Fatalf("party entry written during piggyback: %v", fs.partyResponseIDs)
	}
}

// TestSpecializedReactionLeavesMainResponseID pins the specialized rule: a
// short-format reaction lives on a different payload and must not overwrite the
// main cache chain (and must not invent an id for itself either).
func TestSpecializedReactionLeavesMainResponseID(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	jax, err := chars.Create(ctx, character.Character{Name: "Jax", Description: character.Entry{Content: "Pilot."}})
	if err != nil {
		t.Fatalf("char Jax: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, ""); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.AddPartyMember(ctx, chatID, jax.ID, ""); err != nil {
		t.Fatalf("add Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	info, err := m.SessionInfo(ctx, chatID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	apis := api.New(store)
	conn, err := apis.GetConnection(ctx, info.ConnectionID)
	if err != nil {
		t.Fatalf("GetConnection: %v", err)
	}
	conn.Config.PartySpecialized = &api.PartySpecializedConfig{Enabled: true}
	if _, err := apis.UpdateConnection(ctx, conn.ID, conn); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}

	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{
		replies:     []string{"Main reply.", grouped, "Universe reacts."},
		responseIDs: []string{"resp-main", "resp-party", "resp-universe"},
	}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	connID := info.ConnectionID
	if got := fs.responseIDs[0]; got != "resp-main" {
		t.Fatalf("main response id = %q, want resp-main (reaction must not overwrite it)", got)
	}
	if got := fs.responseIDs[connID]; got == "resp-universe" {
		t.Fatalf("specialized reaction wrote the main cache entry: %v", fs.responseIDs)
	}
	if got := fs.partyResponseIDs[connID]; got != "resp-party" {
		t.Fatalf("party response id = %q, want resp-party", got)
	}
}

// TestImageTextgenDoesNotStoreResponseID pins that the image prompt-writing
// call never touches the chat's provider cache chain, even on the chat
// connection.
func TestImageTextgenDoesNotStoreResponseID(t *testing.T) {
	t.Parallel()
	m, fs, store, _ := newReplyStack(t)
	ctx := context.Background()

	fs.responseIDs = map[int64]string{11: "keep-main"}
	fs.partyResponseIDs = map[int64]string{11: "keep-party"}

	apis := api.New(store)
	users := user.New(store)
	m.SetCharacterDeps(nil, users)

	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"` +
			base64.StdEncoding.EncodeToString([]byte("bytes")) + `"}]}`))
	}))
	t.Cleanup(srv.Close)
	imageConn := createEntityConnection(t, apis, "image", "image", srv.URL, "img-1",
		&api.ConnectionConfig{Params: map[string]any{api.SectionImage: map[string]any{"path": "/images/generations"}}})
	textConn := createEntityConnection(t, apis, "image_textgen", "image_textgen", srv.URL, "text-1", nil)
	setEntityImageProfile(t, users, map[string]any{
		"image_connection":      float64(imageConn.ID),
		"image_text_connection": float64(textConn.ID),
		"image_textgen_pre":     "Describe the subject.",
		"image_textgen_post":    "Render it.",
	})
	m.SetReplyDeps(&lockedTransport{reply: "a moonlit knight"}, fakeSecrets{})
	if _, err := m.GenerateEntityImage(ctx, chat.EntityImageRequest{
		Kind: "character", Name: "Mira", Note: "Scout", Description: "Red hair.",
		Prompt: "for {{user}} as {{self}}",
	}); err != nil {
		t.Fatalf("GenerateEntityImage: %v", err)
	}
	if len(fs.responseIDs) != 1 || fs.responseIDs[11] != "keep-main" {
		t.Fatalf("main ids = %v, want untouched", fs.responseIDs)
	}
	if len(fs.partyResponseIDs) != 1 || fs.partyResponseIDs[11] != "keep-party" {
		t.Fatalf("party ids = %v, want untouched", fs.partyResponseIDs)
	}
}
