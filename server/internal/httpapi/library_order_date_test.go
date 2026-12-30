package httpapi_test

import (
	"net/http"
	"testing"

	"chronicles-decree/server/internal/identity"
)

func TestLorebookEntriesReorderHTTP(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPost, "/lorebooks", map[string]any{"name": "Reorder LB"})
	resp.expect(t, http.StatusOK)
	var bookResp struct {
		Lorebook struct {
			ID       string `json:"id"`
			Revision int64  `json:"revision"`
		} `json:"lorebook"`
	}
	resp.decode(t, &bookResp)
	bookID := bookResp.Lorebook.ID
	if bookID == "" || bookResp.Lorebook.Revision < 1 {
		t.Fatalf("created lorebook = %+v", bookResp.Lorebook)
	}

	entryIDs := make([]string, 0, 3)
	for _, key := range []string{"a", "b", "c"} {
		resp = h.jsonReq(t, client, http.MethodPost, "/lorebooks/"+bookID+"/entries", map[string]any{
			"key": key,
			"spec": map[string]any{
				"description": "entry " + key,
			},
		})
		resp.expect(t, http.StatusOK)
		var entryResp struct {
			Entry struct {
				ID string `json:"id"`
			} `json:"entry"`
		}
		resp.decode(t, &entryResp)
		if entryResp.Entry.ID == "" {
			t.Fatalf("entry %s missing id: %s", key, string(resp.Body))
		}
		entryIDs = append(entryIDs, entryResp.Entry.ID)
	}
	wantOrder := []string{entryIDs[2], entryIDs[0], entryIDs[1]}

	resp = h.jsonReq(t, client, http.MethodPost, "/lorebooks/"+bookID+"/entries/reorder", map[string]any{
		"expected_revision": bookResp.Lorebook.Revision,
		"entry_ids":         wantOrder,
	})
	resp.expect(t, http.StatusOK)
	var reordered struct {
		Entries []struct {
			ID       string `json:"id"`
			Key      string `json:"key"`
			Position int    `json:"position"`
		} `json:"entries"`
	}
	resp.decode(t, &reordered)
	if len(reordered.Entries) != 3 {
		t.Fatalf("reordered entries = %+v", reordered.Entries)
	}
	for i, want := range wantOrder {
		if reordered.Entries[i].ID != want || reordered.Entries[i].Position != i {
			t.Fatalf("reordered[%d] = %+v, want id %s position %d", i, reordered.Entries[i], want, i)
		}
	}
	if reordered.Entries[0].Key != "c" || reordered.Entries[1].Key != "a" || reordered.Entries[2].Key != "b" {
		t.Fatalf("reordered keys = %+v", reordered.Entries)
	}

	// The reorder bumps the book revision; stale CAS conflicts.
	resp = h.jsonReq(t, client, http.MethodGet, "/lorebooks/"+bookID, nil)
	resp.expect(t, http.StatusOK)
	var detail struct {
		Lorebook struct {
			Revision int64 `json:"revision"`
		} `json:"lorebook"`
	}
	resp.decode(t, &detail)
	if detail.Lorebook.Revision != bookResp.Lorebook.Revision+1 {
		t.Fatalf("book revision after reorder = %d, want %d", detail.Lorebook.Revision, bookResp.Lorebook.Revision+1)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/lorebooks/"+bookID+"/entries/reorder", map[string]any{
		"expected_revision": bookResp.Lorebook.Revision,
		"entry_ids":         []string{entryIDs[0], entryIDs[1], entryIDs[2]},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" || len(e.Current) == 0 {
		t.Fatalf("stale reorder error = %+v", e)
	}

	// Incomplete, unknown, and duplicate permutations are validation errors.
	badOrders := [][]string{
		{entryIDs[0], entryIDs[1]},
		{entryIDs[0], entryIDs[1], "missing"},
		{entryIDs[0], entryIDs[0], entryIDs[2]},
		{entryIDs[0], entryIDs[1], entryIDs[2], entryIDs[0]},
	}
	for i, order := range badOrders {
		resp = h.jsonReq(t, client, http.MethodPost, "/lorebooks/"+bookID+"/entries/reorder", map[string]any{
			"expected_revision": detail.Lorebook.Revision,
			"entry_ids":         order,
		})
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("bad order[%d] error = %+v", i, e)
		}
	}

	// Failed reorders leave the stored order unchanged.
	resp = h.jsonReq(t, client, http.MethodGet, "/lorebooks/"+bookID+"/entries", nil)
	resp.expect(t, http.StatusOK)
	var listed struct {
		Entries []struct {
			ID string `json:"id"`
		} `json:"entries"`
	}
	resp.decode(t, &listed)
	for i, want := range wantOrder {
		if listed.Entries[i].ID != want {
			t.Fatalf("entries after failed reorders = %+v, want order %v", listed.Entries, wantOrder)
		}
	}
}

