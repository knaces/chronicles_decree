package httpapi_test

import (
	"archive/zip"
	"bytes"
	"mime/multipart"
	"net/http"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/universe"
)

// addTestTracks uploads files whose bytes only have to look like MP3.
func addTestTracks(t *testing.T, f *e2eFixture, path string, tags string, names ...string) []httpapi.EntityMediaAssetResponse {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for _, name := range names {
		part, err := w.CreateFormFile("file", name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte("ID3 " + name)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.WriteField("tags", tags); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	resp := f.h.request(t, f.client, http.MethodPost, path, buf.Bytes(), w.FormDataContentType(), nil)
	resp.expect(t, http.StatusOK)
	var out httpapi.EntityMediaListResponse
	resp.decode(t, &out)
	return out.Assets
}

func TestOwnTracks(t *testing.T) {
	f := newPictureFixture(t, nil)
	added := addTestTracks(t, f, "/music", "category:Fantasy", "mood calm, Quiet Inn.mp3", "Storm.mp3")
	if len(added) != 2 || added[0].Note != "Quiet Inn" || !slices.Equal(added[0].Tags, []string{"mood:calm", "Quiet Inn", "category:Fantasy"}) ||
		added[1].Note != "Storm" || !slices.Equal(added[1].Tags, []string{"category:Fantasy"}) || added[1].Mime != "audio/mpeg" {
		t.Fatalf("added = %+v", added)
	}

	// A browser seeks in a track, so it can ask for a part.
	resp := f.h.request(t, f.client, http.MethodGet, "/music/"+added[1].ID+"/bytes", nil, "", map[string]string{"Range": "bytes=4-8"})
	resp.expect(t, http.StatusPartialContent)
	if string(resp.Body) != "Storm" || resp.Header.Get("Content-Type") != "audio/mpeg" {
		t.Fatalf("part = %q %q", resp.Body, resp.Header.Get("Content-Type"))
	}

	// What a browser measured does not get in the way of an edit.
	sound := "/media/tracks/" + added[1].ID + "/sound"
	f.h.jsonReq(t, f.client, http.MethodPut, sound, media.Sound{Seconds: 60, Loudness: -14, Ends: 52}).expect(t, http.StatusOK)
	f.h.jsonReq(t, f.client, http.MethodPut, sound, media.Sound{Seconds: 60, Loudness: -14, Ends: 90}).expect(t, http.StatusBadRequest)
	resp = f.h.jsonReq(t, f.client, http.MethodPut, "/music/"+added[1].ID, map[string]any{"expected_revision": 1, "tags": []string{"mood:tense"}, "note": "Thunder"})
	resp.expect(t, http.StatusOK)
	var edited httpapi.EntityMediaAssetResponse
	resp.decode(t, &edited)
	if edited.Note != "Thunder" || edited.Sound == nil || edited.Sound.Ends != 52 {
		t.Fatalf("edited = %+v", edited)
	}

	f.h.jsonReq(t, f.client, http.MethodPost, "/music/reorder", map[string]any{"asset_ids": []string{added[1].ID, added[0].ID}}).expect(t, http.StatusOK)
	f.h.jsonReq(t, f.client, http.MethodPost, "/music/tags", map[string]any{"asset_ids": []string{added[0].ID}, "add": []string{"category:Horror"}}).expect(t, http.StatusOK)
	f.h.jsonReq(t, f.client, http.MethodDelete, "/music/"+added[1].ID, map[string]any{"expected_revision": 2}).expect(t, http.StatusOK)
	resp = f.h.jsonReq(t, f.client, http.MethodGet, "/music", nil)
	var left httpapi.EntityMediaListResponse
	resp.decode(t, &left)
	if len(left.Assets) != 1 || !slices.Contains(left.Assets[0].Tags, "category:Horror") {
		t.Fatalf("left = %+v", left.Assets)
	}
	// A track is no picture, and a picture no track.
	body, contentType := entityMediaMultipartBody(t, "file", entityMediaTestPNG(t), nil, "")
	f.h.request(t, f.client, http.MethodPost, "/music", body, contentType, nil).expect(t, http.StatusBadRequest)
}

// The tracks of a card stand beside its pictures: neither list shows the other,
// a track leads no gallery, and an archive has them only when asked.
func TestTracksOfAUniverse(t *testing.T) {
	f := newPictureFixture(t, nil)
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Harbor"})
	if err != nil {
		t.Fatal(err)
	}
	base := "/universes/" + card.ID
	tracks := addTestTracks(t, f, base+"/tracks", "", "mood calm.mp3", "mood battle.mp3")
	count := func(path string, want int) {
		t.Helper()
		resp := f.h.jsonReq(t, f.client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusOK)
		var list httpapi.EntityMediaListResponse
		resp.decode(t, &list)
		if len(list.Assets) != want {
			t.Fatalf("%s has %d files, want %d", path, len(list.Assets), want)
		}
	}
	count(base+"/media", 0)
	count(base+"/tracks", 2)
	if avatars, err := f.sp.Media.Avatars(f.ctx); err != nil || len(avatars) != 0 {
		t.Fatalf("avatars = %+v, %v", avatars, err)
	}
	if _, err := f.sp.Media.Add(f.ctx, "universe", card.ID, entityMediaTestPNG(t), nil, ""); err != nil {
		t.Fatal(err)
	}
	f.h.jsonReq(t, f.client, http.MethodPost, base+"/media/reorder", map[string]any{"asset_ids": []string{tracks[1].ID, tracks[0].ID}}).expect(t, http.StatusOK)

	for query, want := range map[string]int{"": 1, "?music=1": 3} {
		resp := f.h.request(t, f.client, http.MethodGet, "/bundles/archive/universe/"+card.ID+query, nil, "", nil)
		resp.expect(t, http.StatusOK)
		archive, err := zip.NewReader(bytes.NewReader(resp.Body), int64(len(resp.Body)))
		if err != nil {
			t.Fatal(err)
		}
		got := 0
		for _, file := range archive.File {
			if strings.Contains(file.Name, "media/") && !strings.HasSuffix(file.Name, ".json") {
				got++
			}
		}
		if got != want {
			t.Fatalf("archive%s has %d files, want %d", query, got, want)
		}

		// Bringing in a file without music leaves the music that is there.
		f.h.request(t, f.client, http.MethodPost, "/bundles/import-archive?mode=overwrite", resp.Body, "application/zip", nil).expect(t, http.StatusOK)
		count(base+"/media", 1)
		count(base+"/tracks", 2)
	}
}

func TestMusicOfAChat(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "music")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0})
	addTestTracks(t, f, "/music", "category:Fantasy", "mood calm, one.mp3", "mood calm, two.mp3", "mood battle, three.mp3")
	addTestTracks(t, f, "/music", "category:Horror", "mood dread.mp3", "mood joy.mp3")
	playing := func(want string, byHand bool, tracks int) music.MusicState {
		t.Helper()
		resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/music", nil)
		resp.expect(t, http.StatusOK)
		var out music.MusicState
		resp.decode(t, &out)
		got := music.Playing{}
		if out.Now != nil {
			got = *out.Now
		}
		if got.Play != want || got.ByHand != byHand || len(got.TrackIDs) != tracks {
			t.Fatalf("playing %+v, want %q by hand %v with %d tracks", got, want, byHand, tracks)
		}
		return out
	}
	hand := func(command string, status int) {
		t.Helper()
		f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": command}).expect(t, status)
	}
	rule := func(command string) {
		t.Helper()
		if _, err := f.sp.Commands.Execute(f.ctx, command, commands.RequestMeta{ChatID: chatID, Context: commands.ContextGenerated,
			Reply: commands.ReplyContext{RowID: f.newestReply(t, chatID).ID}}); err != nil {
			t.Fatalf("%s: %v", command, err)
		}
	}

	f.say(t, chatID, "1", "At the inn.")
	if state := playing("", false, 0); state.Mode != music.ModeOff || len(state.Tracks) != 5 {
		t.Fatalf("state = %+v", state)
	}
	// Choosing by hand switches it on; the story is not asked.
	hand("/music calm", http.StatusOK)
	if state := playing("calm", true, 2); state.Mode != music.ModeMe {
		t.Fatalf("mode = %q", state.Mode)
	}
	hand("/music nothing like it", http.StatusBadRequest)
	rule("/music battle")
	playing("calm", true, 2)

	// The story chooses from its next word on, and a swipe takes it back.
	f.patchSettings(t, chatID, map[string]any{music.SettingMode: music.ModeChoose})
	playing("calm", true, 2)
	f.say(t, chatID, "2", "Swords.")
	rule("/music battle")
	playing("battle", false, 1)
	rule("/music unheard of")
	playing("battle", false, 1)
	f.queueTexts("They talk.")
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{}, "swipe")
	playing("calm", true, 2)
	rule("/music none")
	playing("none", false, 0)
	hand("/music dread", http.StatusOK)
	playing("dread", true, 1)

	// Only the chosen categories play.
	f.patchSettings(t, chatID, map[string]any{music.SettingCategories: []string{"Fantasy"}})
	if state := playing("dread", true, 0); len(state.Tracks) != 3 {
		t.Fatalf("tracks = %+v", state.Tracks)
	}
	// Without a mark the feeling of a reply decides, when a mood has its name.
	f.patchSettings(t, chatID, map[string]any{music.SettingCategories: []string{}})
	f.say(t, chatID, "3", "Good news.")
	if err := f.sp.Chat.SetRowExpression(f.ctx, chatID, f.newestReply(t, chatID).ID, "joy"); err != nil {
		t.Fatal(err)
	}
	playing("joy", false, 1)
}

