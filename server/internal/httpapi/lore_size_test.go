package httpapi_test

import (
	"net/http"
	"testing"

	"chronicles-decree/server/internal/lore"
)

// Library and chat lorebooks both say what they hold, and every entry save
// answers with the book's new size.
func TestLorebookSizes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	chat := createChatForTest(t, h, client, "Sizes")

	type book struct {
		ID   string         `json:"id"`
		Size *lore.BookSize `json:"size"`
	}
	for _, tc := range []struct{ name, base, envelope string }{
		{"library", "/lorebooks", "lorebook"},
		{"chat", "/chats/" + chat.ID + "/lorebooks", "book"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			send := func(method, path string, body, out any) {
				t.Helper()
				resp := h.jsonReq(t, client, method, tc.base+path, body)
				resp.expect(t, http.StatusOK)
				resp.decode(t, out)
			}
			groups := func(size *lore.BookSize) [3]int {
				t.Helper()
				if size == nil {
					t.Fatal("no size in the response")
				}
				return [3]int{size.Entries, size.AlwaysEntries, size.IgnoreBudgetEntries}
			}

			created := map[string]book{}
			send(http.MethodPost, "", map[string]any{"name": "Harbor"}, &created)
			id := created[tc.envelope].ID
			if got := groups(created[tc.envelope].Size); got != [3]int{} {
				t.Fatalf("new book = %v, want empty", got)
			}

			var saved struct {
				Entry struct {
					ID       string `json:"id"`
					Revision int64  `json:"revision"`
				} `json:"entry"`
				Size *lore.BookSize `json:"size"`
			}
			add := func(key string, spec map[string]any) {
				t.Helper()
				send(http.MethodPost, "/"+id+"/entries", map[string]any{"key": key, "position": 0, "spec": spec}, &saved)
			}
			add("fog", map[string]any{"description": "Fog hides the harbor every night."})
			first := *saved.Size
			add("curse", map[string]any{
				"description": "Nobody leaves the town.", "ignore_budget": true,
				"match": map[string]any{"keyword": map[string]any{"list": []string{"leave"}}},
			})
			second := *saved.Size
			if got := groups(&second); got != [3]int{2, 1, 1} {
				t.Fatalf("groups = %v, want 2 entries, 1 always active, 1 ignoring the budget", got)
			}
			if first.Tokens <= 0 || second.Tokens <= first.Tokens || second.IgnoreBudgetTokens <= 0 {
				t.Fatalf("tokens did not grow: %+v then %+v", first, second)
			}

			listed := map[string][]book{}
			resp := h.jsonReq(t, client, http.MethodGet, tc.base, nil)
			resp.expect(t, http.StatusOK)
			resp.decode(t, &listed)
			found := false
			for _, item := range listed[tc.envelope+"s"] {
				if item.ID == id {
					found = true
					if got := groups(item.Size); got != [3]int{2, 1, 1} {
						t.Fatalf("listed groups = %v", got)
					}
				}
			}
			if !found {
				t.Fatalf("book %s is not listed", id)
			}

			send(http.MethodPut, "/"+id+"/entries/"+saved.Entry.ID, map[string]any{
				"expected_revision": saved.Entry.Revision, "key": "curse", "position": 0,
				"spec": map[string]any{"description": "Nobody leaves the town.", "enabled": false, "ignore_budget": true},
			}, &saved)
			if got := groups(saved.Size); got != [3]int{2, 1, 0} {
				t.Fatalf("after switching off = %v, want it only in the total", got)
			}
			var deleted struct {
				Size *lore.BookSize `json:"size"`
			}
			send(http.MethodDelete, "/"+id+"/entries/"+saved.Entry.ID,
				map[string]any{"expected_revision": saved.Entry.Revision}, &deleted)
			if got := groups(deleted.Size); got != [3]int{1, 1, 0} {
				t.Fatalf("after the delete = %v", got)
			}
		})
	}
}

// A universe says what its own lorebook holds in every read; one without
// entries has no size.
func TestUniverseLorebookSize(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	type card struct {
		ID   string         `json:"id"`
		Size *lore.BookSize `json:"lorebook_size"`
	}
	create := func(name string, lorebook []map[string]any) card {
		t.Helper()
		var out struct {
			Universe card `json:"universe"`
		}
		resp := h.jsonReq(t, client, http.MethodPost, "/universes", map[string]any{
			"name": name, "data": map[string]any{"lorebook": lorebook},
		})
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		return out.Universe
	}
	bare := create("bare", nil)
	if bare.Size != nil {
		t.Fatalf("no lorebook, but size = %+v", bare.Size)
	}
	full := create("harbor", []map[string]any{
		{"key": "fog", "spec": map[string]any{"description": "Fog hides the harbor every night."}},
		{"key": "curse", "spec": map[string]any{
			"description": "Nobody leaves the town.", "ignore_budget": true,
			"match": map[string]any{"keyword": map[string]any{"list": []string{"leave"}}},
		}},
	})

	var one struct {
		Universe card `json:"universe"`
	}
	resp := h.jsonReq(t, client, http.MethodGet, "/universes/"+full.ID, nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &one)
	var list struct {
		Universes []card `json:"universes"`
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/universes", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &list)
	reads := []card{full, one.Universe}
	for _, item := range list.Universes {
		if item.ID == full.ID {
			reads = append(reads, item)
		}
	}
	if len(reads) != 3 {
		t.Fatal("the universe is not listed")
	}
	for _, read := range reads {
		size := read.Size
		if size == nil || size.Entries != 2 || size.AlwaysEntries != 1 || size.IgnoreBudgetEntries != 1 || size.Tokens <= 0 {
			t.Fatalf("size = %+v, want 2 entries, 1 always active, 1 ignoring the budget", size)
		}
	}
}
