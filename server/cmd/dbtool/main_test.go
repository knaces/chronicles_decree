package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
)

// seedProfile creates users/<user>/profile.db and writes one ui scope row per
// entry in rows[uiID][key].
func seedProfile(t *testing.T, dataDir, user string, rows map[string]map[string]string) {
	t.Helper()
	userDir := filepath.Join(dataDir, "users", user)
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", userDir, err)
	}
	store, err := storage.Open(userDir)
	if err != nil {
		t.Fatalf("Open profile: %v", err)
	}
	for uiID, entries := range rows {
		for key, value := range entries {
			if _, _, err := store.PutUIState(context.Background(), storage.UIStateWrite{
				UIID: uiID, Namespace: "ns_one", Key: key, Scope: "ui",
				Value: json.RawMessage(value), HasValue: true,
			}); err != nil {
				t.Fatalf("PutUIState %s/%s: %v", uiID, key, err)
			}
		}
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close profile: %v", err)
	}
}

func profileUsage(t *testing.T, dataDir, user string) []storage.UIStateUISummary {
	t.Helper()
	store, err := storage.Open(filepath.Join(dataDir, "users", user))
	if err != nil {
		t.Fatalf("Open profile for usage: %v", err)
	}
	defer func() { _ = store.Close() }()
	usage, err := store.ListUIStateUsage(context.Background())
	if err != nil {
		t.Fatalf("ListUIStateUsage: %v", err)
	}
	return usage
}

func TestVerifyUIState(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	seedProfile(t, dataDir, "1", map[string]map[string]string{
		"default": {"k.1": `{"a":1}`, "k.2": `{"b":22}`},
		"classic": {"k.1": `{"c":333}`},
	})

	var out bytes.Buffer
	if err := run([]string{"-data", dataDir, "-verify-ui-state"}, &out); err != nil {
		t.Fatalf("verify: %v", err)
	}
	wantLines := []string{
		fmt.Sprintf("users/1: classic -> 1 rows / %d bytes", len(`{"c":333}`)),
		fmt.Sprintf("users/1: default -> 2 rows / %d bytes", len(`{"a":1}`)+len(`{"b":22}`)),
	}
	gotLines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(gotLines) != len(wantLines) {
		t.Fatalf("verify lines = %q", gotLines)
	}
	for i, want := range wantLines {
		if gotLines[i] != want {
			t.Fatalf("line %d = %q, want %q", i, gotLines[i], want)
		}
	}

	out.Reset()
	if err := run([]string{"-data", dataDir, "-verify-ui-state",
		"-expect-ui-ids", "default,classic"}, &out); err != nil {
		t.Fatalf("verify expected ids: %v", err)
	}

	if err := run([]string{"-data", dataDir, "-verify-ui-state",
		"-expect-ui-ids", "default"}, io.Discard); err == nil ||
		!strings.Contains(err.Error(), `"classic" is not listed`) {
		t.Fatalf("unlisted id = %v", err)
	}
	if err := run([]string{"-data", dataDir, "-verify-ui-state",
		"-expect-ui-ids", "default,classic,react"}, io.Discard); err == nil ||
		!strings.Contains(err.Error(), `"react" is absent`) {
		t.Fatalf("absent id = %v", err)
	}
}

// Regression: a relative -data must resolve before the read-only file: URI is
// built, or SQLite looks for the DB under the filesystem root.
func TestVerifyUIStateRelativeDataPath(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	seedProfile(t, dataDir, "1", map[string]map[string]string{
		"default": {"k.1": `{"a":1}`},
	})
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	rel, err := filepath.Rel(wd, dataDir)
	if err != nil {
		t.Fatalf("relative data dir: %v", err)
	}
	var out bytes.Buffer
	if err := run([]string{"-data", rel, "-verify-ui-state",
		"-expect-ui-ids", "default"}, &out); err != nil {
		t.Fatalf("verify relative data dir %q: %v", rel, err)
	}
	if !strings.Contains(out.String(), "users/1: default -> 1 rows /") {
		t.Fatalf("verify relative output = %q", out.String())
	}
}

func TestVerifyUIStateNoProfiles(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	var out bytes.Buffer
	if err := run([]string{"-data", dataDir, "-verify-ui-state"}, &out); err != nil {
		t.Fatalf("verify no profiles: %v", err)
	}
	if !strings.Contains(out.String(), "no profile databases under") {
		t.Fatalf("verify no profiles output = %q", out.String())
	}
	if err := run([]string{"-data", dataDir, "-verify-ui-state",
		"-expect-ui-ids", "default"}, io.Discard); err == nil {
		t.Fatal("expected ids with no profiles should fail")
	}
}

