package httpapi_test

import (
	"net/http"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

func TestSharedFolderUploadExportImport(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)
	resp := h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "is_admin": false, "invite": true,
	})
	resp.expect(t, http.StatusOK)
	var created accountEnvelope
	resp.decode(t, &created)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts/"+created.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &inv)
	bob := newJarClient(t)
	h.jsonReq(t, bob, http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "bobpassword",
	}).expect(t, http.StatusOK)

	put := func(client *http.Client, path, body string, status int) {
		t.Helper()
		h.request(t, client, http.MethodPut, path, []byte(body), "application/octet-stream", nil).expect(t, status)
	}
	put(admin, "/shared-files/notes.md", "one", http.StatusOK)
	put(bob, "/shared-files/notes.md", "two", http.StatusConflict)
	put(bob, "/shared-files/notes.md?overwrite=true", "two", http.StatusForbidden)
	put(admin, "/shared-files/notes.md?overwrite=true", "two", http.StatusOK)
	put(bob, "/shared-files/mine.md?root=profile", "a", http.StatusOK)
	put(bob, "/shared-files/mine.md?root=profile&overwrite=true", "b", http.StatusOK)
	put(bob, "/shared-files/CON.md", "x", http.StatusBadRequest)
	h.request(t, bob, http.MethodPost, "/shared-files/notes.md/import", nil, "", nil).expect(t, http.StatusBadRequest)

	del := func(client *http.Client, path string, status int) {
		t.Helper()
		h.request(t, client, http.MethodDelete, path, nil, "", nil).expect(t, status)
	}
	del(bob, "/shared-files/notes.md", http.StatusForbidden)
	del(admin, "/shared-files/notes.md", http.StatusOK)
	del(admin, "/shared-files/notes.md", http.StatusNotFound)
	del(bob, "/shared-files/mine.md?root=profile", http.StatusOK)
	del(bob, "/shared-files/CON.md?root=profile", http.StatusBadRequest)

	// Admin exports to the public folder; bob imports it.
	resp = h.jsonReq(t, admin, http.MethodPost, "/lorebooks", map[string]any{"name": "Shared Book"})
	resp.expect(t, http.StatusOK)
	var book httpapi.LorebookResponse
	resp.decode(t, &book)
	export := map[string]any{"kind": "lorebook", "id": book.Lorebook.ID}
	resp = h.jsonReq(t, admin, http.MethodPost, "/shared-files/export", export)
	resp.expect(t, http.StatusOK)
	var file httpapi.SharedFileResponse
	resp.decode(t, &file)
	h.jsonReq(t, admin, http.MethodPost, "/shared-files/export", export).expect(t, http.StatusConflict)
	resp = h.jsonReq(t, bob, http.MethodPost, "/shared-files/"+file.File.Name+"/import", nil)
	resp.expect(t, http.StatusOK)
	var imported httpapi.BundleImportResponse
	resp.decode(t, &imported)
	if len(imported.Results) != 1 {
		t.Fatalf("import results = %+v", imported)
	}
}
