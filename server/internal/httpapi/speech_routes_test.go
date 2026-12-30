package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/speech"
)

type speechFixture struct {
	*e2eFixture
	mu     sync.Mutex
	bodies []map[string]any
	answer func(w http.ResponseWriter)
}

func newSpeechFixture(t *testing.T) *speechFixture {
	f := &speechFixture{e2eFixture: newE2EFixture(t)}
	f.answer = func(w http.ResponseWriter) {
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Header().Set("X-Generation-Id", "gen-1")
		_, _ = io.WriteString(w, "ID3 sound")
	}
	voices := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		body["path"] = r.URL.Path
		f.mu.Lock()
		defer f.mu.Unlock()
		f.bodies = append(f.bodies, body)
		f.answer(w)
	}))
	t.Cleanup(voices.Close)
	api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "Voices", Protocol: "openai", BaseURL: voices.URL + "/v1", EndpointMode: "api", AuthMode: "bearer"})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{
		Name: "voices", Type: "tts", APIID: api.ID, Model: "kokoro", ContextSize: 4096,
		Options: json.RawMessage(`{"voice":"default","speed":1.5}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, snap.Revision, map[string]any{"speech.connection_id": conn.ID}, nil); err != nil {
		t.Fatal(err)
	}
	return f
}

// speak runs one speech job and returns the parts it announced and what the
// provider was asked for.
func (f *speechFixture) speak(t *testing.T, chatID, rowID, key string) ([]speech.Audio, []map[string]any) {
	t.Helper()
	f.mu.Lock()
	f.bodies = nil
	f.mu.Unlock()
	resp, _ := f.openActionSSE(t, chatID, "speech", map[string]any{"row_id": rowID}, key)
	frames := readE2EFrames(t, resp, nil)
	if last := frames[len(frames)-1]; last.Event != "job_done" {
		t.Fatalf("job ended with %s: %s", last.Event, last.Data)
	}
	var parts []speech.Audio
	for _, frame := range frames {
		if frame.Event == "artifact" {
			parts = append(parts, e2eFrameData[struct{ Row speech.Audio }](t, frame).Row)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return parts, f.bodies
}

func (f *speechFixture) audioStatus(t *testing.T, chatID, audioID string) int {
	t.Helper()
	return f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/audio/"+audioID+"/bytes", nil).Status
}

func TestSpeechReadsARowAloudAndKeepsTheAudio(t *testing.T) {
	f := newSpeechFixture(t)
	chatID := f.newChat(t, "aloud")
	row := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "She *turns*. \"Yes.\" She nods. \"Yes.\""})
	f.patchSettings(t, chatID, map[string]any{"speech.narrator_voice": "nar"})

	parts, asked := f.speak(t, chatID, row.ID, "a1")
	if len(parts) != 4 || parts[3].Part != 3 || parts[3].Parts != 4 || parts[1].ID != parts[3].ID || parts[0].Text != "She turns." {
		t.Fatalf("parts = %+v", parts)
	}
	if len(asked) != 3 || asked[0]["path"] != "/v1/audio/speech" || asked[0]["voice"] != "nar" || asked[1]["voice"] != "default" ||
		asked[0]["model"] != "kokoro" || asked[0]["speed"] != 1.5 || asked[0]["response_format"] != "mp3" || asked[0]["input"] != "She turns." {
		t.Fatalf("requests = %+v", asked)
	}
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/chats/"+chatID+"/audio/"+parts[0].ID+"/bytes", nil, map[string]string{"Range": "bytes=4-"})
	if resp.Status != http.StatusPartialContent || string(resp.Body) != "sound" || resp.Header.Get("Content-Type") != "audio/mpeg" {
		t.Fatalf("bytes = %d %q %v", resp.Status, resp.Body, resp.Header)
	}

	// Every call is in the usage list with what speech is billed by.
	overview, err := f.sp.Usage.Overview(f.ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if got := overview.Totals; got.Calls != 3 || got.InputChars != len("She turns.")+len("\"Yes.\"")+len("She nods.") || got.EstPromptTokens != 0 {
		t.Fatalf("usage totals = %+v", got)
	}
	if call := overview.Calls[0]; call.Purpose != "speech" || call.Model != "kokoro" || call.JobID == "" || call.ResponseID != "gen-1" || call.Status != "ok" {
		t.Fatalf("usage call = %+v", call)
	}

	// Playing it again asks the provider for nothing.
	again, asked := f.speak(t, chatID, row.ID, "a2")
	if len(asked) != 0 || len(again) != 4 || again[0].ID != parts[0].ID {
		t.Fatalf("second play asked %+v, parts %+v", asked, again)
	}

	// Deleting the row takes its audio away; the files go with the chat.
	if err := f.sp.Chat.DeleteRow(f.ctx, chatID, row.ID, row.Revision); err != nil {
		t.Fatal(err)
	}
	if got := f.audioStatus(t, chatID, parts[0].ID); got != http.StatusNotFound {
		t.Fatalf("audio of a deleted row = %d", got)
	}
	dir := filepath.Join(f.h.userDir(f.sp.AccountID), "media", "audio", chatID)
	if files, err := os.ReadDir(dir); err != nil || len(files) != 3 {
		t.Fatalf("files = %v, %v", files, err)
	}
	other := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Later. \"Yes.\""})
	f.speak(t, chatID, other.ID, "a3")
	if files, err := os.ReadDir(dir); err != nil || len(files) != 2 { // not the "Yes." of the deleted row
		t.Fatalf("files after the next job = %v, %v", files, err)
	}
}

// Deleting audio frees its space, for one chat or all, and nothing else: the
// message stays and can be read again.
func TestDeletingSpokenAudio(t *testing.T) {
	f := newSpeechFixture(t)
	chats, rows := []string{}, []string{}
	for _, name := range []string{"one", "two", "three"} {
		chatID := f.newChat(t, name)
		row := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Hello."})
		f.speak(t, chatID, row.ID, "a-"+name)
		chats, rows = append(chats, chatID), append(rows, row.ID)
	}
	const size = int64(len("ID3 sound"))
	audio := func() []httpapi.MediaOwnerSize { t.Helper(); return f.media(t).Audio }
	remove := func(path string, want int64) {
		t.Helper()
		resp := f.h.jsonReq(t, f.client, http.MethodDelete, path, nil)
		resp.expect(t, http.StatusOK)
		var got httpapi.AudioDeleteResponse
		resp.decode(t, &got)
		if got.Bytes != want {
			t.Fatalf("%s freed %d, want %d", path, got.Bytes, want)
		}
	}
	if got := audio(); len(got) != 3 || got[0].Bytes != size {
		t.Fatalf("audio = %+v", got)
	}
	remove("/chats/"+chats[0]+"/audio", size)
	remove("/chats/"+chats[0]+"/audio", 0)
	if got := audio(); len(got) != 2 {
		t.Fatalf("audio after one chat = %+v", got)
	}
	f.h.jsonReq(t, f.client, http.MethodDelete, "/chats/nope/audio", nil).expect(t, http.StatusNotFound)

	again, asked := f.speak(t, chats[0], rows[0], "again")
	if len(asked) != 1 || len(again) != 1 || f.audioStatus(t, chats[0], again[0].ID) != http.StatusOK {
		t.Fatalf("read again: asked %+v, parts %+v", asked, again)
	}
	remove("/account/media/audio", 3*size)
	if got := audio(); len(got) != 0 {
		t.Fatalf("audio after all = %+v", got)
	}
	if f.audioStatus(t, chats[0], again[0].ID) != http.StatusNotFound {
		t.Fatal("deleted audio is still served")
	}
}

func TestSpeechVoiceFollowsTheSpeaker(t *testing.T) {
	f := newSpeechFixture(t)
	sheet, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Ana", Data: character.SheetData{Voice: "ana"}})
	if err != nil {
		t.Fatal(err)
	}
	chatID := f.newChat(t, "voices")
	party := f.putParty(t, chatID, "grouped", "off", []map[string]any{e2ePartyMember("Ana", sheet.ID, true, nil)})
	member := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Hello.", MemberID: party.Members[0].ID})
	reply := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Hello."})
	about := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Ana waits.", Origin: "universe", MemberID: party.Members[0].ID})
	for row, want := range map[string]string{member.ID: "ana", reply.ID: "default", about.ID: "default"} {
		if _, asked := f.speak(t, chatID, row, "v-"+row); len(asked) != 1 || asked[0]["voice"] != want {
			t.Fatalf("asked %+v, want voice %s", asked, want)
		}
	}
}

func TestSpeechRefusesWhatItCannotRead(t *testing.T) {
	f := newSpeechFixture(t)
	chatID := f.newChat(t, "refused")
	row := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Hello."})
	f.submitAction(t, chatID, "speech", map[string]any{"row_id": "nope"}, "r1").expect(t, http.StatusNotFound)
	f.submitAction(t, chatID, "speech", map[string]any{}, "r2").expect(t, http.StatusBadRequest)

	// An error page with status 200 is not audio.
	f.answer = func(w http.ResponseWriter) { _, _ = io.WriteString(w, "oops, not sound") }
	resp := f.submitAction(t, chatID, "speech", map[string]any{"row_id": row.ID}, "r3")
	resp.expect(t, http.StatusAccepted)
	var act httpapi.ActionResponse
	resp.decode(t, &act)
	if job := e2eWaitJobView(t, f.e2eFixture, act, 5*time.Second); job.Error == "" {
		t.Fatalf("job = %+v", job)
	}
	f.answer = func(w http.ResponseWriter) { http.Error(w, "no", http.StatusBadRequest) }
	f.submitAction(t, chatID, "speech", map[string]any{"row_id": row.ID}, "r3b").expect(t, http.StatusAccepted)
	e2eWaitFor(t, 5*time.Second, "the failed call in the usage list", func() bool {
		totals, err := f.sp.Usage.Totals(f.ctx, chatID)
		return err == nil && totals.Errors == 1 && totals.PricedCalls == 0
	})

	f.patchSettings(t, chatID, map[string]any{"speech.connection_id": f.conn.ID}) // a chat model
	f.submitAction(t, chatID, "speech", map[string]any{"row_id": row.ID}, "r4").expect(t, http.StatusBadRequest)
}

// A change to the connection while a text is read counts from the next reading.
func TestSpeechReadsOneTextWithOneConnection(t *testing.T) {
	f := newSpeechFixture(t)
	chatID := f.newChat(t, "changed")
	row := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "She turns. \"Yes.\""})
	f.patchSettings(t, chatID, map[string]any{"speech.narrator_voice": "nar"}) // a second voice makes two parts
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := config.GetPath(snap.Values, "speech.connection_id")
	sound, change := f.answer, sync.OnceFunc(func() {
		conn, err := f.sp.Providers.GetConnection(f.ctx, id.(string))
		if err != nil {
			t.Error(err)
			return
		}
		model, options := "other", json.RawMessage(`{"voice":"new","speed":2}`)
		if _, err := f.sp.Providers.UpdateConnection(f.ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Model: &model, Options: options}); err != nil {
			t.Error(err)
		}
	})
	f.answer = func(w http.ResponseWriter) { change(); sound(w) }

	for i, want := range []map[string]any{{"model": "kokoro", "speed": 1.5}, {"model": "other", "speed": 2.0}} {
		_, asked := f.speak(t, chatID, row.ID, fmt.Sprintf("c%d", i))
		if len(asked) != 2 {
			t.Fatalf("reading %d asked %+v", i, asked)
		}
		for _, body := range asked {
			for key, value := range want {
				if body[key] != value {
					t.Fatalf("reading %d: %s = %v, want %v", i, key, body[key], value)
				}
			}
		}
	}
}