func TestLibraryCreatedDateHTTP(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	code2024, err := identity.CodeForDate("2024-02-29")
	if err != nil {
		t.Fatal(err)
	}
	code2025, err := identity.CodeForDate("2025-01-02")
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		path    string
		wrapper string
		display string
	}{
		{"/universes", "universe", "Dated Universe"},
		{"/characters", "character", "Dated Character"},
		{"/lorebooks", "lorebook", "Dated Lorebook"},
	}
	for _, tc := range cases {
		createBody := map[string]any{
			"name":         tc.display,
			"created_date": "2024-02-29",
		}
		if tc.path != "/lorebooks" {
			createBody["data"] = map[string]any{}
		}
		resp := h.jsonReq(t, client, http.MethodPost, tc.path, createBody)
		resp.expect(t, http.StatusOK)
		raw := resp.mapBody(t)
		obj, ok := raw[tc.wrapper].(map[string]any)
		if !ok {
			t.Fatalf("%s response missing %s wrapper: %s", tc.path, tc.wrapper, string(resp.Body))
		}
		id, _ := obj["id"].(string)
		name, _ := obj["name"].(string)
		displayName, _ := obj["display_name"].(string)
		createdDate, _ := obj["created_date"].(string)
		rev, _ := obj["revision"].(float64)
		if id == "" || name != code2024+"_"+tc.display || displayName != tc.display ||
			createdDate != "2024-02-29" || int64(rev) != 1 {
			t.Fatalf("%s created = %s", tc.path, string(resp.Body))
		}

		// Update changing created_date recomputes the canonical code.
		updateBody := map[string]any{
			"expected_revision": int64(rev),
			"name":              tc.display,
			"created_date":      "2025-01-02",
		}
		if tc.path != "/lorebooks" {
			updateBody["data"] = map[string]any{}
		}
		resp = h.jsonReq(t, client, http.MethodPut, tc.path+"/"+id, updateBody)
		resp.expect(t, http.StatusOK)
		obj = resp.mapBody(t)[tc.wrapper].(map[string]any)
		if obj["name"] != code2025+"_"+tc.display || obj["display_name"] != tc.display || obj["created_date"] != "2025-01-02" {
			t.Fatalf("%s update date = %s", tc.path, string(resp.Body))
		}
		rev, _ = obj["revision"].(float64)

		// Update without created_date keeps the existing code.
		updateBody = map[string]any{
			"expected_revision": int64(rev),
			"name":              "Renamed " + tc.display,
		}
		if tc.path != "/lorebooks" {
			updateBody["data"] = map[string]any{}
		}
		resp = h.jsonReq(t, client, http.MethodPut, tc.path+"/"+id, updateBody)
		resp.expect(t, http.StatusOK)
		obj = resp.mapBody(t)[tc.wrapper].(map[string]any)
		if obj["name"] != code2025+"_Renamed "+tc.display || obj["display_name"] != "Renamed "+tc.display ||
			obj["created_date"] != "2025-01-02" {
			t.Fatalf("%s update keep date = %s", tc.path, string(resp.Body))
		}
		rev, _ = obj["revision"].(float64)

		// GET/List expose derived created_date.
		resp = h.jsonReq(t, client, http.MethodGet, tc.path+"/"+id, nil)
		resp.expect(t, http.StatusOK)
		obj = resp.mapBody(t)[tc.wrapper].(map[string]any)
		if obj["created_date"] != "2025-01-02" {
			t.Fatalf("%s GET created_date = %s", tc.path, string(resp.Body))
		}

		// Invalid date and blank display are rejected.
		badCreate := map[string]any{"name": "Bad " + tc.display, "created_date": "2024-02-30"}
		if tc.path != "/lorebooks" {
			badCreate["data"] = map[string]any{}
		}
		resp = h.jsonReq(t, client, http.MethodPost, tc.path, badCreate)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s invalid create date error = %+v", tc.path, e)
		}
		badUpdate := map[string]any{"expected_revision": int64(rev), "name": tc.display, "created_date": "nope"}
		if tc.path != "/lorebooks" {
			badUpdate["data"] = map[string]any{}
		}
		resp = h.jsonReq(t, client, http.MethodPut, tc.path+"/"+id, badUpdate)
		resp.expect(t, http.StatusBadRequest)
		blankCreate := map[string]any{"name": "   ", "created_date": "2026-03-04"}
		if tc.path != "/lorebooks" {
			blankCreate["data"] = map[string]any{}
		}
		resp = h.jsonReq(t, client, http.MethodPost, tc.path, blankCreate)
		resp.expect(t, http.StatusBadRequest)
	}
}
