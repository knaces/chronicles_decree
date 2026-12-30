package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/provider"
)

// musicStudio is a KoboldCpp with a music model.
type musicStudio struct {
	mu     sync.Mutex
	asked  []map[string]any
	broken bool
}

func (s *musicStudio) prompts() (out []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, ask := range s.asked {
		out = append(out, fmt.Sprint(ask["caption"]))
	}
	return out
}

func (f *e2eFixture) newMusicStudio(t *testing.T, options string) (*musicStudio, provider.Connection) {
	t.Helper()
	studio := &musicStudio{}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		studio.mu.Lock()
		defer studio.mu.Unlock()
		switch r.URL.Path {
		case "/api/extra/music/prepare":
			var ask map[string]any
			_ = json.NewDecoder(r.Body).Decode(&ask)
			studio.asked = append(studio.asked, ask)
			_ = json.NewEncoder(w).Encode(map[string]any{"plan": len(studio.asked)})
		case "/api/extra/music/generate":
			if studio.broken {
				http.Error(w, "out of memory", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = fmt.Fprintf(w, "ID3 track %d", len(studio.asked))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "Studio", Protocol: "koboldcpp", BaseURL: upstream.URL, EndpointMode: "api", AuthMode: "bearer"})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{Name: "studio", Type: "music", APIID: api.ID, Model: "acestep", ContextSize: 4096, Options: json.RawMessage(options)})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, snap.Revision, map[string]any{
		"music": map[string]any{"connection_id": conn.ID}, "prompting": map[string]any{"music": map[string]any{"style": "lo-fi"}},
	}, nil); err != nil {
		t.Fatal(err)
	}
	return studio, conn
}

func (f *e2eFixture) music(t *testing.T, chatID string) (state music.MusicState) {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/music", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &state)
	return state
}

func (f *e2eFixture) madeTracks(t *testing.T, chatID string, n int) music.MusicState {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		state := f.music(t, chatID)
		if len(state.Making) == 0 && len(state.Tracks) == n {
			return state
		}
		if time.Now().After(end) {
			t.Fatalf("waiting for %d tracks: %+v", n, state)
		}
	}
}

// The story gets a track for a mood without one, once, and it stays with the
// chat until the user takes it into their own music.
func TestTheStoryHasTracksMade(t *testing.T) {
	f := newPictureFixture(t, nil)
	studio, conn := f.newMusicStudio(t, `{"seconds": 30}`)
	chatID := f.newChat(t, "making")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0, music.SettingMode: music.ModeChoose, "promptbook.refs": []string{"music_trigger"}})
	f.say(t, chatID, "1", "A fight.<music>battle</music>")
	if state := f.music(t, chatID); len(state.Wanted) != 0 || state.Now != nil {
		t.Fatalf("made while only choosing: %+v", state)
	}

	f.patchSettings(t, chatID, map[string]any{music.SettingMode: music.ModeCreate})
	f.say(t, chatID, "2", "Swords out.<music>Battle, slow drums</music>")
	if body := f.fake.LastRequest().AllMessageText(); !strings.Contains(body, "battle") {
		t.Fatalf("the moods that can be made are not offered: %s", body)
	}
	state := f.madeTracks(t, chatID, 1)
	track := state.Tracks[0]
	if track.EntityKind != "chat" || track.EntityID != chatID || track.Moods[0] != "battle" || len(state.Now.TrackIDs) != 1 {
		t.Fatalf("state = %+v", state)
	}
	if got := studio.prompts(); len(got) != 1 || !strings.HasPrefix(got[0], "battle, driving war drums") ||
		!strings.HasSuffix(got[0], "slow drums, lo-fi, background music, instrumental") || studio.asked[0]["duration"] != 30.0 {
		t.Fatalf("asked = %v", studio.asked)
	}

	f.say(t, chatID, "3", "More.<music>battle</music>") // there is one now
	f.say(t, chatID, "4", "Hm.<music>uneasy</music>")   // not a mood of the list
	f.madeTracks(t, chatID, 1)
	if n := len(studio.prompts()); n != 1 {
		t.Fatalf("asked %d times", n)
	}

	// A branch has its own copy.
	rows := f.dbRows(t, chatID)
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/branch", map[string]any{"through_row_id": rows[len(rows)-1].ID, "name": "b"})
	resp.expect(t, http.StatusOK)
	var branch httpapi.ChatResponse
	resp.decode(t, &branch)
	if copied := f.music(t, branch.Chat.ID).Tracks; len(copied) != 1 || copied[0].ID == track.ID || copied[0].EntityID != branch.Chat.ID {
		t.Fatalf("branch = %+v", copied)
	}

	f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/music/"+track.ID+"/bytes", nil).expect(t, http.StatusOK)
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/music/"+track.ID+"/keep", map[string]any{"categories": []string{"Fantasy"}}).expect(t, http.StatusOK)
	f.patchSettings(t, chatID, map[string]any{music.SettingCategories: []string{"Horror"}})
	if kept := f.music(t, chatID).Tracks; len(kept) != 1 || kept[0].EntityKind != "profile" || kept[0].Categories[0] != "Fantasy" {
		t.Fatalf("kept = %+v", kept) // the chat plays it whatever its categories
	}

	// What is left in the branch goes with it.
	chatFiles := func() []string {
		files, err := filepath.Glob(filepath.Join(f.h.dataDir, "users", "*", "media", "gallery", "chat", "*", "*"))
		if err != nil {
			t.Fatal(err)
		}
		return files
	}
	if files := chatFiles(); len(files) != 1 { // the kept one has moved
		t.Fatalf("files = %v", files)
	}
	f.h.jsonReq(t, f.client, http.MethodDelete, "/chats/"+branch.Chat.ID, map[string]any{"expected_revision": branch.Chat.Revision}).expect(t, http.StatusOK)
	if left := chatFiles(); len(left) != 0 {
		t.Fatalf("left = %v", left)
	}
	if made, _, err := f.sp.Providers.MadeToday(f.ctx, conn.ID); err != nil || made != 1 {
		t.Fatalf("made = %d, %v", made, err)
	}
}