func TestRelabelUIStateMovesRows(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	seedProfile(t, dataDir, "1", map[string]map[string]string{
		"react": {"k.1": `{"a":1}`, "k.2": `{"b":22}`},
	})

	var out bytes.Buffer
	if err := run([]string{"-data", dataDir, "-relabel-ui-state",
		"-from", "react", "-to", "default"}, &out); err != nil {
		t.Fatalf("relabel: %v", err)
	}
	if got, want := strings.TrimSpace(out.String()), "users/1: moved 2 rows react -> default"; got != want {
		t.Fatalf("relabel output = %q, want %q", got, want)
	}
	usage := profileUsage(t, dataDir, "1")
	if len(usage) != 1 || usage[0].UIID != "default" || usage[0].Rows != 2 {
		t.Fatalf("usage after relabel = %+v", usage)
	}
}

func TestRelabelUIStateConflictNeedsOverwrite(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	seedProfile(t, dataDir, "1", map[string]map[string]string{
		"react":   {"k.1": `{"v":"react"}`},
		"default": {"k.1": `{"v":"default"}`},
	})

	err := run([]string{"-data", dataDir, "-relabel-ui-state",
		"-from", "react", "-to", "default"}, io.Discard)
	if !errors.Is(err, storage.ErrRelabelConflict) {
		t.Fatalf("conflict = %v, want ErrRelabelConflict", err)
	}
	usage := profileUsage(t, dataDir, "1")
	if len(usage) != 2 || usage[0].UIID != "default" || usage[1].UIID != "react" {
		t.Fatalf("usage after conflict = %+v", usage)
	}

	var out bytes.Buffer
	if err := run([]string{"-data", dataDir, "-relabel-ui-state",
		"-from", "react", "-to", "default", "-overwrite"}, &out); err != nil {
		t.Fatalf("overwrite relabel: %v", err)
	}
	if got, want := strings.TrimSpace(out.String()), "users/1: moved 1 rows react -> default"; got != want {
		t.Fatalf("overwrite output = %q, want %q", got, want)
	}
	usage = profileUsage(t, dataDir, "1")
	if len(usage) != 1 || usage[0].UIID != "default" || usage[0].Rows != 1 {
		t.Fatalf("usage after overwrite = %+v", usage)
	}
	store, err := storage.Open(filepath.Join(dataDir, "users", "1"))
	if err != nil {
		t.Fatalf("Open profile: %v", err)
	}
	defer func() { _ = store.Close() }()
	row, err := store.GetUIState(context.Background(), "default", "ns_one", "k.1", "ui")
	if err != nil || !strings.Contains(string(row.Value), "react") {
		t.Fatalf("overwritten row = %+v, err=%v", row, err)
	}
}

func TestRelabelUIStateEmptyTable(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	seedProfile(t, dataDir, "1", nil)

	var out bytes.Buffer
	if err := run([]string{"-data", dataDir, "-relabel-ui-state",
		"-from", "default", "-to", "classic"}, &out); err != nil {
		t.Fatalf("empty relabel: %v", err)
	}
	if got, want := strings.TrimSpace(out.String()), "users/1: moved 0 rows default -> classic"; got != want {
		t.Fatalf("empty relabel output = %q, want %q", got, want)
	}
	if usage := profileUsage(t, dataDir, "1"); len(usage) != 0 {
		t.Fatalf("usage after empty relabel = %+v", usage)
	}
}

func TestRelabelUIStateRejectsSameID(t *testing.T) {
	t.Parallel()
	err := run([]string{"-data", t.TempDir(), "-relabel-ui-state",
		"-from", "default", "-to", "default"}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "must differ") {
		t.Fatalf("same id = %v", err)
	}
}

func TestUIStateModeFlagGuards(t *testing.T) {
	t.Parallel()
	cases := [][]string{
		{"-verify-ui-state", "-relabel-ui-state"},
		{"-verify-ui-state", "-check"},
		{"-relabel-ui-state", "-from", "a", "-to", "b", "-out", "x"},
		{"-expect-ui-ids", "default"},
		{"-from", "default"},
		{"-verify-ui-state", "-expect-ui-ids", "bad id"},
	}
	for _, args := range cases {
		if err := run(args, io.Discard); err == nil {
			t.Fatalf("%v: expected an error", args)
		}
	}
}
