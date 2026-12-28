package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// TestLibraryRoutesForEveryKind drives create, update, list, duplicate, export,
// import and delete over HTTP for every library kind.
func TestLibraryRoutesForEveryKind(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	for _, tc := range []struct {
		path, kind, field, list string
		body                    map[string]any
	}{
		{"/universes", "universe", "universe", "universes", map[string]any{"name": "World"}},
		{"/characters", "character", "character", "characters", map[string]any{"name": "Rowan"}},
		{"/lorebooks", "lorebook", "lorebook", "lorebooks", map[string]any{"name": "Lore"}},
		{"/promptbook", "promptbook", "entry", "entries", map[string]any{"name": "Style", "placement": "instruction", "text": "Be brief."}},
		{"/quick-replies", "quick_reply", "entry", "entries", map[string]any{"name": "Hello", "text": "hi"}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			call := func(method, path string, body any, status int) map[string]json.RawMessage {
				t.Helper()
				out := map[string]json.RawMessage{}
				resp := h.jsonReq(t, client, method, path, body)
				resp.expect(t, status)
				resp.decode(t, &out)
				return out
			}
			entity := func(out map[string]json.RawMessage) (e struct {
				ID       string   `json:"id"`
				Tags     []string `json:"tags"`
				Revision int64    `json:"revision"`
			}) {
				t.Helper()
				if err := json.Unmarshal(out[tc.field], &e); err != nil || e.ID == "" {
					t.Fatalf("%s = %s, %v", tc.field, out[tc.field], err)
				}
				return e
			}
			count := func() int {
				t.Helper()
				var items []json.RawMessage
				if err := json.Unmarshal(call(http.MethodGet, tc.path, nil, http.StatusOK)[tc.list], &items); err != nil {
					t.Fatal(err)
				}
				return len(items)
			}

			before := count()
			made := entity(call(http.MethodPost, tc.path, tc.body, http.StatusOK))
			update := map[string]any{"expected_revision": made.Revision, "tags": []string{"kept"}}
			for k, v := range tc.body {
				update[k] = v
			}
			changed := entity(call(http.MethodPut, tc.path+"/"+made.ID, update, http.StatusOK))
			if changed.ID != made.ID || len(changed.Tags) != 1 || changed.Tags[0] != "kept" {
				t.Fatalf("updated = %+v", changed)
			}
			call(http.MethodPut, tc.path+"/"+made.ID, update, http.StatusConflict) // stale revision

			double := entity(call(http.MethodPost, tc.path+"/"+made.ID+"/duplicate", map[string]any{}, http.StatusOK))
			if double.ID == made.ID || count() != before+2 {
				t.Fatalf("duplicate = %+v, %d items", double, count())
			}

			resp := h.jsonReq(t, client, http.MethodGet, "/bundles/export/"+tc.kind+"/"+made.ID, nil)
			resp.expect(t, http.StatusOK)
			if got := resp.Header.Get("Content-Disposition"); !strings.HasPrefix(got, "attachment; filename=") {
				t.Fatalf("Content-Disposition = %q", got)
			}
			bundle := json.RawMessage(resp.Body)

			call(http.MethodDelete, tc.path+"/"+made.ID, map[string]any{"expected_revision": made.Revision}, http.StatusConflict)
			call(http.MethodDelete, tc.path+"/"+made.ID, map[string]any{"expected_revision": changed.Revision}, http.StatusOK)
			call(http.MethodDelete, tc.path+"/"+double.ID, map[string]any{"expected_revision": double.Revision}, http.StatusOK)
			if got := count(); got != before {
				t.Fatalf("%d items after delete, want %d", got, before)
			}

			var tally struct{ Added, Duplicate int }
			for range 2 {
				if err := json.Unmarshal(call(http.MethodPost, "/bundles/import", map[string]any{"bundle": bundle}, http.StatusOK)["tally"], &tally); err != nil {
					t.Fatal(err)
				}
			}
			if tally.Added != 0 || tally.Duplicate != 1 || count() != before+1 {
				t.Fatalf("second import = %+v, %d items", tally, count())
			}
			call(http.MethodPost, "/bundles/import", map[string]any{"bundle": bundle, "mode": "merge"}, http.StatusBadRequest)
		})
	}
}

func TestReorderQuickReplies(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	type reply struct {
		ID   string `json:"id"`
		Text string `json:"text"`
	}
	ids := map[string]string{}
	for _, text := range []string{"one", "two", "three"} {
		var out struct{ Entry reply }
		resp := h.jsonReq(t, client, http.MethodPost, "/quick-replies", map[string]any{"name": text, "text": text})
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		ids[text] = out.Entry.ID
	}
	h.jsonReq(t, client, http.MethodPost, "/quick-replies/reorder", map[string]any{"ids": []string{ids["three"], ids["one"]}}).expect(t, http.StatusOK)
	var out struct{ Entries []reply }
	resp := h.jsonReq(t, client, http.MethodGet, "/quick-replies", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	var order []string
	for _, e := range out.Entries {
		if ids[e.Text] != "" { // the shipped ones stand among them
			order = append(order, e.Text)
		}
	}
	if got := strings.Join(order, " "); got != "three one two" {
		t.Fatalf("order = %s", got)
	}
}
