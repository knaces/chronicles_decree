package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// TestFavoriteRoutes pins the per-chat starred lorebook list: add, list,
// reorder, and remove.
func TestFavoriteRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		t.Fatalf("create session: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	spec := `{"description":"The gate is sealed.","transient":true,"ignore_budget":true,"on_turn_count":1,"priority":10000}`
	for _, name := range []string{"gate", "harbor"} {
		res := doJSON(t, http.MethodPost,
			ts.URL+"/lorebook/entry?scope=chat&chat=1&entry="+name, spec)
		if res.StatusCode != http.StatusCreated {
			res.Body.Close()
			t.Fatalf("create entry %s = %d", name, res.StatusCode)
		}
		res.Body.Close()
	}

	type favorite struct {
		ID    int64  `json:"id"`
		Scope string `json:"scope"`
		Book  string `json:"book"`
		Name  string `json:"name"`
		Spec  struct {
			Description string `json:"description"`
		} `json:"spec"`
	}
	add := func(name string) favorite {
		res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/favorites",
			`{"scope":"chat","book":"1","entry":"`+name+`"}`)
		defer res.Body.Close()
		if res.StatusCode != http.StatusCreated {
			t.Fatalf("star %s = %d", name, res.StatusCode)
		}
		var out favorite
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatalf("decode star: %v", err)
		}
		return out
	}
	list := func() []favorite {
		res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/favorites", "")
		defer res.Body.Close()
		var out struct {
			Favorites []favorite `json:"favorites"`
		}
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatalf("decode favorites: %v", err)
		}
		return out.Favorites
	}

	first := add("gate")
	second := add("harbor")
	if first.Spec.Description == "" || first.Scope != "chat" || first.Book != "1" {
		t.Fatalf("favorite = %+v", first)
	}
	if got := list(); len(got) != 2 || got[0].Name != "gate" {
		t.Fatalf("favorites = %+v", got)
	}

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/favorites/reorder",
		`{"ids":[`+itoa(second.ID)+`,`+itoa(first.ID)+`]}`); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("reorder = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if got := list(); len(got) != 2 || got[0].Name != "harbor" {
		t.Fatalf("reordered favorites = %+v", got)
	}

	if res := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/favorites/"+itoa(first.ID), ""); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("unstar = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if got := list(); len(got) != 1 || got[0].Name != "harbor" {
		t.Fatalf("after unstar = %+v", got)
	}

	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/favorites",
		`{"scope":"chat","book":"1","entry":"missing"}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("star missing = %d, want 400", res.StatusCode)
	} else {
		res.Body.Close()
	}
}
