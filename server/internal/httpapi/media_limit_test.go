package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
)

func (f *e2eFixture) media(t *testing.T) httpapi.AccountMediaResponse {
	t.Helper()
	var out httpapi.AccountMediaResponse
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/account/media", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	return out
}

func (f *e2eFixture) limitMedia(t *testing.T, bytes int64) {
	t.Helper()
	var out httpapi.AccountsResponse
	resp := f.h.jsonReq(t, f.client, http.MethodGet, "/admin/accounts", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	account := out.Accounts[0]
	f.h.jsonReq(t, f.client, http.MethodPatch, "/admin/accounts/"+account.ID,
		map[string]any{"expected_revision": account.Revision, "media_limit_bytes": bytes}).expect(t, http.StatusOK)
}

func TestMediaLimitOfPictures(t *testing.T) {
	f := newPictureFixture(t, nil)
	chatID := f.newChat(t, "full")
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0})
	f.say(t, chatID, "1", "One. <image>pier</image>")
	f.prompts(t, chatID, "pier")
	used := f.media(t)
	if used.Bytes == 0 || used.LimitBytes != 0 || used.Kinds["images"] != used.Bytes || len(used.Largest) != 1 || used.Largest[0].ID != chatID {
		t.Fatalf("media = %+v", used)
	}

	f.limitMedia(t, used.Bytes)
	asked := func() int64 {
		overview, err := f.sp.Usage.Overview(f.ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		return int64(overview.Totals.Images)
	}
	before := asked()
	// The chat goes on. The picture nobody asked for by hand ends with a note.
	f.say(t, chatID, "2", "Two. <image>boat</image>")
	f.prompts(t, chatID, "pier")
	rows := f.dbRows(t, chatID)
	replyID, pictureID := rows[len(rows)-1].ID, strings.Repeat("a", 32)
	if err := f.sp.Chat.AddReplyPicture(f.ctx, chatID, replyID, pictureID); err != nil {
		t.Fatal(err)
	}
	job := f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "auto", "reply_row_id": replyID, "id": pictureID}, "auto")
	if job.State != "done" || len(job.AttemptErrors) != 1 || job.AttemptErrors[0].Code != "media_limit" {
		t.Fatalf("automatic at the limit: %+v", job)
	}
	// By hand it is refused at once, and nobody paid for anything.
	refused := f.submitAction(t, chatID, "image", map[string]any{"prompt": "by hand"}, "hand")
	if refused.Status != http.StatusRequestEntityTooLarge || refused.errorBody(t).Code != "media_limit" {
		t.Fatalf("by hand = %d %s", refused.Status, refused.Body)
	}
	if got := asked(); got != before {
		t.Fatalf("pictures asked for = %d, want %d", got, before)
	}

	// Deleting the picture makes room at once.
	img := f.httpState(t, chatID).Images[0]
	f.h.jsonReq(t, f.client, http.MethodDelete, "/chats/"+chatID+"/images/"+img.ID,
		map[string]any{"expected_revision": img.Revision}).expect(t, http.StatusOK)
	if left := f.media(t); left.Bytes != 0 || left.LimitBytes != used.Bytes {
		t.Fatalf("after the delete = %+v", left)
	}
	f.submitAction(t, chatID, "image", map[string]any{"prompt": "again"}, "again")
	f.prompts(t, chatID, "again")
}

func TestMediaLimitOfSpeech(t *testing.T) {
	f := newSpeechFixture(t)
	chatID := f.newChat(t, "aloud")
	first := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Yes."})
	second := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "No."})
	f.speak(t, chatID, first.ID, "a1")
	f.limitMedia(t, 1)
	// What is there plays; a new part is refused before the provider is asked.
	if parts, asked := f.speak(t, chatID, first.ID, "a2"); len(parts) != 1 || len(asked) != 0 {
		t.Fatalf("parts %+v, asked %+v", parts, asked)
	}
	resp, _ := f.openActionSSE(t, chatID, "speech", map[string]any{"row_id": second.ID}, "a3")
	frames := readE2EFrames(t, resp, nil)
	var failure struct{ Code string }
	last := frames[len(frames)-1]
	if err := json.Unmarshal([]byte(last.Data), &failure); err != nil || last.Event != "error" || failure.Code != "media_limit" {
		t.Fatalf("job ended with %s: %s", last.Event, last.Data)
	}
	if len(f.bodies) != 0 {
		t.Fatalf("asked %+v", f.bodies)
	}
}

func TestNewProfilesStartWithTheDefaultMediaLimit(t *testing.T) {
	h := newHarness(t, harnessOptions{systemConfig: map[string]any{"media.new_profile_limit_bytes": 5 << 20}})
	admin := newJarClient(t)
	if own := h.setupAdmin(t, admin).Account.ID; own == "" {
		t.Fatal("no account")
	}
	create := h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "password": "password123"})
	create.expect(t, http.StatusOK)
	var out httpapi.AccountsResponse
	resp := h.jsonReq(t, admin, http.MethodGet, "/admin/accounts", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	for _, a := range out.Accounts {
		if want := map[string]int64{"bob": 5 << 20}[a.Username]; a.MediaLimitBytes != want {
			t.Fatalf("%s starts with %d, want %d", a.Username, a.MediaLimitBytes, want)
		}
		if a.Username != "bob" {
			continue
		}
		h.jsonReq(t, admin, http.MethodPatch, "/admin/accounts/"+a.ID,
			map[string]any{"expected_revision": a.Revision, "media_limit_bytes": -1}).expect(t, http.StatusBadRequest)
	}
}
