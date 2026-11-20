package httpapi_test

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestBackupRoutes(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	client := newJarClient(t)

	res, _ := authJSON(t, client, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"admin","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}

	res, body := authJSON(t, client, http.MethodGet, stack.server.URL+"/system/backups", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list = %d %+v", res.StatusCode, body)
	}
	if backups, _ := body["backups"].([]any); len(backups) != 0 {
		t.Fatalf("initial backups = %+v", backups)
	}

	res, body = authJSON(t, client, http.MethodPost, stack.server.URL+"/system/backups", "")
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d %+v", res.StatusCode, body)
	}
	name, _ := body["name"].(string)
	if name == "" {
		t.Fatalf("created backup = %+v", body)
	}

	res, body = authJSON(t, client, http.MethodGet, stack.server.URL+"/system/backups", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list after create = %d %+v", res.StatusCode, body)
	}
	if backups, _ := body["backups"].([]any); len(backups) != 1 {
		t.Fatalf("backups after create = %+v", backups)
	}

	download, err := client.Get(stack.server.URL + "/system/backups/" + name + "/download")
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	raw, _ := io.ReadAll(download.Body)
	_ = download.Body.Close()
	if download.StatusCode != http.StatusOK || len(raw) == 0 ||
		!strings.Contains(download.Header.Get("Content-Type"), "zip") {
		t.Fatalf("download = %d %q (%d bytes)", download.StatusCode, download.Header.Get("Content-Type"), len(raw))
	}

	res, body = authJSON(t, client, http.MethodGet, stack.server.URL+"/system/backups/"+name, "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("get = %d %+v", res.StatusCode, body)
	}
	manifest, _ := body["manifest"].(map[string]any)
	if manifest["format"] != "chronicles-decree-backup" {
		t.Fatalf("manifest = %+v", manifest)
	}

	res, body = authJSON(t, client, http.MethodPost, stack.server.URL+"/system/backups/"+name+"/restore", "")
	if res.StatusCode != http.StatusAccepted || body["restart_required"] != true {
		t.Fatalf("restore = %d %+v", res.StatusCode, body)
	}
	res, body = authJSON(t, client, http.MethodGet, stack.server.URL+"/system/backups/pending", "")
	if res.StatusCode != http.StatusOK || body["staged"] != true {
		t.Fatalf("pending = %d %+v", res.StatusCode, body)
	}

	res, _ = authJSON(t, client, http.MethodDelete, stack.server.URL+"/system/backups/"+name, "")
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete = %d", res.StatusCode)
	}
}
