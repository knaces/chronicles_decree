package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/storage"
)

func TestExtensionRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	want := struct {
		method, path string
		req, res     reflect.Type
	}{
		method: http.MethodGet,
		path:   "/chats/{id}/extensions",
		req:    noReq,
		res:    reflect.TypeOf(httpapi.ChatExtensionsResponse{}),
	}

	baseReg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(baseReg, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	baseCount := len(baseReg.Routes())
	httpapi.RegisterExtensionRoutes(baseReg, httpapi.Deps{})
	if got := len(baseReg.Routes()) - baseCount; got != 3 {
		t.Fatalf("extension routes = %d, want 3", got)
	}
	rt := baseReg.Routes()[baseCount]
	if rt.Method != want.method || rt.Path != want.path || rt.Access != httpapi.AccessSession ||
		rt.Summary == "" || rt.Request != want.req || rt.Response != want.res {
		t.Fatalf("extension route metadata = %+v", rt)
	}

	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	seen := map[string]httpapi.Route{}
	for _, route := range full.Routes() {
		key := route.Method + " " + route.Path
		if _, dup := seen[key]; dup {
			t.Fatalf("duplicate route %s", key)
		}
		seen[key] = route
	}
	got, ok := seen[want.method+" "+want.path]
	if !ok {
		t.Fatalf("default route set missing %s %s", want.method, want.path)
	}
	if got.Access != httpapi.AccessSession || got.Summary == "" || got.Request != want.req || got.Response != want.res {
		t.Fatalf("default extension route = %+v", got)
	}
}

func extensionCardData(extraExtensions ...map[string]any) map[string]any {
	valid := map[string]any{
		"ext_uid": "demo.stats",
		"name":    "Demo Stats",
		"namespaces": []any{
			map[string]any{
				"name":  "stats",
				"label": "Stats",
				"fields": []any{
					map[string]any{"name": "hp", "type": "number"},
				},
				"schema": map[string]any{
					"type":                 "object",
					"properties":           map[string]any{"hp": map[string]any{"type": "number", "minimum": 0}},
					"required":             []string{"hp"},
					"additionalProperties": false,
				},
			},
		},
		"init": map[string]any{
			"stats": map[string]any{
				"hero": map[string]any{"hp": 10},
			},
		},
	}
	items := []any{valid}
	for _, ext := range extraExtensions {
		items = append(items, ext)
	}
	return map[string]any{
		"scenarios":  []any{map[string]any{"name": "start", "greetings": []string{"Hello ext"}}},
		"extensions": items,
	}
}

func TestExtensionRouteIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	// Invalid card extension definitions rejected by the universe hook.
	resp := h.jsonReq(t, client, http.MethodPost, "/universes", map[string]any{
		"name": "Bad Ext World",
		"data": map[string]any{
			"extensions": []any{map[string]any{"ext_uid": "bad", "unknown": true}},
		},
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("invalid extension definition code = %q", e.Code)
	}

	// An unsaved definition shows its starting values and its own layout.
	preview := func(layout string) *apiResponse {
		return h.jsonReq(t, client, http.MethodPost, "/extensions/preview", map[string]any{
			"definition": map[string]any{
				"ext_uid":    "demo.preview",
				"namespaces": []any{map[string]any{"name": "people"}},
				"displays":   []any{map[string]any{"name": "people", "data": "people", "layout": layout}},
				"init":       map[string]any{"people": map[string]any{"Mira": map[string]any{"hp": 7}}},
			},
		})
	}
	resp = preview("<p>{{= entry }} has {{= value.hp }}</p>")
	resp.expect(t, http.StatusOK)
	var shown httpapi.ChatExtensionsResponse
	resp.decode(t, &shown)
	if len(shown.Records) != 1 || shown.Records[0].Entry != "Mira" || len(shown.Layouts) != 1 ||
		shown.Layouts[0].Error != "" || len(shown.Layouts[0].Entries) != 1 ||
		!strings.Contains(string(shown.Layouts[0].Entries[0].Nodes), `" has "`) {
		t.Fatalf("preview = %s", string(resp.Body))
	}
	resp = preview("<p>{{= entry }}")
	resp.expect(t, http.StatusOK)
	resp.decode(t, &shown)
	if shown.Layouts[0].Error == "" {
		t.Fatalf("a mistake in the layout is not reported: %s", string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/extensions/preview", map[string]any{"definition": map[string]any{}})
	resp.expect(t, http.StatusBadRequest)

	// Create a card with an enabled and a disabled valid definition.
	resp = h.jsonReq(t, client, http.MethodPost, "/universes", map[string]any{
		"name": "Ext World",
		"data": extensionCardData(map[string]any{
			"ext_uid": "off.ext",
			"title":   "Off Ext",
			"prompt":  map[string]any{"enabled": false},
		}),
	})
	resp.expect(t, http.StatusOK)
	var universeResp struct {
		Universe struct {
			ID       string `json:"id"`
			Revision int64  `json:"revision"`
		} `json:"universe"`
	}
	resp.decode(t, &universeResp)
	if universeResp.Universe.ID == "" {
		t.Fatalf("universe create body = %s", string(resp.Body))
	}

	// Create a chat bound to the card; InitChat seeds extension init records.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{
		"name":        "Ext Chat",
		"universe_id": universeResp.Universe.ID,
		"scenario":    "start",
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	chatID := created.Chat.ID
	extPath := "/chats/" + chatID + "/extensions"

	resp = h.jsonReq(t, client, http.MethodGet, extPath, nil)
	resp.expect(t, http.StatusOK)
	var list httpapi.ChatExtensionsResponse
	resp.decode(t, &list)
	if len(list.Definitions) != 2 {
		t.Fatalf("definitions = %d, want 2; body=%s", len(list.Definitions), string(resp.Body))
	}
	var defIDs []string
	for _, raw := range list.Definitions {
		var def struct {
			ExtUID string `json:"ext_uid"`
		}
		if err := json.Unmarshal(raw, &def); err != nil {
			t.Fatalf("definition raw = %s: %v", string(raw), err)
		}
		defIDs = append(defIDs, def.ExtUID)
	}
	if strings.Join(defIDs, ",") != "demo.stats,off.ext" {
		t.Fatalf("definition order = %v", defIDs)
	}
	if len(list.Records) != 1 || list.Records[0].ExtUID != "demo.stats" ||
		list.Records[0].Namespace != "stats" || list.Records[0].Entry != "hero" ||
		string(list.Records[0].Value) != `{"hp":10}` || list.Records[0].Revision != 1 {
		t.Fatalf("init records = %+v", list.Records)
	}

	// Add another record directly through the extension manager.
	card, err := sp.Universes.Get(ctx, universeResp.Universe.ID)
	if err != nil {
		t.Fatalf("Universes.Get: %v", err)
	}
	defs := sp.Extensions.ValidDefinitions(card.Data.ExtensionRaws())
	if err := sp.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		_, err := sp.Extensions.Set(ctx, tx, defs, "demo.stats", "stats", "sidekick",
			json.RawMessage(`{"hp":5}`), 0)
		return err
	}); err != nil {
		t.Fatalf("extension Set: %v", err)
	}

	// Branch copies extension records inside the destination transaction.
	state := getChatState(t, h, client, chatID, "")
	if len(state.Rows) == 0 || state.Rows[0].Origin != "greeting" {
		t.Fatalf("chat greeting state = %+v", state.Rows)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/branch", map[string]any{
		"through_row_id": state.Rows[0].ID,
		"name":           "Ext Chat Branch",
	})
	resp.expect(t, http.StatusOK)
	var branchResp httpapi.ChatResponse
	resp.decode(t, &branchResp)
	branchID := branchResp.Chat.ID
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+branchID+"/extensions", nil)
	resp.expect(t, http.StatusOK)
	var branchList httpapi.ChatExtensionsResponse
	resp.decode(t, &branchList)
	if len(branchList.Records) != 2 ||
		branchList.Records[0].Entry != "hero" || branchList.Records[1].Entry != "sidekick" ||
		branchList.Records[1].Revision != 1 ||
		string(branchList.Records[1].Value) != `{"hp":5}` {
		t.Fatalf("branch records = %+v", branchList.Records)
	}

	// Deleting a chat removes its chat DB file and extension records; the
	// sibling chat's extension records stay readable.
	branchPath, err := sp.Chats.Path(branchID)
	if err != nil {
		t.Fatalf("branch chat path: %v", err)
	}
	if _, err := os.Stat(branchPath); err != nil {
		t.Fatalf("branch chat file before delete: %v", err)
	}
	resp = h.jsonReq(t, client, http.MethodDelete, "/chats/"+branchID, map[string]any{
		"expected_revision": branchResp.Chat.Revision,
	})
	resp.expect(t, http.StatusOK)
	if _, err := os.Stat(branchPath); !os.IsNotExist(err) {
		t.Fatalf("branch chat file after delete = %v; want not exist", err)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+branchID+"/extensions", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("deleted chat extension code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodGet, extPath, nil)
	resp.expect(t, http.StatusOK)
	var sourceAfterDelete httpapi.ChatExtensionsResponse
	resp.decode(t, &sourceAfterDelete)
	if len(sourceAfterDelete.Records) != 2 ||
		sourceAfterDelete.Records[0].Entry != "hero" || sourceAfterDelete.Records[1].Entry != "sidekick" {
		t.Fatalf("sibling chat extension records after branch delete = %+v", sourceAfterDelete.Records)
	}

	// Card edit removing a definition preserves records as raw fallback and
	// omits the missing definition from display metadata. The create response
	// revision is authoritative.
	cardInput := map[string]any{
		"name": card.Name,
		"data": extensionCardData(),
	}
	editBody := map[string]any{
		"expected_revision": universeResp.Universe.Revision,
		"name":              cardInput["name"],
		"data": map[string]any{
			"scenarios":  []any{map[string]any{"name": "start", "greetings": []string{"Hello ext"}}},
			"extensions": []any{map[string]any{"ext_uid": "off.ext", "title": "Off Ext", "prompt": map[string]any{"enabled": false}}},
		},
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/universes/"+universeResp.Universe.ID, editBody)
	resp.expect(t, http.StatusOK)

	// Replaying the stale create revision conflicts with the updated card.
	resp = h.jsonReq(t, client, http.MethodPut, "/universes/"+universeResp.Universe.ID, editBody)
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("stale universe edit code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodGet, extPath, nil)
	resp.expect(t, http.StatusOK)
	var afterEdit httpapi.ChatExtensionsResponse
	resp.decode(t, &afterEdit)
	if len(afterEdit.Definitions) != 1 || len(afterEdit.Records) != 2 {
		t.Fatalf("after card edit definitions=%d records=%d", len(afterEdit.Definitions), len(afterEdit.Records))
	}
	if afterEdit.Records[0].ExtUID != "demo.stats" || afterEdit.Records[1].Entry != "sidekick" {
		t.Fatalf("raw fallback records = %+v", afterEdit.Records)
	}

	// Malformed stored definitions are skipped by the route reader.
	cardDataJSON, err := json.Marshal(map[string]any{
		"scenarios": []any{map[string]any{"name": "start", "greetings": []string{"Hello ext"}}},
		"extensions": []any{
			map[string]any{"ext_uid": "broken", "unknown": true},
			map[string]any{"ext_uid": "off.ext", "title": "Off Ext", "prompt": map[string]any{"enabled": false}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := sp.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE universe SET data_json = ? WHERE id = ?`, string(cardDataJSON), universeResp.Universe.ID)
		return err
	}); err != nil {
		t.Fatalf("update stored card: %v", err)
	}
	resp = h.jsonReq(t, client, http.MethodGet, extPath, nil)
	resp.expect(t, http.StatusOK)
	var malformedList httpapi.ChatExtensionsResponse
	resp.decode(t, &malformedList)
	if len(malformedList.Definitions) != 1 {
		t.Fatalf("malformed definition not skipped: %+v", malformedList.Definitions)
	}
	if len(malformedList.Records) != 2 {
		t.Fatalf("records under malformed/missing defs = %+v", malformedList.Records)
	}

	// Not-found and validation envelopes.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/missing/extensions", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("missing chat extension code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/%20/extensions", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank chat extension code = %q", e.Code)
	}
}
