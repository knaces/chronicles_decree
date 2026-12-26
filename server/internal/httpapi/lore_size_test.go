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
