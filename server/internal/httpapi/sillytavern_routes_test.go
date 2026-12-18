package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
)

func stTestClock() time.Time {
	// Fixed in the future so auth cookies are not considered expired by the
	// real-time cookie jar while keeping canonical date codes deterministic.
	return time.Date(2099, 11, 15, 12, 0, 0, 0, time.UTC)
}

func stCanonical(display string) string {
	return identity.Canonical(identity.Prefix(stTestClock()), display)
}

func stPNGChunk(typ string, data []byte) []byte {
	out := make([]byte, 0, 12+len(data))
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(data)))
	out = append(out, lenBuf[:]...)
	out = append(out, typ...)
	out = append(out, data...)
	crc := crc32.NewIEEE()
	_, _ = crc.Write([]byte(typ))
	_, _ = crc.Write(data)
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc.Sum32())
	out = append(out, crcBuf[:]...)
	return out
}

func stTestPNG(t *testing.T, keyword string, card any) []byte {
	t.Helper()
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	encoded := base64.StdEncoding.EncodeToString(raw)
	text := append([]byte(keyword), 0)
	text = append(text, []byte(encoded)...)
	out := append([]byte(nil), '\x89', 'P', 'N', 'G', '\r', '\n', 0x1a, '\n')
	out = append(out, stPNGChunk("IHDR", []byte{0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0})...)
	out = append(out, stPNGChunk("tEXt", text)...)
	out = append(out, stPNGChunk("IEND", nil)...)
	return out
}

func stJSONBody(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestSillyTavernRouteRegistration(t *testing.T) {
	reg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(reg, httpapi.Deps{})
	want := map[string]reflect.Type{
		"POST /library/sillytavern/preview": reflect.TypeOf(httpapi.SillyTavernPreviewResponse{}),
		"POST /library/sillytavern/import":  reflect.TypeOf(httpapi.SillyTavernImportResponse{}),
	}
	for _, rt := range reg.Routes() {
		key := rt.Method + " " + rt.Path
		respType, ok := want[key]
		if !ok {
			continue
		}
		delete(want, key)
		if rt.Access != httpapi.AccessSession {
			t.Fatalf("%s access = %q", key, rt.Access)
		}
		if rt.Request != reflect.TypeOf(httpapi.NoRequest{}) {
			t.Fatalf("%s request = %v, want NoRequest", key, rt.Request)
		}
		if rt.Response != respType {
			t.Fatalf("%s response = %v, want %v", key, rt.Response, respType)
		}
		if rt.Stream {
			t.Fatalf("%s is stream, want JSON response", key)
		}
		if !strings.Contains(strings.ToLower(rt.Summary), "sillytavern") {
			t.Fatalf("%s summary = %q", key, rt.Summary)
		}
	}
	for key := range want {
		t.Fatalf("missing route %s", key)
	}
}

func TestSillyTavernRoutesAuthContentTypeAndErrors(t *testing.T) {
	h := newHarness(t, harnessOptions{clock: stTestClock})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)

	card := map[string]any{"name": "Mira", "description": "Scout."}
	cardRaw := stJSONBody(t, card)

	// Unauthenticated request is rejected.
	anon := newJarClient(t)
	resp := h.request(t, anon, http.MethodPost, "/library/sillytavern/preview", cardRaw, "application/json", nil)
	resp.expect(t, http.StatusUnauthorized)
	if e := resp.errorBody(t); e.Code != "unauthorized" {
		t.Fatalf("auth error code = %q", e.Code)
	}

	// Invalid query values are 400 validation.
	for _, path := range []string{
		"/library/sillytavern/preview?mode=bogus",
		"/library/sillytavern/preview?lorebook=bogus",
		"/library/sillytavern/import?mode=bogus",
		"/library/sillytavern/import?lorebook=bogus",
	} {
		resp = h.request(t, client, http.MethodPost, path, cardRaw, "application/json", nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s code = %q", path, e.Code)
		}
	}

	// Unsupported or malformed Content-Type is 415 validation.
	for _, ct := range []string{"text/plain", "image/png; charset"} {
		resp = h.request(t, client, http.MethodPost, "/library/sillytavern/preview", cardRaw, ct, nil)
		resp.expect(t, http.StatusUnsupportedMediaType)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("content type %q code = %q", ct, e.Code)
		}
	}

	// Invalid bodies are 400 validation and write nothing.
	cardsBefore, _ := sp.Universes.List(context.Background())
	booksBefore, _ := sp.Lorebooks.ListBooks(context.Background())
	invalidBodies := [][]byte{[]byte("not json"), []byte(`{"spec":"chara_card_v2","data":{"description":"x"}}`), []byte("\x89PNG\r\n\x1a\nbad")}
	for _, body := range invalidBodies {
		resp = h.request(t, client, http.MethodPost, "/library/sillytavern/import", body, "application/json", nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("invalid body code = %q", e.Code)
		}
	}
	if cards, _ := sp.Universes.List(context.Background()); len(cards) != len(cardsBefore) {
		t.Fatalf("invalid import wrote cards: %d -> %d", len(cardsBefore), len(cards))
	}
	if books, _ := sp.Lorebooks.ListBooks(context.Background()); len(books) != len(booksBefore) {
		t.Fatalf("invalid import wrote books: %d -> %d", len(booksBefore), len(books))
	}

	// Allowed content types parse the same JSON body.
	for _, ct := range []string{"application/json", "application/octet-stream", ""} {
		resp = h.request(t, client, http.MethodPost, "/library/sillytavern/preview", cardRaw, ct, nil)
		resp.expect(t, http.StatusOK)
		var preview httpapi.SillyTavernPreviewResponse
		resp.decode(t, &preview)
		if preview.DisplayName != "Mira" || preview.CanonicalName != stCanonical("Mira") {
			t.Fatalf("content type %q preview = %+v", ct, preview)
		}
	}

	// Oversize body hits min(http.max_body_bytes, 16 MiB) with 413 validation.
	small := newHarness(t, harnessOptions{clock: stTestClock, overrides: map[string]any{"http.max_body_bytes": 512}})
	smallClient := newJarClient(t)
	smallSess := small.setupAdmin(t, smallClient)
	_ = chatTestSpace(t, small, smallSess.Account.ID)
	resp = small.request(t, smallClient, http.MethodPost, "/library/sillytavern/preview", bytes.Repeat([]byte("x"), 600), "application/json", nil)
	resp.expect(t, http.StatusRequestEntityTooLarge)
	e := resp.errorBody(t)
	if e.Code != "validation" || strings.TrimSpace(string(e.Limit)) != "512" {
		t.Fatalf("oversize envelope = %+v limit=%s", e, string(e.Limit))
	}
}