// Where a track would hold up the replies, or a limit has no room, the player
// offers the mood instead.
func TestAMoodIsOfferedWhereNoneIsMade(t *testing.T) {
	f := newPictureFixture(t, nil)
	studio, _ := f.newMusicStudio(t, `{"during_chat": false}`)
	chatID := f.newChat(t, "offered")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0, music.SettingMode: music.ModeCreate})
	f.say(t, chatID, "1", "Dark.<music>dark</music>")
	state := f.music(t, chatID)
	if len(state.Wanted) != 1 || state.Wanted[0].Mood != "dark" || len(studio.prompts()) != 0 {
		t.Fatalf("state = %+v", state)
	}
	resp := f.submitAction(t, chatID, "music", map[string]any{"moods": []string{"dark"}}, "by-hand")
	resp.expect(t, http.StatusAccepted)
	if state = f.madeTracks(t, chatID, 1); len(state.Wanted) != 0 || state.Tracks[0].Name != "dark" {
		t.Fatalf("still wanted: %+v", state.Wanted)
	}
	f.command(t, chatID, "/music dark new").expect(t, http.StatusOK)
	f.madeTracks(t, chatID, 2)
}

// A track that fails costs the chat nothing, and its mood stays on offer.
func TestAFailedTrackLeavesItsMoodOffered(t *testing.T) {
	f := newPictureFixture(t, nil)
	studio, conn := f.newMusicStudio(t, `{"during_chat": true}`)
	studio.broken = true
	chatID := f.newChat(t, "broken")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0, music.SettingMode: music.ModeCreate})
	f.say(t, chatID, "1", "Dark.<music>dark</music>")
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		state := f.music(t, chatID)
		if len(studio.prompts()) > 0 && len(state.Making) == 0 {
			if len(state.Tracks) != 0 || len(state.Wanted) != 1 || state.Wanted[0].Mood != "dark" {
				t.Fatalf("state = %+v", state)
			}
			break
		}
		if time.Now().After(end) {
			t.Fatalf("still being made: %+v", state)
		}
	}
	if made, _, err := f.sp.Providers.MadeToday(f.ctx, conn.ID); err != nil || made != 0 {
		t.Fatalf("made = %d, %v", made, err)
	}
}

// Tracks are also made ahead, for a universe or the user's own music.
func TestTracksAreMadeAhead(t *testing.T) {
	f := newPictureFixture(t, nil)
	studio, _ := f.newMusicStudio(t, `{}`)
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/music/prompt", map[string]any{"mood": "calm"})
	resp.expect(t, http.StatusOK)
	var prompt httpapi.TrackPromptResponse
	resp.decode(t, &prompt)
	if !strings.HasPrefix(prompt.Prompt, "calm, gentle ambient pads") {
		t.Fatalf("prompt = %q", prompt.Prompt)
	}
	f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", map[string]any{
		"type": "music.generate", "payload": map[string]any{
			"name": "Rain", "prompt": "rain on a roof", "moods": []string{"calm"}, "categories": []string{"Home"}, "seconds": 20},
	}, map[string]string{"Idempotency-Key": "own"}).expect(t, http.StatusAccepted)
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		var out httpapi.EntityMediaListResponse
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/music", nil)
		resp.decode(t, &out)
		if len(out.Assets) == 1 {
			asset := out.Assets[0]
			if asset.Note != "Rain" || asset.Made == nil || asset.Made.Prompt != "rain on a roof" || len(asset.Tags) != 2 || studio.asked[0]["duration"] != 20.0 {
				t.Fatalf("asset = %+v", asset)
			}
			return
		}
		if time.Now().After(end) {
			t.Fatal("no track")
		}
	}
}
