package httpapi_test

import (
	"bufio"
	"context"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/storage"
)

// openFeed opens the feed of a signed-in window; the channel closes when it ends.
func (h *testHarness) openFeed(t *testing.T, client *http.Client) <-chan struct{} {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.ts.URL+"/ui-state/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("feed: %s", resp.Status)
	}
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		defer resp.Body.Close()
		for lines := bufio.NewScanner(resp.Body); lines.Scan(); {
		}
	}()
	return ended
}

func mustEnd(t *testing.T, feed <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-feed:
	case <-time.After(5 * time.Second):
		t.Fatalf("%s left the open window's feed running", what)
	}
}

func TestAdminUsers(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin, bob := newJarClient(t), newJarClient(t)
	adminID := h.setupAdmin(t, admin).Account.ID
	type account struct {
		ID       string `json:"id"`
		Revision int64  `json:"revision"`
	}
	create := func(name string) account {
		var out struct{ Account account }
		resp := h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{"username": name, "password": "password123"})
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		return out.Account
	}
	bobAcct, idle := create("bob"), create("idle")

	type stats struct {
		AccountID    string `json:"account_id"`
		LastActiveAt int64  `json:"last_active_at"`
		Devices      int    `json:"devices"`
		Chats        int    `json:"chats"`
		MediaBytes   int64  `json:"media_bytes"`
	}
	statsOf := func(id string) stats {
		t.Helper()
		var out struct{ Accounts []stats }
		resp := h.jsonReq(t, admin, http.MethodGet, "/admin/account-stats", nil)
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		for _, s := range out.Accounts {
			if s.AccountID == id {
				return s
			}
		}
		t.Fatalf("no stats of %s", id)
		return stats{}
	}
	usageOf := func(id string) (out struct {
		Totals struct {
			Calls        int   `json:"calls"`
			PromptTokens int64 `json:"prompt_tokens"`
		}
	}) {
		t.Helper()
		resp := h.jsonReq(t, admin, http.MethodGet, "/admin/accounts/"+id+"/usage", nil)
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		return out
	}
	online := func(id string) bool {
		t.Helper()
		var out struct {
			Server struct {
				CPUs   int   `json:"cpus"`
				Memory int64 `json:"memory_bytes"`
				Disk   int64 `json:"disk_free_bytes"`
			}
			Accounts []struct {
				AccountID string `json:"account_id"`
				Online    bool   `json:"online"`
			}
		}
		resp := h.jsonReq(t, admin, http.MethodGet, "/admin/load", nil)
		resp.expect(t, http.StatusOK)
		resp.decode(t, &out)
		if out.Server.CPUs == 0 || out.Server.Memory == 0 || out.Server.Disk == 0 {
			t.Fatalf("server load = %+v", out.Server)
		}
		for _, a := range out.Accounts {
			if a.AccountID == id {
				return a.Online
			}
		}
		return false
	}

	// Looking at an account that was never used leaves no trace of a space.
	if s := statsOf(idle.ID); s.LastActiveAt != 0 || s.Devices != 0 || s.Chats != 0 || s.MediaBytes != 0 || usageOf(idle.ID).Totals.Calls != 0 {
		t.Fatalf("unused account = %+v", s)
	}
	if _, err := os.Stat(h.userDir(idle.ID)); !os.IsNotExist(err) {
		t.Fatalf("looking created a space: %v", err)
	}

	h.login(t, bob, "bob", "password123")
	h.jsonReq(t, bob, http.MethodGet, "/account", nil).expect(t, http.StatusOK)
	sp, release, err := h.spaces.BeginUse(t.Context(), bobAcct.ID)
	if err != nil {
		t.Fatal(err)
	}
	err = sp.DB.Write(t.Context(), func(tx storage.Tx) error {
		_, err := tx.Exec(t.Context(), `INSERT INTO llm_call (id, job_id, created_at, record_json, request_json)
			VALUES ('c1', '', 1, '{"id":"c1","prompt_tokens":70,"reported":true}', 'secret prompt')`)
		return err
	})
	release()
	if err != nil {
		t.Fatal(err)
	}
	if s := statsOf(bobAcct.ID); s.LastActiveAt == 0 || s.Devices != 1 || s.MediaBytes != 0 {
		t.Fatalf("active account = %+v", s)
	}
	if u := usageOf(bobAcct.ID); u.Totals.Calls != 1 {
		t.Fatalf("usage = %+v", u)
	}
	// The same from the files of a closed space.
	if err := h.spaces.Close(t.Context()); err != nil {
		t.Fatal(err)
	}
	if u := usageOf(bobAcct.ID); u.Totals.Calls != 1 {
		t.Fatalf("usage of a closed space = %+v", u)
	}
	if online(bobAcct.ID) {
		t.Fatal("online without a window")
	}
	for _, path := range []string{"/admin/account-stats", "/admin/load", "/admin/accounts/" + bobAcct.ID + "/usage"} {
		h.jsonReq(t, bob, http.MethodGet, path, nil).expect(t, http.StatusForbidden)
	}

	// Signing out ends the open window too, and only that account's.
	bobFeed, adminFeed := h.openFeed(t, bob), h.openFeed(t, admin)
	if !online(bobAcct.ID) {
		t.Fatal("not online with an open window")
	}
	h.jsonReq(t, admin, http.MethodPost, "/admin/accounts/"+bobAcct.ID+"/sign-out", map[string]any{}).expect(t, http.StatusOK)
	mustEnd(t, bobFeed, "signing out")
	h.jsonReq(t, bob, http.MethodGet, "/account", nil).expect(t, http.StatusUnauthorized)
	if s := statsOf(bobAcct.ID); s.Devices != 0 || s.LastActiveAt == 0 {
		t.Fatalf("after signing out = %+v", s)
	}
	resp := h.jsonReq(t, admin, http.MethodGet, "/admin/audit?account_id="+bobAcct.ID, nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), "admin_sign_out") {
		t.Fatalf("not in the audit log: %s", resp.Body)
	}
	// On the admin's own account it keeps the session in use.
	h.jsonReq(t, admin, http.MethodPost, "/admin/accounts/"+adminID+"/sign-out", map[string]any{}).expect(t, http.StatusOK)
	select {
	case <-adminFeed:
		t.Fatal("the admin's own window was signed out")
	default:
	}

	// Deactivating and deleting work while a window is open.
	h.login(t, bob, "bob", "password123")
	bobFeed = h.openFeed(t, bob)
	h.jsonReq(t, admin, http.MethodDelete, "/admin/accounts/"+bobAcct.ID, map[string]any{"expected_revision": bobAcct.Revision}).expect(t, http.StatusOK)
	mustEnd(t, bobFeed, "deleting")
	if _, err := os.Stat(h.userDir(bobAcct.ID)); !os.IsNotExist(err) {
		t.Fatalf("files of the deleted account: %v", err)
	}
	h.login(t, bob, "idle", "password123")
	bobFeed = h.openFeed(t, bob)
	h.jsonReq(t, admin, http.MethodPatch, "/admin/accounts/"+idle.ID, map[string]any{"expected_revision": idle.Revision, "active": false}).expect(t, http.StatusOK)
	mustEnd(t, bobFeed, "deactivating")
}