// The shipped promptbook entry tells the AI the moods there are tracks for, and
// the shipped rule plays the one it names. Neither does anything on its own.
func TestTheStoryChoosesMusicWithTheShippedEntry(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "music tag")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0, "promptbook.refs": []string{"music_trigger"}})
	addTestTracks(t, f, "/music", "", "mood tense.mp3", "mood calm.mp3", "mood Calm, two.mp3")
	last := func() string { return f.fake.LastRequest().AllMessageText() }

	f.say(t, chatID, "1", "At the inn.<music>tense</music>")
	if strings.Contains(last(), "Quiet music") {
		t.Fatalf("told about music while it is off: %s", last())
	}
	f.patchSettings(t, chatID, map[string]any{music.SettingMode: music.ModeChoose})
	f.say(t, chatID, "2", "Steps outside.<music>tense</music>")
	if body := last(); !strings.Contains(body, "one of: calm, tense;") || strings.Contains(body, "Now:") {
		t.Fatalf("request = %s", body)
	}
	if text := f.newestReply(t, chatID).Text; text != "Steps outside." {
		t.Fatalf("reply = %q", text)
	}
	f.say(t, chatID, "3", "Silence.")
	if body := last(); !strings.Contains(body, "Now: tense.") {
		t.Fatalf("request = %s", body)
	}
}
