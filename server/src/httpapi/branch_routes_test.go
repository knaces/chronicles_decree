// Chat branching route tests.
package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// TestBranchRoute pins POST /chats/{id}/branch: a new named chat with the
// story through the chosen turn.
func TestBranchRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	var firstID int64
	for _, text := range []string{"one", "two"} {
		res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/turns",
			`{"role":"user","member":0,"text":"`+text+`"}`)
		if res.StatusCode != http.StatusCreated {
			res.Body.Close()
			t.Fatalf("append turn = %d", res.StatusCode)
		}
		var window struct {
			Turns []struct {
				ID int64 `json:"id"`
			} `json:"turns"`
		}
		if err := json.NewDecoder(res.Body).Decode(&window); err != nil {
			t.Fatalf("decode turns: %v", err)
		}
		res.Body.Close()
		if firstID == 0 {
			firstID = window.Turns[0].ID
		}
	}

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/branch",
		`{"turn_id":`+itoa(firstID)+`,"name":"The other path"}`)
	if res.StatusCode != http.StatusCreated {
		body, _ := json.Marshal(decodeBody(t, res))
		res.Body.Close()
		t.Fatalf("branch = %d: %s", res.StatusCode, body)
	}
	var info struct {
		ID         int64  `json:"id"`
		Name       string `json:"name"`
		BranchOf   int64  `json:"branch_of"`
		BranchTurn int64  `json:"branch_turn"`
	}
	if err := json.NewDecoder(res.Body).Decode(&info); err != nil {
		t.Fatalf("decode branch: %v", err)
	}
	res.Body.Close()
	if info.ID == 1 || info.Name != "The other path" || info.BranchOf != 1 || info.BranchTurn != firstID {
		t.Fatalf("branch info = %+v", info)
	}

	// The new chat has one turn; the source still has two.
	branchTurns := doJSON(t, http.MethodGet, ts.URL+"/chats/"+itoa(info.ID)+"/turns", "")
	var window struct {
		Turns []struct {
			Text string `json:"text"`
		} `json:"turns"`
	}
	if err := json.NewDecoder(branchTurns.Body).Decode(&window); err != nil {
		t.Fatalf("decode branch turns: %v", err)
	}
	branchTurns.Body.Close()
	if len(window.Turns) != 1 || window.Turns[0].Text != "one" {
		t.Fatalf("branch turns = %+v", window.Turns)
	}

	// Both chats appear with names.
	list := doJSON(t, http.MethodGet, ts.URL+"/chats", "")
	var chats struct {
		Chats []struct {
			ID   int64  `json:"id"`
			Name string `json:"name"`
		} `json:"chats"`
	}
	if err := json.NewDecoder(list.Body).Decode(&chats); err != nil {
		t.Fatalf("decode chats: %v", err)
	}
	list.Body.Close()
	if len(chats.Chats) != 2 {
		t.Fatalf("chats = %+v", chats.Chats)
	}
	names := map[int64]string{}
	for _, c := range chats.Chats {
		names[c.ID] = c.Name
	}
	if names[1] != "CYOA" || names[info.ID] != "The other path" {
		t.Fatalf("names = %+v", names)
	}

	// Bad turn ids are 400s.
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/branch", `{"turn_id":9999}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("unknown turn = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/branch", `{}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("missing turn = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
}
