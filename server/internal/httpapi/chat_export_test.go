package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/httpapi"
)

func TestChatExportAndLorebookCopy(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	created := createChatForTest(t, h, client, "Night Watch")

	resp := h.jsonReq(t, client, http.MethodPost, "/chats/"+created.ID+"/lorebooks", map[string]any{"name": "Notes"})
	resp.expect(t, http.StatusOK)
	var book httpapi.ChatLorebookResponse
	resp.decode(t, &book)
	base := "/chats/" + created.ID + "/lorebooks/" + book.Book.ID
	h.jsonReq(t, client, http.MethodPost, base+"/entries", map[string]any{
		"key": "gate", "position": 1, "spec": map[string]any{"description": "The gate is shut."},
	}).expect(t, http.StatusOK)

	resp = h.jsonReq(t, client, http.MethodGet, "/bundles/archive/chat/"+created.ID, nil)
	resp.expect(t, http.StatusOK)
	if got := resp.Header.Get("Content-Disposition"); got != `attachment; filename="chat_Night-Watch.tar.zst"` {
		t.Fatalf("archive disposition = %q", got)
	}
	manifest, files, err := bundle.Read(bytes.NewReader(resp.Body), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("read archive: %v", err)
	}
	if manifest.Kind != "chat" || len(files) != 1 || files[0].Path != "chat_Night-Watch/chat.json" {
		t.Fatalf("manifest = %+v", manifest)
	}
	var doc struct {
		Lorebooks []struct {
			Name    string            `json:"name"`
			Entries []json.RawMessage `json:"entries"`
		} `json:"lorebooks"`
		Settings map[string]any  `json:"settings"`
		Party    json.RawMessage `json:"party"`
	}
	if err := json.Unmarshal(files[0].Data, &doc); err != nil {
		t.Fatalf("decode chat.json: %v", err)
	}
	if len(doc.Lorebooks) != 1 || len(doc.Lorebooks[0].Entries) != 1 || len(doc.Party) == 0 {
		t.Fatalf("chat.json = %s", files[0].Data)
	}
	if _, ok := doc.Settings["connection_id"]; ok {
		t.Fatal("chat.json carries a connection reference")
	}

	resp = h.jsonReq(t, client, http.MethodGet, base+"/export", nil)
	resp.expect(t, http.StatusOK)
	if got := resp.Header.Get("Content-Disposition"); got != `attachment; filename="lorebook_Notes.json"` {
		t.Fatalf("lorebook disposition = %q", got)
	}
	if !strings.Contains(string(resp.Body), "The gate is shut.") {
		t.Fatalf("lorebook export = %s", resp.Body)
	}

	for _, action := range []string{"added", "duplicate"} {
		resp = h.jsonReq(t, client, http.MethodPost, base+"/copy", nil)
		resp.expect(t, http.StatusOK)
		var copied httpapi.BundleImportResponse
		resp.decode(t, &copied)
		if len(copied.Results) != 1 || string(copied.Results[0].Action) != action {
			t.Fatalf("copy = %s, want %s", resp.Body, action)
		}
	}

	h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/lorebooks/missing/export", nil).
		expect(t, http.StatusNotFound)
}
