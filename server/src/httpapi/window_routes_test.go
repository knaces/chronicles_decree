package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestTurnPullWindowsAndFilters(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat = %d", res.StatusCode)
	}
	res.Body.Close()

	for _, body := range []string{
		`{"role":"user","member":0,"text":"alpha prompt"}`,
		`{"role":"assistant","member":0,"text":"alpha reply"}`,
		`{"role":"user","member":0,"text":"beta prompt"}`,
		`{"role":"assistant","member":0,"text":"beta reply"}`,
	} {
		appended := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns", body)
		if appended.StatusCode != http.StatusCreated {
			appended.Body.Close()
			t.Fatalf("append turn = %d", appended.StatusCode)
		}
		appended.Body.Close()
	}

	var newest struct {
		Turns      []map[string]any `json:"turns"`
		HasMore    bool             `json:"has_more"`
		NextBefore float64          `json:"next_before"`
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns?limit=2", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("newest window = %d", res.StatusCode)
	}
	if err := json.NewDecoder(res.Body).Decode(&newest); err != nil {
		t.Fatalf("decode newest: %v", err)
	}
	res.Body.Close()
	if len(newest.Turns) != 2 || !newest.HasMore {
		t.Fatalf("newest = %d has_more=%v", len(newest.Turns), newest.HasMore)
	}
	if newest.Turns[0]["text"] != "beta prompt" || newest.Turns[1]["text"] != "beta reply" {
		t.Fatalf("newest order = %v", newest.Turns)
	}
	if newest.NextBefore <= 0 {
		t.Fatalf("next_before = %v", newest.NextBefore)
	}

	var older struct {
		Turns      []map[string]any `json:"turns"`
		HasMore    bool             `json:"has_more"`
		NextBefore float64          `json:"next_before"`
	}
	res = doJSON(t, http.MethodGet,
		ts.URL+"/chats/1/turns?limit=2&before="+itoaFloat(newest.NextBefore), "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("older window = %d", res.StatusCode)
	}
	_ = json.NewDecoder(res.Body).Decode(&older)
	res.Body.Close()
	if len(older.Turns) != 2 || older.HasMore {
		t.Fatalf("older = %d has_more=%v", len(older.Turns), older.HasMore)
	}
	if older.Turns[0]["text"] != "alpha prompt" || older.Turns[1]["text"] != "alpha reply" {
		t.Fatalf("older order = %v", older.Turns)
	}

	var filtered struct {
		Turns []map[string]any `json:"turns"`
	}
	res = doJSON(t, http.MethodGet,
		ts.URL+"/chats/1/turns?limit=50&role=assistant&q=alpha", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("filtered window = %d", res.StatusCode)
	}
	_ = json.NewDecoder(res.Body).Decode(&filtered)
	res.Body.Close()
	if len(filtered.Turns) != 1 || filtered.Turns[0]["text"] != "alpha reply" {
		t.Fatalf("filtered turns = %v", filtered.Turns)
	}

	if r := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns?limit=0", ""); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("limit=0 status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns?role=narrator", ""); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("bad role status = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Images use the same cursor envelope.
	var images struct {
		Images     []any   `json:"images"`
		HasMore    bool    `json:"has_more"`
		NextBefore float64 `json:"next_before"`
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/chats/1/images?limit=1", "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("images window = %d", res.StatusCode)
	}
	_ = json.NewDecoder(res.Body).Decode(&images)
	res.Body.Close()
	if len(images.Images) != 0 || images.HasMore {
		t.Fatalf("empty images window = %+v", images)
	}
}

func itoaFloat(v float64) string {
	// Positions are integer-spaced in these tests; avoid exponent notation.
	return jsonNumber(v)
}

func jsonNumber(v float64) string {
	b, _ := json.Marshal(v)
	return string(b)
}
