package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
)

func newSharedServer(t *testing.T) (*httptest.Server, string, string) {
	t.Helper()
	deps := newTestDeps(t, writeFixtureTree(t))
	deps.SharedDir = filepath.Join(t.TempDir(), "shared")
	deps.ProfileSharedDir = filepath.Join(t.TempDir(), "profile-shared")
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	return httptest.NewServer(mux), deps.SharedDir, deps.ProfileSharedDir
}

func uploadShared(t *testing.T, url, body string) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, url, strings.NewReader(body))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("upload %s: status %d", url, res.StatusCode)
	}
}

func getSharedText(t *testing.T, url string) string {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatalf("get %s: %v", url, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("get %s: status %d", url, res.StatusCode)
	}
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read %s: %v", url, err)
	}
	return string(body)
}

// TestProfileSharedFolderIsIsolated pins FEAT-02: the profile folder follows
// the same upload/list/get/delete rules but never shares files with the public
// system folder.
func TestProfileSharedFolderIsIsolated(t *testing.T) {
	t.Parallel()
	server, _, _ := newSharedServer(t)
	defer server.Close()

	uploadShared(t, server.URL+"/shared?name=note.txt", "public")
	uploadShared(t, server.URL+"/shared/private?name=note.txt", "private")

	if got := getSharedText(t, server.URL+"/shared/note.txt"); got != "public" {
		t.Fatalf("public note = %q", got)
	}
	if got := getSharedText(t, server.URL+"/shared/private/note.txt"); got != "private" {
		t.Fatalf("private note = %q", got)
	}

	// Each listing sees only its own file.
	if files := decodeBody(t, mustGet(t, server.URL+"/shared")); len(files["files"].([]any)) != 1 {
		t.Fatalf("public list = %+v", files)
	}
	if files := decodeBody(t, mustGet(t, server.URL+"/shared/private")); len(files["files"].([]any)) != 1 {
		t.Fatalf("private list = %+v", files)
	}

	// Delete the private copy; the public copy survives.
	req, _ := http.NewRequest(http.MethodDelete, server.URL+"/shared/private/note.txt", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("delete: %v", err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete status = %d", res.StatusCode)
	}
	if got := getSharedText(t, server.URL+"/shared/note.txt"); got != "public" {
		t.Fatalf("public note after private delete = %q", got)
	}
	if res, err := http.Get(server.URL + "/shared/private/note.txt"); err != nil {
		t.Fatalf("get deleted: %v", err)
	} else {
		_ = res.Body.Close()
		if res.StatusCode != http.StatusNotFound {
			t.Fatalf("deleted private note status = %d", res.StatusCode)
		}
	}
}

func mustGet(t *testing.T, url string) *http.Response {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatalf("get %s: %v", url, err)
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		t.Fatalf("get %s: status %d", url, res.StatusCode)
	}
	return res
}
