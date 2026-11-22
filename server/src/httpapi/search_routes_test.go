package httpapi_test

import (
	"net/http"
	"testing"
)

func TestSearchRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA","name":"Search story"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create chat: %d", res.StatusCode)
	}
	res.Body.Close()

	for _, body := range []string{
		`{"role":"user","member":0,"text":"A red dragon guards the pass."}`,
		`{"role":"assistant","text":"The dragon opens one eye."}`,
		`{"role":"user","member":0,"text":"A quiet morning."}`,
	} {
		r := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns", body)
		if r.StatusCode != http.StatusOK && r.StatusCode != http.StatusCreated {
			t.Fatalf("append turn: %d", r.StatusCode)
		}
		r.Body.Close()
	}

	res = doJSON(t, http.MethodGet, ts.URL+"/search?q=dragon", "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("search status = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	hits, ok := body["hits"].([]any)
	if !ok || len(hits) != 2 {
		t.Fatalf("hits = %v", body["hits"])
	}
	first := hits[0].(map[string]any)
	if first["chat_name"] != "Search story" || first["snippet"] == "" {
		t.Fatalf("first hit = %v", first)
	}
	if body["chats_searched"].(float64) != 1 {
		t.Fatalf("chats_searched = %v", body["chats_searched"])
	}

	res2 := doJSON(t, http.MethodGet, ts.URL+"/search?q=dragon&role=user", "")
	defer res2.Body.Close()
	roleBody := decodeBody(t, res2)
	if len(roleBody["hits"].([]any)) != 1 {
		t.Fatalf("role-filtered hits = %v", roleBody["hits"])
	}

	bad := doJSON(t, http.MethodGet, ts.URL+`/search?q=%22unterminated`, "")
	defer bad.Body.Close()
	if bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad query status = %d, want 400", bad.StatusCode)
	}

	scope := doJSON(t, http.MethodGet, ts.URL+"/search?q=dragon&scope=chat", "")
	defer scope.Body.Close()
	if scope.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing chat scope status = %d, want 400", scope.StatusCode)
	}
}
