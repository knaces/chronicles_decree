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
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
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

func profileID(fs *fakeScroll, connID int64, surface promptscope.Surface, grouping string, profile scroll.ProfileKind) string {
	return fs.responseIDs[scrollResponseKey{connID: connID, surface: surface, grouping: grouping, profile: profile}]
}

// TestReactionCachesStayOnTheirSurface pins the D-127 cache rule: every
// reaction path stores its provider response id on its own surface entry.
// The scene id is never overwritten, and a piggyback party reaction uses the
// party payload entry even when the provider identity matches.
func TestReactionCachesStayOnTheirSurface(t *testing.T) {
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
	if got := profileID(fs, 0, promptscope.User, "", scroll.ProfileScene); got != "resp-main" {
		t.Fatalf("scene response id = %q, want resp-main", got)
	}
	if got := profileID(fs, connID, promptscope.Party, "", scroll.ProfilePartyPiggyback); got != "resp-party" {
		t.Fatalf("party response id = %q, want resp-party", got)
	}
	if got := profileID(fs, 0, promptscope.Universe, "", scroll.ProfileUniverseParty); got != "resp-universe" {
		t.Fatalf("universe response id = %q, want resp-universe", got)
	}
}

// TestSpecializedReactionCachesStayIsolated pins the short-format rule: a
// party_rows party reply and a party_rows universe reply each store on their
// own surface entry, and neither touches the scene chain.
func TestSpecializedReactionCachesStayIsolated(t *testing.T) {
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
	if got := profileID(fs, 0, promptscope.User, "", scroll.ProfileScene); got != "resp-main" {
		t.Fatalf("scene response id = %q, want resp-main", got)
	}
	if got := profileID(fs, connID, promptscope.Party, "party_rows", scroll.ProfilePartyShort); got != "resp-party" {
		t.Fatalf("party short response id = %q, want resp-party", got)
	}
	if got := profileID(fs, 0, promptscope.Universe, "party_rows", scroll.ProfileUniverseShort); got != "resp-universe" {
		t.Fatalf("universe short response id = %q, want resp-universe", got)
	}
	for key, id := range fs.responseIDs {
		if key.profile == scroll.ProfileScene && key.surface == promptscope.User && key.connID == 0 && id != "resp-main" {
			t.Fatalf("scene entry overwritten: %v", fs.responseIDs)
		}
	}
}

// TestEntityImageTextgenDoesNotStoreResponseID pins that the entity image
// prompt-writing call never touches the chat's scene/party chains; the entity
// builder is not a chat profile and stores no id.
func TestEntityImageTextgenDoesNotStoreResponseID(t *testing.T) {
	t.Parallel()
	m, fs, store, _ := newReplyStack(t)
	ctx := context.Background()

	fs.responseIDs = map[scrollResponseKey]string{
		{connID: 11, surface: promptscope.User, profile: scroll.ProfileScene}:  "keep-main",
		{connID: 11, surface: promptscope.Party, profile: scroll.ProfileScene}: "keep-party",
	}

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
			base64.StdEncoding.EncodeToString(testPNG) + `"}]}`))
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
	if got := profileID(fs, 11, promptscope.User, "", scroll.ProfileScene); got != "keep-main" {
		t.Fatalf("scene response id = %q, want keep-main", got)
	}
	if got := profileID(fs, 11, promptscope.Party, "", scroll.ProfileScene); got != "keep-party" {
		t.Fatalf("party response id = %q, want keep-party", got)
	}
	if len(fs.responseIDs) != 2 {
		t.Fatalf("response ids = %v, want untouched", fs.responseIDs)
	}
}
