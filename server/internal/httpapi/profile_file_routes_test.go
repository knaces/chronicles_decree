package httpapi_test

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/profilefile"
)

func TestProfileFileRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	createChatForTest(t, h, client, "Night Watch")

	resp := h.jsonReq(t, client, http.MethodPost, "/profile/export", map[string]any{"parts": []string{"connections", "keys"}, "password": "wrong"})
	resp.expect(t, http.StatusBadRequest)
	h.jsonReq(t, client, http.MethodPost, "/profile/export", map[string]any{"parts": []string{"pictures"}}).expect(t, http.StatusBadRequest)

	resp = h.jsonReq(t, client, http.MethodPost, "/profile/export", map[string]any{"parts": []string{"settings", "chats"}})
	resp.expect(t, http.StatusOK)
	if got := resp.Header.Get("Content-Disposition"); !strings.HasPrefix(got, `attachment; filename="chronicles_profile_`) {
		t.Fatalf("disposition = %q", got)
	}
	if got := resp.Header.Get("X-Left-Out"); got != "" {
		t.Fatalf("left out = %q", got)
	}
	file := resp.Body

	resp = h.request(t, client, http.MethodPost, "/profile/import/preview", file, "application/zip", nil)
	resp.expect(t, http.StatusOK)
	var preview profilefile.ProfileFilePreview
	resp.decode(t, &preview)
	if len(preview.Parts) != 2 || preview.Parts[1] != (profilefile.ProfilePartCount{Part: "chats", Count: 1}) {
		t.Fatalf("preview = %+v", preview)
	}
	resp = h.request(t, client, http.MethodPost, "/profile/import?parts=chats&mode=skip", file, "application/zip", nil)
	resp.expect(t, http.StatusOK)
	var res profilefile.ProfileImportResult
	resp.decode(t, &res)
	if len(res.Parts) != 1 || res.Parts[0].Tally.Skipped != 1 {
		t.Fatalf("result = %+v", res)
	}
	h.request(t, client, http.MethodPost, "/profile/import?parts=chats", []byte("{}"), "application/zip", nil).expect(t, http.StatusBadRequest)
	h.request(t, newRawClient(), http.MethodPost, "/profile/import/preview", file, "application/zip", nil).expect(t, http.StatusUnauthorized)

	users, err := os.ReadDir(filepath.Join(h.userDir(""), ""))
	if err != nil {
		t.Fatal(err)
	}
	for _, user := range users {
		left, _ := filepath.Glob(filepath.Join(h.userDir(user.Name()), "profile-file-*"))
		if len(left) > 0 {
			t.Errorf("left behind: %v", left)
		}
	}
}
