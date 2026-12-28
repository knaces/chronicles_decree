package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestDuplicateAndAccountProfileRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	post := func(path string, body any) map[string]map[string]any {
		t.Helper()
		resp := h.jsonReq(t, client, http.MethodPost, path, body)
		resp.expect(t, http.StatusOK)
		var out map[string]map[string]any
		resp.decode(t, &out)
		return out
	}

	reply := post("/quick-replies", map[string]any{"name": "Hello", "text": "hi", "shortcut": "/hello"})["entry"]
	replyCopy := post("/quick-replies/"+reply["id"].(string)+"/duplicate", map[string]any{})["entry"]
	if replyCopy["id"] == reply["id"] || replyCopy["shortcut"] != "" || replyCopy["text"] != "hi" || replyCopy["display_name"] != "Hello" {
		t.Fatalf("quick reply copy = %v", replyCopy)
	}

	sheet := post("/characters", map[string]any{"name": "Rowan"})["character"]
	sheetCopy := post("/characters/"+sheet["id"].(string)+"/duplicate", map[string]any{})["character"]
	if sheetCopy["id"] == sheet["id"] || sheetCopy["name"] == sheet["name"] || sheetCopy["display_name"] != "Rowan" {
		t.Fatalf("character copy = %v", sheetCopy)
	}

	h.jsonReq(t, client, http.MethodPut, "/secrets/dup-secret", map[string]any{"value": "sk-dup"}).expect(t, http.StatusOK)
	apiRow := post("/apis", map[string]any{
		"name": "Local", "protocol": "openrouter", "base_url": "http://127.0.0.1:1/api/v1",
		"endpoint_mode": "api", "auth_mode": "bearer", "secret_name": "dup-secret",
	})["api"]
	conn := post("/connections", map[string]any{
		"name": "Main", "type": "chat", "api_id": apiRow["id"], "model": "m", "context_size": 4096,
	})["connection"]
	resp := h.jsonReq(t, client, http.MethodPost, "/connections/"+conn["id"].(string)+"/duplicate", map[string]any{})
	resp.expect(t, http.StatusOK)
	if strings.Contains(string(resp.Body), "sk-dup") {
		t.Fatalf("secret exposed: %s", resp.Body)
	}
	var connCopy map[string]map[string]any
	resp.decode(t, &connCopy)
	got := connCopy["connection"]
	if got["id"] == conn["id"] || got["name"] != "Main (copy)" || got["api_id"] != apiRow["id"] || got["model"] != "m" {
		t.Fatalf("connection copy = %v", got)
	}
	h.jsonReq(t, client, http.MethodPost, "/connections/missing/duplicate", map[string]any{}).expect(t, http.StatusNotFound)
}
