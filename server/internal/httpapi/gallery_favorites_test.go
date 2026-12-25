package httpapi_test

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"slices"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

func TestFavoritesAndBulkGalleryRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	do := func(method, path string, body, out any) {
		t.Helper()
		resp := h.jsonReq(t, client, method, path, body)
		resp.expect(t, http.StatusOK)
		if out != nil {
			resp.decode(t, out)
		}
	}
	create := func(name string, tags ...string) string {
		t.Helper()
		var out httpapi.CharacterResponse
		do(http.MethodPost, "/characters", map[string]any{"name": name, "tags": tags}, &out)
		return out.Character.ID
	}
	list := func(query string) (ids, favorites []string) {
		t.Helper()
		var out httpapi.CharactersResponse
		do(http.MethodGet, "/characters"+query, nil, &out)
		for _, sheet := range out.Characters {
			ids = append(ids, sheet.ID)
		}
		return ids, out.FavoriteIDs
	}
	alpha, beta := create("Alpha"), create("Beta", "npc")
	do(http.MethodPut, "/characters/"+beta+"/favorite", map[string]any{"favorite": true}, nil)
	if ids, fav := list("?sort=favorite"); ids[0] != beta || !slices.Contains(ids, alpha) || !slices.Equal(fav, []string{beta}) {
		t.Fatalf("sort=favorite = %v %v", ids, fav)
	}
	if ids, _ := list("?tag=NPC&favorite=true"); !slices.Equal(ids, []string{beta}) {
		t.Fatalf("filtered = %v", ids)
	}
	h.jsonReq(t, client, http.MethodGet, "/characters?sort=nope", nil).expect(t, http.StatusBadRequest)
	h.jsonReq(t, client, http.MethodPut, "/characters/missing/favorite", map[string]any{"favorite": true}).expect(t, http.StatusNotFound)

	base := "/characters/" + alpha + "/media"
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for range 3 {
		part, _ := form.CreateFormFile("file", "a.png")
		_, _ = part.Write(entityMediaTestPNG(t))
	}
	_ = form.WriteField("tags", "old, keep")
	_ = form.Close()
	resp := h.request(t, client, http.MethodPost, base+"/bulk", body.Bytes(), form.FormDataContentType(), nil)
	resp.expect(t, http.StatusOK)
	var media httpapi.EntityMediaListResponse
	resp.decode(t, &media)
	if len(media.Assets) != 3 {
		t.Fatalf("bulk = %+v", media.Assets)
	}
	a, b, c := media.Assets[0].ID, media.Assets[1].ID, media.Assets[2].ID

	do(http.MethodPost, base+"/tags", map[string]any{"asset_ids": []string{a}, "add": []string{"new"}, "remove": []string{"old"}}, &media)
	if got := media.Assets[0]; !slices.Equal(got.Tags, []string{"keep", "new"}) || got.Revision != 2 {
		t.Fatalf("tagged = %+v", got)
	}
	do(http.MethodPost, base+"/reorder", map[string]any{"asset_ids": []string{c, a, b}}, nil)
	do(http.MethodGet, base, nil, &media)
	if got := []string{media.Assets[0].ID, media.Assets[1].ID, media.Assets[2].ID}; !slices.Equal(got, []string{c, a, b}) {
		t.Fatalf("order = %v", got)
	}
	h.jsonReq(t, client, http.MethodPost, base+"/reorder", map[string]any{"asset_ids": []string{c, a, a}}).expect(t, http.StatusBadRequest)

	// Deleting the entity drops its favorite row.
	var sheet httpapi.CharacterResponse
	do(http.MethodGet, "/characters/"+beta, nil, &sheet)
	do(http.MethodDelete, "/characters/"+beta, map[string]any{"expected_revision": sheet.Character.Revision}, nil)
	if _, fav := list(""); len(fav) != 0 {
		t.Fatalf("favorites after delete = %v", fav)
	}
}
