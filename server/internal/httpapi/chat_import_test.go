package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/storage"
)

func readChatJSON(t *testing.T, archive []byte) map[string]any {
	t.Helper()
	_, files, err := bundle.Read(bytes.NewReader(archive), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("read archive: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(files[0].Data, &doc); err != nil {
		t.Fatalf("decode chat.json: %v", err)
	}
	return doc
}

func chatArchive(t *testing.T, doc map[string]any) []byte {
	t.Helper()
	data, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := bundle.Buffer(bundle.Manifest{Kind: "chat", Name: "x", ExportedAt: "2026-01-01T00:00:00Z"},
		[]bundle.File{{Path: "chat_x/chat.json", Data: data, Mode: 0o644}})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestChatImport(t *testing.T) {
	ctx := context.Background()
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	accountID := h.setupAdmin(t, client).Account.ID
	sp := chatTestSpace(t, h, accountID)
	source := createChatForTest(t, h, client, "Night Watch")

	resp := h.jsonReq(t, client, http.MethodPost, "/characters", map[string]any{"name": "Rowan"})
	resp.expect(t, http.StatusOK)
	var sheet httpapi.CharacterResponse
	resp.decode(t, &sheet)
	roster, err := sp.Party.Get(ctx, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Two saves, so the kept member is not member 1.
	for _, members := range [][]party.MemberInput{
		{{Name: "Gone"}},
		{{Name: "Rowan", CharacterID: sheet.Character.ID, Triggers: []string{"always"}}},
	} {
		roster, err = sp.Party.Put(ctx, source.ID, party.PutInput{ExpectedRevision: roster.Revision,
			User: party.UserInput{Name: "Ash"}, Members: members, Order: "roster", ResponseMode: "grouped", UniverseReaction: "off"})
		if err != nil {
			t.Fatal(err)
		}
	}
	memberID := roster.Members[0].ID
	for _, in := range []chat.RowInput{
		{Role: "user", Text: "Who goes there?"},
		{Role: "assistant", Text: "The gate stays shut.", Meta: chat.RowMeta{Phase: "reply", JobID: "job_old"}},
		{Role: "assistant", Author: "Rowan", MemberID: memberID, Text: "I heard a horn.", Origin: "party", Meta: chat.RowMeta{Phase: "party"}},
	} {
		if _, err := sp.Chat.AppendRow(ctx, source.ID, in); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := sp.Chat.CreateStarred(ctx, source.ID, chat.StarredCreateInput{Title: "Horn", Text: "Two blasts mean danger."}); err != nil {
		t.Fatal(err)
	}
	if err := sp.Chat.WriteTx(ctx, source.ID, func(tx storage.Tx) error {
		return sp.Extensions.ImportTx(ctx, tx, []extensions.Record{{ExtUID: "mood", Namespace: "state", Entry: "rowan", ValueJSON: `{"calm":1.50}`}})
	}); err != nil {
		t.Fatal(err)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/bundles/archive/chat/"+source.ID, nil)
	resp.expect(t, http.StatusOK)
	archive := resp.Body

	importInto := func(h *testHarness, client *http.Client, raw []byte) httpapi.BundleImportResponse {
		t.Helper()
		resp := h.request(t, client, http.MethodPost, "/bundles/import-archive", raw, "application/zstd", nil)
		resp.expect(t, http.StatusOK)
		var out httpapi.BundleImportResponse
		resp.decode(t, &out)
		if len(out.Results) != 1 || out.Results[0].Action != "added" || out.Results[0].Name != "Night Watch" {
			t.Fatalf("import = %s", resp.Body)
		}
		return out
	}

	got := importInto(h, client, archive)
	if len(got.Unresolved) != 0 || got.Results[0].ID == source.ID {
		t.Fatalf("import = %+v", got)
	}
	chatID := got.Results[0].ID
	before, err := sp.Chat.AllRows(ctx, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	after, err := sp.Chat.AllRows(ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != 3 {
		t.Fatalf("rows = %+v", after)
	}
	for i, r := range after {
		want := before[i]
		if r.ID == want.ID || r.Meta.JobID != "" {
			t.Fatalf("row %d keeps an id of the source chat: %+v", i, r)
		}
		if r.Text != want.Text || r.Role != want.Role || r.Author != want.Author || r.MemberID != want.MemberID ||
			r.Position != want.Position || r.TurnOrdinal != want.TurnOrdinal || r.CreatedAt != want.CreatedAt {
			t.Fatalf("row %d = %+v, want %+v", i, r, want)
		}
	}
	imported, err := sp.Party.Get(ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if len(imported.Members) != 1 || imported.Members[0].ID != memberID || imported.Members[0].CharacterID != sheet.Character.ID ||
		imported.User.Name != "Ash" || imported.ResponseMode != "grouped" {
		t.Fatalf("party = %+v", imported)
	}
	notes, err := sp.Chat.ListStarred(ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if len(notes) != 1 || notes[0].Missing || notes[0].Text != "Two blasts mean danger." {
		t.Fatalf("starred = %+v", notes)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/bundles/archive/chat/"+chatID, nil)
	resp.expect(t, http.StatusOK)
	records := readChatJSON(t, resp.Body)["extensions"].([]any)
	if len(records) != 1 || records[0].(map[string]any)["value_json"] != `{"calm":1.50}` {
		t.Fatalf("extensions = %v", records)
	}
	// A member added later never takes an id the chat already used.
	imported, err = sp.Party.Put(ctx, chatID, party.PutInput{ExpectedRevision: imported.Revision,
		Members: []party.MemberInput{{Name: "New"}}, Order: "roster", ResponseMode: "grouped", UniverseReaction: "off"})
	if err != nil {
		t.Fatal(err)
	}
	if imported.Members[0].ID == memberID {
		t.Fatalf("member id %s was handed out again", memberID)
	}

	t.Run("another profile", func(t *testing.T) {
		other := newHarness(t, harnessOptions{})
		client := newJarClient(t)
		accountID := other.setupAdmin(t, client).Account.ID
		doc := readChatJSON(t, archive)
		settings := doc["settings"].(map[string]any)
		settings["universe_id"], settings["scenario"] = "card-elsewhere", "Siege"
		settings["lorebook.refs"] = []string{"book-elsewhere"}
		settings["connection_id"] = "conn-elsewhere"
		got := importInto(other, client, chatArchive(t, doc))
		all := strings.Join(got.Unresolved, "\n")
		for _, want := range []string{"card-elsewhere", "book-elsewhere", "Rowan"} {
			if !strings.Contains(all, want) {
				t.Errorf("unresolved %q lacks %q", all, want)
			}
		}
		sp := chatTestSpace(t, other, accountID)
		stored, err := sp.Chat.GetSettings(ctx, got.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		if stored.Values["universe_id"] != "" || stored.Values["scenario"] != "" || stored.Values["connection_id"] != nil {
			t.Errorf("settings = %v", stored.Values)
		}
	})

	t.Run("bad files leave nothing", func(t *testing.T) {
		chatsBefore, err := sp.Chat.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		row := func(doc map[string]any, i int) map[string]any { return doc["rows"].([]any)[i].(map[string]any) }
		for name, change := range map[string]func(doc map[string]any){
			"unknown field":     func(doc map[string]any) { doc["surprise"] = true },
			"no name":           func(doc map[string]any) { doc["chat"].(map[string]any)["name"] = " " },
			"role":              func(doc map[string]any) { row(doc, 1)["role"] = "wizard" },
			"shared position":   func(doc map[string]any) { row(doc, 1)["position"] = row(doc, 0)["position"] },
			"negative position": func(doc map[string]any) { row(doc, 0)["position"] = -4 },
			"variant index":     func(doc map[string]any) { row(doc, 1)["variants"] = []string{"a", "b"} },
			"member id": func(doc map[string]any) {
				doc["party"].(map[string]any)["members"].([]any)[0].(map[string]any)["id"] = "user"
			},
			"extension value": func(doc map[string]any) {
				doc["extensions"].([]any)[0].(map[string]any)["value_json"] = "{"
			},
		} {
			doc := readChatJSON(t, archive)
			change(doc)
			resp := h.request(t, client, http.MethodPost, "/bundles/import-archive", chatArchive(t, doc), "application/zstd", nil)
			if resp.Status < 400 || resp.Status >= 500 {
				t.Errorf("%s: status %d %s", name, resp.Status, resp.Body)
			}
		}
		chatsAfter, err := sp.Chat.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(chatsAfter) != len(chatsBefore) {
			t.Errorf("chats = %d, want %d", len(chatsAfter), len(chatsBefore))
		}
		files, err := filepath.Glob(filepath.Join(h.userDir(accountID), "chats", "*.db"))
		if err != nil {
			t.Fatal(err)
		}
		if len(files) == 0 {
			entries, _ := os.ReadDir(h.userDir(accountID))
			t.Fatalf("no chat files found in %v", entries)
		}
		if len(files) != len(chatsBefore) {
			t.Errorf("chat files = %d, want %d", len(files), len(chatsBefore))
		}
	})
}
