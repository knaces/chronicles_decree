package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/backup"
)

func TestProviderIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	// Strict decode rejects unknown fields before any write.
	resp := h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"name":            "OpenAI",
		"protocol":        "openai",
		"base_url":        "http://127.0.0.1:9999/v1",
		"endpoint_mode":   "api",
		"auth_mode":       "bearer",
		"max_concurrency": 1,
		"unknown_field":   true,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unknown field code = %q", e.Code)
	}

	// Secret create.
	resp = h.jsonReq(t, client, http.MethodPut, "/secrets/provider-key", map[string]any{
		"value":   "sk-test",
		"account": "Default",
	})
	resp.expect(t, http.StatusOK)
	var secretResp struct {
		Secret struct {
			Name     string `json:"name"`
			Account  string `json:"account"`
			Revision int64  `json:"revision"`
		} `json:"secret"`
	}
	resp.decode(t, &secretResp)
	if secretResp.Secret.Name != "provider-key" || secretResp.Secret.Account != "default" || secretResp.Secret.Revision != 1 {
		t.Fatalf("secret response = %+v", secretResp.Secret)
	}

	// API create.
	resp = h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"name":            "OpenAI",
		"protocol":        "openai",
		"base_url":        "http://127.0.0.1:9999/v1",
		"endpoint_mode":   "api",
		"auth_mode":       "bearer",
		"secret_name":     "provider-key",
		"max_concurrency": 2,
	})
	resp.expect(t, http.StatusOK)
	var apiResp struct {
		API struct {
			ID         string `json:"id"`
			Revision   int64  `json:"revision"`
			SecretName string `json:"secret_name"`
		} `json:"api"`
	}
	resp.decode(t, &apiResp)
	if apiResp.API.ID == "" || apiResp.API.Revision != 1 || apiResp.API.SecretName != "provider-key" {
		t.Fatalf("api response = %+v", apiResp.API)
	}

	// Connection create requires positive context_size.
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "conn1",
		"type":            "chat",
		"api_id":          apiResp.API.ID,
		"model":           "gpt-test",
		"context_size":    0,
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusBadRequest)

	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "conn1",
		"type":            "chat",
		"api_id":          apiResp.API.ID,
		"model":           "gpt-test",
		"context_size":    8192,
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusOK)
	var connResp struct {
		Connection struct {
			ID          string `json:"id"`
			APIID       string `json:"api_id"`
			ContextSize int    `json:"context_size"`
			Revision    int64  `json:"revision"`
		} `json:"connection"`
	}
	resp.decode(t, &connResp)
	if connResp.Connection.ID == "" || connResp.Connection.APIID != apiResp.API.ID ||
		connResp.Connection.ContextSize != 8192 || connResp.Connection.Revision != 1 {
		t.Fatalf("connection response = %+v", connResp.Connection)
	}

	// GET /connections lists the created connection.
	resp = h.jsonReq(t, client, http.MethodGet, "/connections", nil)
	resp.expect(t, http.StatusOK)
	var conns struct {
		Connections []struct {
			ID    string `json:"id"`
			APIID string `json:"api_id"`
		} `json:"connections"`
	}
	resp.decode(t, &conns)
	if len(conns.Connections) != 1 || conns.Connections[0].ID != connResp.Connection.ID {
		t.Fatalf("connections = %+v", conns.Connections)
	}

	// Secret delete blocked while an API references it.
	resp = h.jsonReq(t, client, http.MethodDelete, "/secrets/provider-key", nil)
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("referenced secret delete code = %q", e.Code)
	}

	// API delete blocked while a connection references it.
	resp = h.jsonReq(t, client, http.MethodDelete, "/apis/"+apiResp.API.ID, map[string]any{
		"expected_revision": apiResp.API.Revision,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("referenced api delete code = %q", e.Code)
	}

	// Delete connection, then API, then secret.
	resp = h.jsonReq(t, client, http.MethodDelete, "/connections/"+connResp.Connection.ID, map[string]any{
		"expected_revision": connResp.Connection.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodDelete, "/apis/"+apiResp.API.ID, map[string]any{
		"expected_revision": apiResp.API.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodDelete, "/secrets/provider-key", nil)
	resp.expect(t, http.StatusOK)

	resp = h.jsonReq(t, client, http.MethodGet, "/connections", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"connections":[]`) {
		t.Fatalf("connections after deletes = %s", string(resp.Body))
	}
}

func TestLibraryIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPost, "/universes", map[string]any{
		"name": "Test Realm",
		"data": map[string]any{},
	})
	resp.expect(t, http.StatusOK)
	var created struct {
		Universe struct {
			ID          string `json:"id"`
			Name        string `json:"name"`
			DisplayName string `json:"display_name"`
			Revision    int64  `json:"revision"`
		} `json:"universe"`
	}
	resp.decode(t, &created)
	if created.Universe.ID == "" || created.Universe.Revision != 1 || created.Universe.DisplayName != "Test Realm" {
		t.Fatalf("created universe = %+v", created.Universe)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/universes", nil)
	resp.expect(t, http.StatusOK)
	var list struct {
		Universes []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"universes"`
	}
	resp.decode(t, &list)
	foundCreated := false
	for _, card := range list.Universes {
		if card.ID == created.Universe.ID {
			foundCreated = true
		}
	}
	if !foundCreated || len(list.Universes) <= 1 {
		t.Fatalf("universes = %+v", list.Universes)
	}

	// Stale revision -> 409 conflict carrying current.
	resp = h.jsonReq(t, client, http.MethodPut, "/universes/"+created.Universe.ID, map[string]any{
		"expected_revision": 0,
		"name":              "Test Realm Updated",
		"data":              map[string]any{},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" || len(e.Current) == 0 {
		t.Fatalf("stale update = %+v", e)
	}

	// Current revision update succeeds.
	resp = h.jsonReq(t, client, http.MethodPut, "/universes/"+created.Universe.ID, map[string]any{
		"expected_revision": created.Universe.Revision,
		"name":              "Test Realm Updated",
		"data":              map[string]any{},
	})
	resp.expect(t, http.StatusOK)
	var updated struct {
		Universe struct {
			DisplayName string `json:"display_name"`
			Revision    int64  `json:"revision"`
		} `json:"universe"`
	}
	resp.decode(t, &updated)
	if updated.Universe.DisplayName != "Test Realm Updated" || updated.Universe.Revision != created.Universe.Revision+1 {
		t.Fatalf("updated universe = %+v", updated.Universe)
	}

	resp = h.jsonReq(t, client, http.MethodDelete, "/universes/"+created.Universe.ID, map[string]any{
		"expected_revision": updated.Universe.Revision,
	})
	resp.expect(t, http.StatusOK)

	resp = h.jsonReq(t, client, http.MethodGet, "/universes", nil)
	resp.expect(t, http.StatusOK)
	var remaining struct {
		Universes []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"universes"`
	}
	resp.decode(t, &remaining)
	shippedPresent := false
	for _, card := range remaining.Universes {
		if card.ID == created.Universe.ID {
			t.Fatalf("deleted universe still listed: %+v", remaining.Universes)
		}
		if card.Name == "7L7_Direct Chat" {
			shippedPresent = true
		}
	}
	if !shippedPresent {
		t.Fatalf("universes after delete missing shipped templates: %+v", remaining.Universes)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/library/templates", nil)
	resp.expect(t, http.StatusOK)
	body := resp.mapBody(t)
	for _, key := range []string{"universes", "characters"} {
		list, ok := body[key].([]any)
		if !ok {
			t.Fatalf("templates %s = %#v, want array", key, body[key])
		}
		if len(list) == 0 {
			t.Fatalf("templates %s empty, want shipped template catalog", key)
		}
	}
	warnings, ok := body["warnings"].([]any)
	if !ok || len(warnings) != 0 {
		t.Fatalf("templates warnings = %#v, want empty array", body["warnings"])
	}
}

func TestLibraryDeleteReferenceGuardsHTTP(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	postID := func(path string, body map[string]any, field, wrapper string) (string, int64) {
		t.Helper()
		resp := h.jsonReq(t, client, http.MethodPost, path, body)
		resp.expect(t, http.StatusOK)
		var out map[string]map[string]any
		resp.decode(t, &out)
		obj := out[wrapper]
		id, _ := obj["id"].(string)
		rev, _ := obj["revision"].(float64)
		if id == "" {
			t.Fatalf("%s response missing %s id: %s", path, field, string(resp.Body))
		}
		return id, int64(rev)
	}

	heroID, heroRev := postID("/characters", map[string]any{"name": "Guard Hero", "data": map[string]any{}}, "character", "character")
	universeID, universeRev := postID("/universes", map[string]any{
		"name": "Guard Realm",
		"data": map[string]any{
			"cast": []any{map[string]any{"key": "hero", "name": "Guard Hero", "character_id": heroID}},
		},
	}, "universe", "universe")
	pbID, pbRev := postID("/promptbook", map[string]any{
		"name": "Guard PB", "placement": "instruction", "text": "guard prompt",
	}, "promptbook", "entry")
	lbID, lbRev := postID("/lorebooks", map[string]any{"name": "Guard LB"}, "lorebook", "lorebook")

	resp := h.jsonReq(t, client, http.MethodGet, "/profile/config", nil)
	resp.expect(t, http.StatusOK)
	var profile struct {
		Revision int64 `json:"revision"`
	}
	resp.decode(t, &profile)
	resp = h.jsonReq(t, client, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": profile.Revision,
		"patch": map[string]any{
			"party.user_character_id": heroID,
			"prompting.promptbook":    []string{pbID},
			"prompting.lorebook":      []string{lbID},
		},
	})
	resp.expect(t, http.StatusOK)

	resp = h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{
		"name": "Guard Chat", "universe_id": universeID,
	})
	resp.expect(t, http.StatusOK)
	var chatResp struct {
		Chat struct {
			ID string `json:"id"`
		} `json:"chat"`
	}
	resp.decode(t, &chatResp)
	if chatResp.Chat.ID == "" {
		t.Fatal("chat create response missing id")
	}

	expectDeleteConflict := func(path string, revision int64, wants ...string) {
		t.Helper()
		resp := h.jsonReq(t, client, http.MethodDelete, path, map[string]any{
			"expected_revision": revision,
		})
		resp.expect(t, http.StatusConflict)
		var env struct {
			Error      string   `json:"error"`
			Code       string   `json:"code"`
			References []string `json:"references"`
		}
		resp.decode(t, &env)
		if env.Code != "conflict" || len(env.References) == 0 {
			t.Fatalf("DELETE %s conflict envelope = %s", path, string(resp.Body))
		}
		for _, want := range wants {
			if !strings.Contains(env.Error, want) && !strings.Contains(string(resp.Body), want) {
				t.Fatalf("DELETE %s conflict %s missing %q", path, string(resp.Body), want)
			}
		}
	}
	expectDeleteConflict("/universes/"+universeID, universeRev, "chat:"+chatResp.Chat.ID+"(universe_id)")
	expectDeleteConflict("/characters/"+heroID, heroRev, "universe:"+universeID+"(cast:hero)", "profile:party.user_character_id")
	expectDeleteConflict("/promptbook/"+pbID, pbRev, "profile:prompting.promptbook", "chat:"+chatResp.Chat.ID+"(promptbook.refs)")
	expectDeleteConflict("/lorebooks/"+lbID, lbRev, "profile:prompting.lorebook", "chat:"+chatResp.Chat.ID+"(lorebook.refs)")

	// Concrete entities remain present after refused deletes.
	for _, path := range []string{"/universes/" + universeID, "/characters/" + heroID, "/promptbook/" + pbID, "/lorebooks/" + lbID} {
		resp := h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusOK)
	}
}

func TestUIStateIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPut, "/ui-state/ui1/layout/panel", map[string]any{
		"revision": 0,
		"value":    map[string]any{"open": true, "x": 1},
	})
	resp.expect(t, http.StatusOK)
	var row struct {
		Namespace string         `json:"namespace"`
		Key       string         `json:"key"`
		Scope     string         `json:"scope"`
		Revision  int64          `json:"revision"`
		Value     map[string]any `json:"value"`
	}
	resp.decode(t, &row)
	if row.Revision != 1 || row.Namespace != "layout" || row.Key != "panel" || row.Scope != "ui" {
		t.Fatalf("created row = %+v", row)
	}
	if row.Value["x"] != float64(1) || row.Value["open"] != true {
		t.Fatalf("created value = %#v", row.Value)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/ui-state/ui1/layout/panel", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &row)
	if row.Revision != 1 {
		t.Fatalf("GET revision = %d, want 1", row.Revision)
	}

	resp = h.jsonReq(t, client, http.MethodPut, "/ui-state/ui1/layout/panel", map[string]any{
		"revision": 1,
		"patch":    map[string]any{"x": 2, "y": 3},
	})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &row)
	if row.Revision != 2 || row.Value["x"] != float64(2) || row.Value["y"] != float64(3) || row.Value["open"] != true {
		t.Fatalf("patched row = %+v value=%#v", row, row.Value)
	}

	// Stale revision -> 409 ui_state_conflict with current row.
	resp = h.jsonReq(t, client, http.MethodPut, "/ui-state/ui1/layout/panel", map[string]any{
		"revision": 1,
		"patch":    map[string]any{"x": 9},
	})
	resp.expect(t, http.StatusConflict)
	e := resp.errorBody(t)
	if e.Code != "ui_state_conflict" {
		t.Fatalf("stale put code = %q", e.Code)
	}
	var current map[string]any
	if err := json.Unmarshal(e.Current, &current); err != nil {
		t.Fatalf("decode conflict current: %v (%s)", err, string(e.Current))
	}
	if current["revision"] != float64(2) {
		t.Fatalf("conflict current revision = %#v, want 2", current["revision"])
	}

	// Delete namespace, then read yields no rows.
	resp = h.jsonReq(t, client, http.MethodDelete, "/ui-state/ui1/layout", nil)
	resp.expect(t, http.StatusOK)
	var deleted struct {
		Deleted int64 `json:"deleted"`
	}
	resp.decode(t, &deleted)
	if deleted.Deleted != 1 {
		t.Fatalf("deleted count = %d, want 1", deleted.Deleted)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/ui-state/read", map[string]any{
		"ui":     "ui1",
		"select": map[string]any{"layout": []string{}},
	})
	resp.expect(t, http.StatusOK)
	var read struct {
		Rows []any `json:"rows"`
	}
	resp.decode(t, &read)
	if len(read.Rows) != 0 {
		t.Fatalf("rows after namespace delete = %+v", read.Rows)
	}
}

func TestAccountSessionIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	first := newJarClient(t)
	h.setupAdmin(t, first)
	second := newJarClient(t)
	h.login(t, second, "admin", "password123")

	resp := h.jsonReq(t, first, http.MethodGet, "/account/sessions", nil)
	resp.expect(t, http.StatusOK)
	var sessions struct {
		Sessions []struct {
			ID        string `json:"id"`
			Current   bool   `json:"current"`
			RevokedAt int64  `json:"revoked_at"`
		} `json:"sessions"`
		CurrentFamilyID string `json:"current_family_id"`
	}
	resp.decode(t, &sessions)
	if sessions.CurrentFamilyID == "" || len(sessions.Sessions) != 2 {
		t.Fatalf("sessions = %+v", sessions)
	}
	currentCount := 0
	for _, s := range sessions.Sessions {
		if s.Current {
			currentCount++
			if s.ID != sessions.CurrentFamilyID {
				t.Fatalf("current session id %q != current_family_id %q", s.ID, sessions.CurrentFamilyID)
			}
		}
	}
	if currentCount != 1 {
		t.Fatalf("current session count = %d, want 1", currentCount)
	}

	resp = h.jsonReq(t, first, http.MethodPost, "/account/sessions/revoke-others", nil)
	resp.expect(t, http.StatusOK)
	var revoked struct {
		Revoked int64 `json:"revoked"`
	}
	resp.decode(t, &revoked)
	if revoked.Revoked != 1 {
		t.Fatalf("revoked others = %d, want 1", revoked.Revoked)
	}

	resp = h.jsonReq(t, first, http.MethodGet, "/account/sessions", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &sessions)
	active := 0
	for _, s := range sessions.Sessions {
		if s.RevokedAt == 0 {
			active++
			if !s.Current {
				t.Fatalf("non-current session still active after revoke-others: %+v", s)
			}
		}
	}
	if active != 1 {
		t.Fatalf("active sessions after revoke-others = %d, want 1", active)
	}

	// The other client's session was revoked.
	resp = h.jsonReq(t, second, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
}

func TestAdminStatusAndBackupIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)

	resp := h.jsonReq(t, newRawClient(), http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusUnauthorized)

	// Non-admin is forbidden from admin routes.
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob",
		"is_admin": false,
		"invite":   true,
	})
	resp.expect(t, http.StatusOK)
	var created accountEnvelope
	resp.decode(t, &created)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts/"+created.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &inv)
	bob := newJarClient(t)
	resp = h.jsonReq(t, bob, http.MethodPost, "/invitations/accept", map[string]any{
		"token":    inv.Token,
		"password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bob, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK) // pins and opens bob's space for the snapshot

	resp = h.jsonReq(t, bob, http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusForbidden)
	resp = h.jsonReq(t, bob, http.MethodGet, "/admin/backups", nil)
	resp.expect(t, http.StatusForbidden)

	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusOK)
	var status struct {
		Version         string         `json:"version"`
		Listen          string         `json:"listen"`
		RestartRequired bool           `json:"restart_required"`
		RestartReasons  []string       `json:"restart_reasons"`
		Companion       map[string]any `json:"companion"`
		Compression     map[string]any `json:"compression"`
	}
	resp.decode(t, &status)
	if status.Version != "test-build" || status.Listen == "" || status.Companion == nil || status.Compression == nil {
		t.Fatalf("admin status = %+v", status)
	}
	engines, ok := status.Compression["engines"].([]any)
	if !ok || len(engines) != 2 {
		t.Fatalf("compression engines = %v, want server then browser", status.Compression["engines"])
	}
	for i, wantID := range []string{"server", "browser"} {
		eng, ok := engines[i].(map[string]any)
		if !ok || eng["id"] != wantID {
			t.Fatalf("engine %d = %v, want id %s", i, engines[i], wantID)
		}
		if _, ok := eng["enabled"]; !ok {
			t.Fatalf("engine %d missing enabled: %v", i, eng)
		}
		if _, ok := eng["ready"]; !ok {
			t.Fatalf("engine %d missing ready: %v", i, eng)
		}
	}

	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/backups", nil)
	resp.expect(t, http.StatusOK)
	var backupResp struct {
		Backup struct {
			Name  string `json:"name"`
			Files int    `json:"files"`
			Bytes int64  `json:"bytes"`
		} `json:"backup"`
	}
	resp.decode(t, &backupResp)
	name := backupResp.Backup.Name
	if name == "" || backupResp.Backup.Files == 0 || backupResp.Backup.Bytes == 0 {
		t.Fatalf("created backup = %+v", backupResp.Backup)
	}

	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/backups", nil)
	resp.expect(t, http.StatusOK)
	var list struct {
		Backups []struct {
			Name string `json:"name"`
		} `json:"backups"`
	}
	resp.decode(t, &list)
	if len(list.Backups) != 1 || list.Backups[0].Name != name {
		t.Fatalf("backups list = %+v", list.Backups)
	}

	resp = h.jsonReq(t, bob, http.MethodGet, "/admin/backups/databases", nil)
	resp.expect(t, http.StatusForbidden)
	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/backups/databases?check=maybe", nil)
	resp.expect(t, http.StatusBadRequest)
	for _, check := range []bool{false, true} {
		path := "/admin/backups/databases"
		want := backup.Integrity("")
		if check {
			path += "?check=true"
			want = backup.IntegrityOK
		}
		resp = h.jsonReq(t, admin, http.MethodGet, path, nil)
		resp.expect(t, http.StatusOK)
		var summary backup.DatabaseSummary
		resp.decode(t, &summary)
		if len(summary.Databases) < 2 || summary.Bytes == 0 || summary.Integrity != want {
			t.Fatalf("databases (check=%v) = %+v", check, summary)
		}
		for _, db := range summary.Databases {
			if db.Bytes == 0 || db.Integrity != want {
				t.Fatalf("database (check=%v) = %+v", check, db)
			}
		}
	}

	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/backups/pending", nil)
	resp.expect(t, http.StatusOK)
	var pending struct {
		Pending bool `json:"pending"`
	}
	resp.decode(t, &pending)
	if pending.Pending {
		t.Fatal("pending restore reported before staging")
	}

	h.jsonReq(t, admin, http.MethodPost, "/admin/backups/pending/apply", nil).expect(t, http.StatusConflict)

	// Stage restore records pending + restart_required without swapping live data.
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/backups/"+name+"/restore", nil)
	resp.expect(t, http.StatusOK)
	var staged struct {
		Pending struct {
			Source string `json:"source"`
		} `json:"pending"`
		RestartRequired bool `json:"restart_required"`
	}
	resp.decode(t, &staged)
	if staged.Pending.Source != name || !staged.RestartRequired {
		t.Fatalf("staged restore = %+v", staged)
	}

	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/backups/pending", nil)
	resp.expect(t, http.StatusOK)
	var pendingAfter struct {
		Pending bool `json:"pending"`
		Restore *struct {
			Source string `json:"source"`
		} `json:"restore"`
	}
	resp.decode(t, &pendingAfter)
	if !pendingAfter.Pending || pendingAfter.Restore == nil || pendingAfter.Restore.Source != name {
		t.Fatalf("pending after stage = %+v", pendingAfter)
	}

	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &status)
	if !status.RestartRequired || !containsString(status.RestartReasons, "restore_pending") {
		t.Fatalf("status after stage = %+v", status)
	}

	h.jsonReq(t, bob, http.MethodDelete, "/admin/backups/pending", nil).expect(t, http.StatusForbidden)
	h.jsonReq(t, admin, http.MethodDelete, "/admin/backups/pending", nil).expect(t, http.StatusOK)
	h.jsonReq(t, admin, http.MethodDelete, "/admin/backups/pending", nil).expect(t, http.StatusNotFound)
	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusOK)
	status.RestartReasons = nil
	resp.decode(t, &status)
	if containsString(status.RestartReasons, "restore_pending") {
		t.Fatalf("status after cancel = %+v", status)
	}

	resp = h.jsonReq(t, admin, http.MethodDelete, "/admin/backups/"+name, nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/backups", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &list)
	if len(list.Backups) != 0 {
		t.Fatalf("backups after delete = %+v", list.Backups)
	}
}

func TestProfileResetIntegrationFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPut, "/ui-state/ui1/layout/panel", map[string]any{
		"revision": 0,
		"value":    map[string]any{"open": true},
	})
	resp.expect(t, http.StatusOK)

	// Seed API config, connection, and secret that reset must preserve by default.
	resp = h.jsonReq(t, client, http.MethodPut, "/secrets/reset-key", map[string]any{
		"value":   "sk-reset",
		"account": "Default",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"name":            "Reset API",
		"protocol":        "openai",
		"base_url":        "http://127.0.0.1:9999/v1",
		"endpoint_mode":   "api",
		"auth_mode":       "bearer",
		"secret_name":     "reset-key",
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusOK)
	var apiResp struct {
		API struct {
			ID string `json:"id"`
		} `json:"api"`
	}
	resp.decode(t, &apiResp)
	if apiResp.API.ID == "" {
		t.Fatal("api id missing before reset")
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "reset-conn",
		"type":            "chat",
		"api_id":          apiResp.API.ID,
		"model":           "gpt-test",
		"context_size":    8192,
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusOK)
	var connResp struct {
		Connection struct {
			ID string `json:"id"`
		} `json:"connection"`
	}
	resp.decode(t, &connResp)
	if connResp.Connection.ID == "" {
		t.Fatal("connection id missing before reset")
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/universes", map[string]any{
		"name": "Reset World",
		"data": map[string]any{},
	})
	resp.expect(t, http.StatusOK)
	var card struct {
		Universe struct {
			ID string `json:"id"`
		} `json:"universe"`
	}
	resp.decode(t, &card)
	if card.Universe.ID == "" {
		t.Fatal("universe id missing before reset")
	}

	// Default reset request {} preserves API configs, connections, and secrets.
	resp = h.jsonReq(t, client, http.MethodPost, "/profile/reset", map[string]any{})
	resp.expect(t, http.StatusOK)
	var reset struct {
		Values      map[string]any `json:"values"`
		CatalogHash string         `json:"catalog_hash"`
	}
	resp.decode(t, &reset)
	if reset.CatalogHash == "" {
		t.Fatalf("reset response = %+v", reset)
	}
	if _, ok := reset.Values["generation"]; !ok {
		t.Fatalf("seeds not reapplied in reset values: %v", reset.Values)
	}

	// UI-state is cleared.
	resp = h.jsonReq(t, client, http.MethodPost, "/ui-state/read", map[string]any{
		"ui":     "ui1",
		"select": map[string]any{"layout": []string{}},
	})
	resp.expect(t, http.StatusOK)
	var read struct {
		Rows []any `json:"rows"`
	}
	resp.decode(t, &read)
	if len(read.Rows) != 0 {
		t.Fatalf("ui-state rows after reset = %+v", read.Rows)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/ui-state/ui1/layout/panel", nil)
	resp.expect(t, http.StatusNotFound)

	// User library content is cleared; shipped templates are restored.
	resp = h.jsonReq(t, client, http.MethodGet, "/universes", nil)
	resp.expect(t, http.StatusOK)
	var resetList struct {
		Universes []struct {
			DisplayName string `json:"display_name"`
			Name        string `json:"name"`
		} `json:"universes"`
	}
	resp.decode(t, &resetList)
	shippedRestored := false
	for _, card := range resetList.Universes {
		if card.DisplayName == "Reset World" {
			t.Fatalf("user universe survived reset: %+v", resetList.Universes)
		}
		if card.Name == "7L7_Direct Chat" {
			shippedRestored = true
		}
	}
	if !shippedRestored || len(resetList.Universes) == 0 {
		t.Fatalf("universes after reset missing shipped templates: %+v", resetList.Universes)
	}

	// Provenance is re-seeded.
	resp = h.jsonReq(t, client, http.MethodGet, "/defaults", nil)
	resp.expect(t, http.StatusOK)
	var defaults defaultsView
	resp.decode(t, &defaults)
	if len(defaults.Provenance) == 0 || defaults.Skipped {
		t.Fatalf("defaults after reset = %+v", defaults)
	}
	for _, p := range defaults.Provenance {
		if p.Status != "seeded" {
			t.Fatalf("post-reset provenance %s/%s = %q", p.Unit, p.Path, p.Status)
		}
	}

	// Credentials/connections survive the default reset unchanged.
	for _, check := range []struct {
		path string
		want string
	}{
		{"/secrets", "reset-key"},
		{"/apis", apiResp.API.ID},
		{"/connections", connResp.Connection.ID},
	} {
		resp = h.jsonReq(t, client, http.MethodGet, check.path, nil)
		resp.expect(t, http.StatusOK)
		if !strings.Contains(string(resp.Body), check.want) {
			t.Fatalf("%s after default reset missing %q: %s", check.path, check.want, string(resp.Body))
		}
	}

	// Explicit opt-in deletion: keep flags false delete connections and secrets.
	resp = h.jsonReq(t, client, http.MethodPost, "/profile/reset", map[string]any{
		"keep_connections": false,
		"keep_secrets":     false,
	})
	resp.expect(t, http.StatusOK)
	for _, check := range []struct {
		path string
		want string
	}{
		{"/secrets", `"secrets":[]`},
		{"/apis", `"apis":[]`},
		{"/connections", `"connections":[]`},
	} {
		resp = h.jsonReq(t, client, http.MethodGet, check.path, nil)
		resp.expect(t, http.StatusOK)
		if !strings.Contains(string(resp.Body), check.want) {
			t.Fatalf("%s after explicit drop missing %q: %s", check.path, check.want, string(resp.Body))
		}
	}
}

func containsString(values []string, want string) bool {
	for _, v := range values {
		if v == want {
			return true
		}
	}
	return false
}
