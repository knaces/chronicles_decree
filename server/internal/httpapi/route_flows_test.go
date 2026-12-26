package httpapi_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTemplatesImportAndBundledCharacters(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	call := func(method, path string, body any, status int, out any) {
		t.Helper()
		resp := h.jsonReq(t, client, method, path, body)
		resp.expect(t, status)
		if out != nil {
			resp.decode(t, out)
		}
	}

	// A new profile already has the templates, so one is deleted first.
	var library struct {
		Characters []struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Revision int64  `json:"revision"`
		} `json:"characters"`
	}
	call(http.MethodGet, "/characters", nil, http.StatusOK, &library)
	var list struct {
		Characters []struct {
			Name     string `json:"name"`
			Imported bool   `json:"imported"`
		} `json:"characters"`
	}
	call(http.MethodGet, "/library/templates", nil, http.StatusOK, &list)
	if len(library.Characters) == 0 || len(list.Characters) != len(library.Characters) || !list.Characters[0].Imported {
		t.Fatalf("library %+v, templates %+v", library, list)
	}
	gone := library.Characters[0]
	call(http.MethodDelete, "/characters/"+gone.ID, map[string]any{"expected_revision": gone.Revision}, http.StatusOK, nil)
	call(http.MethodGet, "/library/templates", nil, http.StatusOK, &list)
	name := ""
	for _, c := range list.Characters {
		if !c.Imported {
			name = c.Name
		}
	}
	pick := map[string]any{"characters": []string{name}}
	type tallied struct {
		Tally struct{ Added, Duplicate int } `json:"tally"`
	}
	var first, second tallied
	call(http.MethodPost, "/library/templates/import", pick, http.StatusOK, &first)
	call(http.MethodPost, "/library/templates/import", pick, http.StatusOK, &second)
	if first.Tally.Added != 1 || second.Tally.Added != 0 || second.Tally.Duplicate != 1 {
		t.Fatalf("imports = %+v, %+v", first, second)
	}
	call(http.MethodPost, "/library/templates/import", map[string]any{"mode": "merge"}, http.StatusBadRequest, nil)

	var made struct {
		Universe struct {
			ID string `json:"id"`
		} `json:"universe"`
	}
	call(http.MethodPost, "/universes", map[string]any{"name": "World", "data": map[string]any{
		"characters": []any{map[string]any{"key": "mira", "name": "Mira", "data": map[string]any{"personality": "bold"}}},
	}}, http.StatusOK, &made)
	add := "/universes/" + made.Universe.ID + "/characters/add"
	var added tallied
	call(http.MethodPost, add, map[string]any{"keys": []string{"mira"}}, http.StatusOK, &added)
	if added.Tally.Added != 1 {
		t.Fatalf("added = %+v", added)
	}
	call(http.MethodPost, "/universes/missing/characters/add", map[string]any{"keys": []string{"mira"}}, http.StatusNotFound, nil)
}

func TestBackupDetailAndSharedFileList(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPost, "/admin/backups", nil)
	resp.expect(t, http.StatusOK)
	var made struct {
		Backup struct{ Name string } `json:"backup"`
	}
	resp.decode(t, &made)
	resp = h.jsonReq(t, client, http.MethodGet, "/admin/backups/"+made.Backup.Name, nil)
	resp.expect(t, http.StatusOK)
	var detail struct {
		Backup   struct{ Name string } `json:"backup"`
		Manifest struct {
			Files []struct{ Path string } `json:"files"`
		} `json:"manifest"`
	}
	resp.decode(t, &detail)
	if detail.Backup.Name != made.Backup.Name || len(detail.Manifest.Files) == 0 {
		t.Fatalf("detail = %+v", detail)
	}
	h.jsonReq(t, client, http.MethodGet, "/admin/backups/missing", nil).expect(t, http.StatusNotFound)

	if err := os.MkdirAll(filepath.Join(h.dataDir, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.dataDir, "shared", "notes.md"), []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/shared-files", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"notes.md"`) {
		t.Fatalf("shared files = %s", resp.Body)
	}
	h.jsonReq(t, client, http.MethodGet, "/shared-files?root=elsewhere", nil).expect(t, http.StatusBadRequest)
}

func TestCacheIntentRoute(t *testing.T) {
	f := newE2EFixture(t)
	chatID := f.newChat(t, "Intent")
	body := map[string]any{"window_id": "w1", "visible": true, "interaction": "typing"}
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/cache/intent", body).expect(t, http.StatusNoContent)
	if !f.sp.CachePresenceActive(chatID) {
		t.Fatal("a typing window does not count as active")
	}
	body["interaction"] = "none"
	body["visible"] = false
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/cache/intent", body).expect(t, http.StatusNoContent)
	if f.sp.CachePresenceActive(chatID) {
		t.Fatal("a hidden window counts as active")
	}
	f.h.jsonReq(t, f.client, http.MethodPost, "/chats/missing/cache/intent", body).expect(t, http.StatusNotFound)
}

// The feed first gives what happened after the cursor, then what happens next.
func TestUIStateFeedReportsDelete(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	row := "/ui-state/ui1/layout/panel"
	h.jsonReq(t, client, http.MethodPut, row, map[string]any{"value": map[string]any{"open": true}}).expect(t, http.StatusOK)
	h.jsonReq(t, client, http.MethodGet, "/ui-state/events?after=-1", nil).expect(t, http.StatusBadRequest)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.ts.URL+"/ui-state/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	lines := bufio.NewScanner(resp.Body)
	next := func() (ev struct {
		Seq     int64
		Op, Key string
	}) {
		t.Helper()
		for lines.Scan() {
			if data, ok := strings.CutPrefix(lines.Text(), "data:"); ok && strings.Contains(data, `"seq"`) {
				if err := json.Unmarshal([]byte(data), &ev); err != nil {
					t.Fatal(err)
				}
				return ev
			}
		}
		t.Fatalf("feed ended: %v", lines.Err())
		return ev
	}
	put := next()
	h.jsonReq(t, client, http.MethodDelete, row, nil).expect(t, http.StatusOK)
	if gone := next(); put.Key != "panel" || gone.Key != "panel" || gone.Op != "delete" || gone.Seq <= put.Seq {
		t.Fatalf("events = %+v, %+v", put, gone)
	}
	h.jsonReq(t, client, http.MethodGet, row, nil).expect(t, http.StatusNotFound)
}