func TestSillyTavernPreviewAndImportHappyPaths(t *testing.T) {
	h := newHarness(t, harnessOptions{clock: stTestClock})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	card := map[string]any{
		"spec": "chara_card_v2", "spec_version": "2.0",
		"data": map[string]any{
			"name": "Mira", "description": "A scout.", "personality": "Steady.",
			"scenario": "Camp", "first_mes": "Hi", "alternate_greetings": []any{"Alt"},
			"creator": "Alice", "character_version": "1.2", "tags": []any{"scout"},
			"character_book": map[string]any{
				"entries": []any{
					map[string]any{"comment": "Lore", "keys": []any{"sword"}, "content": "Sword lore"},
				},
			},
		},
	}
	png := stTestPNG(t, "chara", card)

	// PNG preview is read-only.
	cardsBefore, _ := sp.Universes.List(ctx)
	booksBefore, _ := sp.Lorebooks.ListBooks(ctx)
	resp := h.request(t, client, http.MethodPost, "/library/sillytavern/preview", png, "image/png", nil)
	resp.expect(t, http.StatusOK)
	rawPreview := resp.mapBody(t)
	for _, field := range []string{"existing", "warnings", "unresolved"} {
		if _, ok := rawPreview[field].([]any); !ok {
			t.Fatalf("preview field %q is not a JSON array: %s", field, string(resp.Body))
		}
	}
	var preview httpapi.SillyTavernPreviewResponse
	resp.decode(t, &preview)
	if preview.Source.Format != "png" || preview.Source.Spec != "v2" || preview.Source.Kind != "character_card" {
		t.Fatalf("png preview source = %+v", preview.Source)
	}
	if preview.DisplayName != "Mira" || preview.CanonicalName != stCanonical("Mira") {
		t.Fatalf("png preview names = %q/%q", preview.DisplayName, preview.CanonicalName)
	}
	if preview.Universe == nil || preview.Universe.Name != stCanonical("Mira") ||
		len(preview.Universe.Data.Instructions) != 1 || len(preview.Universe.Data.Lorebook) != 1 ||
		preview.Lorebook != nil || len(preview.Existing) != 0 || preview.Unresolved == nil {
		t.Fatalf("png preview = %+v", preview)
	}
	if cards, _ := sp.Universes.List(ctx); len(cards) != len(cardsBefore) {
		t.Fatalf("preview wrote cards: %d -> %d", len(cardsBefore), len(cards))
	}
	if books, _ := sp.Lorebooks.ListBooks(ctx); len(books) != len(booksBefore) {
		t.Fatalf("preview wrote books: %d -> %d", len(booksBefore), len(books))
	}

	// PNG import adds the universe card.
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/import", png, "image/png", nil)
	resp.expect(t, http.StatusOK)
	rawImport := resp.mapBody(t)
	for _, field := range []string{"results", "warnings", "unresolved"} {
		if _, ok := rawImport[field].([]any); !ok {
			t.Fatalf("import field %q is not a JSON array: %s", field, string(resp.Body))
		}
	}
	var imported httpapi.SillyTavernImportResponse
	resp.decode(t, &imported)
	if len(imported.Results) != 1 || imported.Results[0].Index != 0 || imported.Results[0].Action != library.ActionAdded ||
		imported.Results[0].Name != stCanonical("Mira") || imported.Tally.Added != 1 || imported.Unresolved == nil {
		t.Fatalf("png import = %+v", imported)
	}
	stored, err := sp.Universes.GetByName(ctx, stCanonical("Mira"))
	if err != nil || stored.CreatedBy != "Alice" || stored.Version != "1.2" || len(stored.Data.Lorebook) != 1 {
		t.Fatalf("stored card = %+v, %v", stored, err)
	}

	// Re-import is duplicate; preview reports existing action.
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/preview?mode=overwrite", png, "image/png", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &preview)
	if len(preview.Existing) != 1 || preview.Existing[0].Kind != "universe" ||
		preview.Existing[0].ID != stored.ID || preview.Existing[0].Name != stored.Name ||
		preview.Existing[0].Revision != stored.Revision || preview.Existing[0].Action != library.ActionDuplicate {
		t.Fatalf("existing preview = %+v", preview.Existing)
	}
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/import?mode=copy", png, "image/png", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &imported)
	if imported.Results[0].Action != library.ActionDuplicate || imported.Tally.Duplicate != 1 {
		t.Fatalf("duplicate import = %+v", imported)
	}

	// JSON card with lorebook=user creates two ordered items.
	jsonCard := map[string]any{
		"name": "JsonCard", "description": "JSON desc", "creator": "Bob", "character_version": "1.0",
		"character_book": map[string]any{
			"entries": []any{map[string]any{"comment": "Entry", "keys": []any{"key"}, "content": "Body"}},
		},
	}
	rawCard := stJSONBody(t, jsonCard)
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/preview?lorebook=user", rawCard, "application/json", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &preview)
	if preview.Source.Format != "json" || preview.Universe == nil || preview.Lorebook == nil ||
		preview.CanonicalName != stCanonical("JsonCard") || preview.Lorebook.Name != stCanonical("JsonCard Lorebook") {
		t.Fatalf("json user preview = %+v", preview)
	}
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/import?lorebook=user", rawCard, "application/octet-stream", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &imported)
	if len(imported.Results) != 2 || imported.Results[0].Index != 0 || imported.Results[0].Name != stCanonical("JsonCard") ||
		imported.Results[1].Index != 1 || imported.Results[1].Name != stCanonical("JsonCard Lorebook") || imported.Tally.Added != 2 {
		t.Fatalf("json user import = %+v", imported)
	}
	book, err := sp.Lorebooks.GetBookByName(ctx, stCanonical("JsonCard Lorebook"))
	if err != nil {
		t.Fatalf("stored json book: %v", err)
	}
	entries, err := sp.Lorebooks.ListEntries(ctx, book.ID)
	if err != nil || len(entries) != 1 || entries[0].Key != "Entry" {
		t.Fatalf("stored json entries = %+v, %v", entries, err)
	}

	// Card lorebook=none omits the book with a warning.
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/preview?lorebook=none", rawCard, "application/json", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &preview)
	if preview.Lorebook != nil {
		t.Fatalf("none preview lorebook = %+v", preview.Lorebook)
	}
	if len(preview.Warnings) == 0 || !strings.Contains(strings.Join(preview.Warnings, "|"), "none") {
		t.Fatalf("none preview warnings = %v", preview.Warnings)
	}

	// Standalone world-info JSON creates one user lorebook.
	world := map[string]any{
		"name": "WInfo",
		"entries": map[string]any{
			"0": map[string]any{"comment": "One", "key": []any{"k"}, "content": "World body"},
		},
	}
	worldRaw := stJSONBody(t, world)
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/preview", worldRaw, "", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &preview)
	if preview.Source.Spec != "world_info" || preview.Universe != nil || preview.Lorebook == nil ||
		preview.CanonicalName != stCanonical("WInfo") {
		t.Fatalf("world preview = %+v", preview)
	}
	resp = h.request(t, client, http.MethodPost, "/library/sillytavern/import", worldRaw, "application/json", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &imported)
	if len(imported.Results) != 1 || imported.Results[0].Index != 0 ||
		imported.Results[0].Name != stCanonical("WInfo") || imported.Tally.Added != 1 {
		t.Fatalf("world import = %+v", imported)
	}
	if _, err := sp.Lorebooks.GetBookByName(ctx, stCanonical("WInfo")); err != nil {
		t.Fatalf("stored world book: %v", err)
	}
}
