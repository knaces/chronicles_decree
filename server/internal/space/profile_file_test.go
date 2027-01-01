package space

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/profilefile"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/uistate"
	"chronicles-decree/server/internal/universe"
)

// png1 is a 1x1 picture.
var png1 = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82")

type profileFixture struct {
	sp                          *Space
	chat, row, image            string
	universe, character, bookID string
	connection                  string
}

func ok[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func newProfileFixture(t *testing.T) profileFixture {
	t.Helper()
	ctx := context.Background()
	sp, clk, _, _ := newInternalSpace(t)
	f := profileFixture{sp: sp}
	conn := createConnectionInternal(t, sp, seedProviderAPIInternal(t, sp), "Main model", 8192)
	f.connection = conn.ID
	card := ok[universe.Card](t)(sp.Universes.Create(ctx, universe.CardInput{Name: "Old harbour"}))
	f.universe = card.ID
	sheet := ok[character.Sheet](t)(sp.Characters.Create(ctx, character.SheetInput{Name: "Mira", Persona: true}))
	f.character = sheet.ID
	if _, err := sp.Media.Add(ctx, "character", sheet.ID, png1, []string{"happy"}, ""); err != nil {
		t.Fatal(err)
	}
	var book lorebook.Book
	err := sp.DB.Write(ctx, func(tx storage.Tx) (err error) {
		book, _, err = sp.Lorebooks.CreateBookWithEntriesTx(ctx, tx, lorebook.BundleItem{Name: "Tides",
			Entries: []lorebook.EntryInput{{Key: "moon", Spec: json.RawMessage(`{"description":"Two moons."}`)}}})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	f.bookID = book.ID
	if err := sp.Catalog.SetFavorite(ctx, "lorebook", book.ID, true); err != nil {
		t.Fatal(err)
	}

	clk.Advance(time.Hour)
	doc, err := json.Marshal(map[string]any{
		"chat": map[string]any{"name": "First night"},
		"settings": map[string]any{
			"universe_id": card.ID, "lorebook.refs": []string{book.ID}, "connection_id": conn.ID,
		},
		"rows": []any{
			map[string]any{"id": library.NewID(), "position": 1024, "role": "user", "text": "Hello \"" + card.ID + "\"", "variants": []string{}},
			map[string]any{"id": library.NewID(), "position": 2048, "role": "assistant", "text": "Good evening.", "variants": []string{}},
		},
		"lorebook": []any{}, "starred": []any{}, "extensions": []any{},
		"party": map[string]any{"user": map[string]any{"name": "Mira", "character_id": sheet.ID}, "members": []any{}},
	})
	if err != nil {
		t.Fatal(err)
	}
	var in chatExportDocument
	if err := json.Unmarshal(doc, &in); err != nil {
		t.Fatal(err)
	}
	created := ok[chat.Chat](t)(sp.Chat.Create(ctx, chat.CreateInput{Name: "Template"}))
	base := ok[chat.Transcript](t)(sp.Chat.Export(ctx, created.ID, true, nil))
	roster, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := sp.Chat.Delete(ctx, created.ID, created.Revision); err != nil {
		t.Fatal(err)
	}
	for key, value := range in.Settings {
		base.Settings[key] = value
	}
	in.Settings = base.Settings
	roster.User.Name, roster.User.CharacterID = "Mira", sheet.ID
	in.Party = roster
	if doc, err = json.Marshal(in); err != nil {
		t.Fatal(err)
	}
	port := chatExportPort{chat: sp.Chat, party: sp.Party, extensions: sp.Extensions, images: sp.Images, media: sp.Media, providers: sp.Providers}
	id, _, unresolved, err := port.ImportChat(ctx, doc, nil, chatImportWhole)
	if err != nil || len(unresolved) > 0 {
		t.Fatalf("seed chat: %v, %v", err, unresolved)
	}
	f.chat = id
	rows := ok[chat.Transcript](t)(sp.Chat.Export(ctx, id, true, nil)).Rows
	f.row, f.image = rows[1].ID, library.NewID()
	err = sp.Chat.WriteTx(ctx, id, func(tx storage.Tx) error {
		pictures := []images.Image{{ID: f.image, ShortID: "k3f", Tags: []string{"pier"}, Position: 3072, AnchorTurnID: &f.row,
			Status: images.StatusReady, Origin: images.OriginManual, Prompt: "the pier", MIME: "image/png", CreatedAt: 1, UpdatedAt: 1}}
		return sp.Images.ImportTx(ctx, tx, chat.Imported{ChatID: id, Rows: map[string]string{f.row: f.row}}, pictures, pictureFiles(f.image), false)
	})
	if err != nil {
		t.Fatal(err)
	}

	now, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Profile.Patch(ctx, now.Revision, map[string]any{
		"chat.connection_id": conn.ID, "party.user_character_id": sheet.ID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	for key, value := range map[string]string{
		"theme": `"dark"`, "lastPersonaId": `"` + sheet.ID + `"`, "pinnedChatIds": `["` + id + `"]`,
	} {
		raw := json.RawMessage(value)
		if _, err := sp.UIState.Put(ctx, "nuxtui", "ui.prefs", key, uistate.PutRequest{Value: &raw}); err != nil {
			t.Fatal(err)
		}
	}
	layout := json.RawMessage(`{"left":1}`)
	if _, err := sp.UIState.Put(ctx, "nuxtui", "ui.layout", "main", uistate.PutRequest{Value: &layout}); err != nil {
		t.Fatal(err)
	}
	return f
}

func exportParts(t *testing.T, sp *Space, parts ...string) string {
	t.Helper()
	chosen, err := profilefile.ParseParts(parts)
	if err != nil {
		t.Fatal(err)
	}
	f, err := sp.ProfileFile.CreateTemp()
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := sp.ProfileFile.Export(context.Background(), f, chosen, "test"); err != nil {
		t.Fatal(err)
	}
	return f.Name()
}

func importParts(t *testing.T, sp *Space, path string, mode library.Mode, parts ...string) profilefile.ProfileImportResult {
	t.Helper()
	res, err := sp.ProfileFile.Import(context.Background(), path, parts, mode)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Failures) > 0 {
		t.Fatalf("failures: %+v", res.Failures)
	}
	return res
}

func tallyOf(res profilefile.ProfileImportResult, part string) library.Tally {
	for _, p := range res.Parts {
		if p.Part == part {
			return p.Tally
		}
	}
	return library.Tally{}
}

// fileText joins the text of everything in the file, with the archives opened
// only as bytes.
func fileText(t *testing.T, path string) (names []string, text string) {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	var out bytes.Buffer
	for _, file := range zr.File {
		names = append(names, file.Name)
		r, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(&out, r); err != nil {
			t.Fatal(err)
		}
		r.Close()
	}
	return names, out.String()
}

func prefOf(t *testing.T, sp *Space, key string) string {
	t.Helper()
	rows, err := sp.UIState.Preferences(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Key == key {
			return string(row.Value)
		}
	}
	return ""
}

func chatsNamed(t *testing.T, sp *Space, name string) []chat.Chat {
	t.Helper()
	all, err := sp.Chat.List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return slices.DeleteFunc(all, func(c chat.Chat) bool { return c.Name != name })
}

var chatImportWhole = catalog.ChatImport{KeepDates: true, KeepConnections: true}

func pictureFiles(id string) []bundle.File {
	return []bundle.File{{Path: "media/" + id + ".png", Data: png1}}
}

var everyPart = []string{"settings", "connections", "keys", "library", "chats", "pictures"}

func TestProfileFileMovesAWholeProfile(t *testing.T) {
	ctx := context.Background()
	src := newProfileFixture(t)
	path := exportParts(t, src.sp, everyPart...)
	dst, _, _, _ := newInternalSpace(t)
	res := importParts(t, dst, path, library.ModeSkip, everyPart...)
	if len(res.Unresolved) > 0 {
		t.Fatalf("unresolved: %v", res.Unresolved)
	}

	chats := chatsNamed(t, dst, "First night")
	if len(chats) != 1 || chats[0].ID == src.chat {
		t.Fatalf("chats = %+v", chats)
	}
	was, err := src.sp.Chat.Get(ctx, src.chat)
	if err != nil {
		t.Fatal(err)
	}
	if chats[0].CreatedAt != was.CreatedAt {
		t.Errorf("created at %d, want %d", chats[0].CreatedAt, was.CreatedAt)
	}
	doc, err := dst.Chat.Export(ctx, chats[0].ID, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	conns, err := dst.Providers.ListConnections(ctx, "")
	if err != nil || len(conns) != 1 {
		t.Fatalf("connections = %v, %v", conns, err)
	}
	if doc.Settings["connection_id"] != conns[0].ID {
		t.Errorf("chat connection = %v, want %s", doc.Settings["connection_id"], conns[0].ID)
	}
	uid, _ := doc.Settings["universe_id"].(string)
	card, err := dst.Universes.Get(ctx, uid)
	if err != nil || card.DisplayName != "Old harbour" {
		t.Errorf("chat universe = %+v, %v", card.Name, err)
	}
	// Text that happens to hold an id is not a reference.
	if doc.Rows[0].Text != "Hello \""+src.universe+"\"" {
		t.Errorf("text changed: %q", doc.Rows[0].Text)
	}
	roster, err := dst.Party.Get(ctx, chats[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	persona, err := dst.Characters.Get(ctx, roster.User.CharacterID)
	if err != nil || persona.DisplayName != "Mira" {
		t.Errorf("persona = %q, %v", persona.Name, err)
	}
	pictures, err := dst.Media.List(ctx, "character", persona.ID)
	if err != nil || len(pictures) != 1 {
		t.Errorf("gallery = %v, %v", pictures, err)
	}
	img, err := dst.Images.Get(ctx, chats[0].ID, src.image)
	if err != nil {
		t.Fatal(err)
	}
	if img.ShortID != "k3f" || img.AnchorTurnID == nil || *img.AnchorTurnID != doc.Rows[1].ID {
		t.Errorf("picture = %+v", img)
	}
	file, _, err := dst.Images.OpenBytes(ctx, chats[0].ID, src.image)
	if err != nil {
		t.Fatal(err)
	}
	file.Close()

	api, err := dst.Providers.GetAPI(ctx, conns[0].APIID)
	if err != nil || api.SecretName != "secret1" {
		t.Errorf("api secret = %q, %v", api.SecretName, err)
	}
	if value, _, err := dst.Secrets.Decrypt(ctx, "secret1"); err != nil || value != "plaintext" {
		t.Errorf("secret = %q, %v", value, err)
	}
	cfg, err := dst.Profile.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := profileStringValue(cfg.Values, "chat.connection_id"); got != conns[0].ID {
		t.Errorf("profile connection = %q", got)
	}
	if prefOf(t, dst, "theme") != `"dark"` || prefOf(t, dst, "lastPersonaId") != `"`+persona.ID+`"` ||
		prefOf(t, dst, "pinnedChatIds") != `["`+chats[0].ID+`"]` {
		t.Errorf("prefs: %s %s %s", prefOf(t, dst, "theme"), prefOf(t, dst, "lastPersonaId"), prefOf(t, dst, "pinnedChatIds"))
	}
	refs, _ := doc.Settings["lorebook.refs"].([]any)
	if len(refs) != 1 {
		t.Fatalf("lorebook refs = %v", doc.Settings["lorebook.refs"])
	}
	favorites, err := dst.Catalog.Favorites(ctx, "lorebook")
	if err != nil || !favorites[refs[0].(string)] {
		t.Errorf("favorites = %v, %v", favorites, err)
	}

	// The same file again changes nothing but a mark that is gone.
	if err := dst.Catalog.SetFavorite(ctx, "lorebook", refs[0].(string), false); err != nil {
		t.Fatal(err)
	}
	again := importParts(t, dst, path, library.ModeCopy, everyPart...)
	if tally := tallyOf(again, "chats"); tally.Duplicate != 1 || tally.Imported() != 0 {
		t.Errorf("again: %+v", tally)
	}
	if tally := tallyOf(again, "library"); tally.Imported() != 0 {
		t.Errorf("again: %+v", tally)
	}
	if favorites, err = dst.Catalog.Favorites(ctx, "lorebook"); err != nil || !favorites[refs[0].(string)] {
		t.Errorf("favorites again = %v, %v", favorites, err)
	}
	// A backup leaves out what a stop of the server left behind.
	if !strings.HasSuffix(path, ".tmp") {
		t.Errorf("temporary name %s", path)
	}
}

func TestProfileFileLeavesOutWhatWasNotChosen(t *testing.T) {
	ctx := context.Background()
	src := newProfileFixture(t)
	names, text := fileText(t, exportParts(t, src.sp, "settings", "connections", "library", "pictures"))
	if strings.Contains(text, "plaintext") || slices.Contains(names, "keys.json") {
		t.Error("an API key is in a file without them")
	}
	for _, name := range names {
		if strings.HasPrefix(name, "chats/") {
			t.Errorf("chat file %s", name)
		}
	}

	// Settings alone find what they name here by its name, and what is not here
	// keeps its present value. A permission in the file is not taken over.
	have, err := src.sp.Profile.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	allow := map[string]any{"chat": map[string]any{"internet_pictures": "always"}}
	if _, err := src.sp.Profile.Patch(ctx, have.Revision, allow, nil); err != nil {
		t.Fatal(err)
	}
	only := exportParts(t, src.sp, "settings")
	dst, _, _, _ := newInternalSpace(t)
	conn := createConnectionInternal(t, dst, seedProviderAPIInternal(t, dst), "Main model", 4096)
	theirs := json.RawMessage(`"other-persona-id"`)
	if _, err := dst.UIState.Put(ctx, "nuxtui", "ui.prefs", "lastPersonaId", uistate.PutRequest{Value: &theirs}); err != nil {
		t.Fatal(err)
	}
	res := importParts(t, dst, only, library.ModeSkip, "settings")
	cfg, err := dst.Profile.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := config.GetPath(cfg.Values, chat.SettingInternetPictures); got != "ask" {
		t.Errorf("internet pictures = %v", got)
	}
	if got, _ := profileStringValue(cfg.Values, "chat.connection_id"); got != conn.ID {
		t.Errorf("connection = %q, want %q", got, conn.ID)
	}
	if prefOf(t, dst, "lastPersonaId") != string(theirs) || prefOf(t, dst, "theme") != `"dark"` {
		t.Errorf("prefs: %s", prefOf(t, dst, "lastPersonaId"))
	}
	if !slices.ContainsFunc(res.Unresolved, func(s string) bool { return strings.Contains(s, `"Mira"`) }) {
		t.Errorf("unresolved = %v", res.Unresolved)
	}

	// Chats alone, without pictures: the missing card is named.
	bare, _, _, _ := newInternalSpace(t)
	res = importParts(t, bare, exportParts(t, src.sp, "chats"), library.ModeSkip, "chats")
	if !slices.ContainsFunc(res.Unresolved, func(s string) bool { return strings.Contains(s, `universe card "Old harbour"`) }) ||
		!slices.ContainsFunc(res.Unresolved, func(s string) bool { return strings.Contains(s, `connection "Main model"`) }) {
		t.Errorf("unresolved = %v", res.Unresolved)
	}
	chats := chatsNamed(t, bare, "First night")
	if len(chats) != 1 {
		t.Fatalf("chats = %v", chats)
	}
	if _, err := bare.Images.Get(ctx, chats[0].ID, src.image); err == nil {
		t.Error("a picture came without the pictures")
	}
}

func TestProfileFileKeepsSignInsAndForeignKeysOut(t *testing.T) {
	ctx := context.Background()
	src := newProfileFixture(t)
	conn, err := src.sp.Providers.GetConnection(ctx, src.connection)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := src.sp.Secrets.Set(ctx, "chatgpt:one", "refresh-token", ""); err != nil {
		t.Fatal(err)
	}
	signedIn := ok[provider.API](t)(src.sp.Providers.CreateAPI(ctx, provider.APIInput{Name: "Signed in", Protocol: "chatgpt",
		BaseURL: "", EndpointMode: "api", AuthMode: "bearer", SecretName: "chatgpt:one", MaxConcurrency: 1}))
	createConnectionInternal(t, src.sp, signedIn.ID, "Signed in", 8192)
	if _, err := src.sp.Secrets.Set(ctx, "unused", "unused-value", ""); err != nil {
		t.Fatal(err)
	}
	path := exportParts(t, src.sp, "connections", "keys")
	if _, text := fileText(t, path); strings.Contains(text, "refresh-token") || strings.Contains(text, "unused-value") || !strings.Contains(text, "plaintext") {
		t.Errorf("keys in the file: %s", text)
	}

	// Skip keeps another key of that name and does not hand it to the address
	// in the file.
	dst, _, _, _ := newInternalSpace(t)
	if _, err := dst.Secrets.Set(ctx, "secret1", "mine", ""); err != nil {
		t.Fatal(err)
	}
	importParts(t, dst, path, library.ModeSkip, "connections", "keys")
	if value, _, _ := dst.Secrets.Decrypt(ctx, "secret1"); value != "mine" {
		t.Errorf("key = %q", value)
	}
	conns, _ := dst.Providers.ListConnections(ctx, "")
	for _, c := range conns {
		if api, _ := dst.Providers.GetAPI(ctx, c.APIID); api.SecretName != "" {
			t.Errorf("%s uses key %q", c.Name, api.SecretName)
		}
	}
	// Copy stores the key of the file beside it.
	other, _, _, _ := newInternalSpace(t)
	if _, err := other.Secrets.Set(ctx, "secret1", "mine", ""); err != nil {
		t.Fatal(err)
	}
	importParts(t, other, path, library.ModeCopy, "connections", "keys")
	conns, _ = other.Providers.ListConnections(ctx, "")
	at := slices.IndexFunc(conns, func(c provider.Connection) bool { return c.Name == conn.Name })
	api, err := other.Providers.GetAPI(ctx, conns[at].APIID)
	if err != nil {
		t.Fatal(err)
	}
	if value, _, _ := other.Secrets.Decrypt(ctx, api.SecretName); api.SecretName == "secret1" || value != "plaintext" {
		t.Errorf("copied key %q = %q", api.SecretName, value)
	}
}

func TestProfileFileChatsThatAreHere(t *testing.T) {
	ctx := context.Background()
	src := newProfileFixture(t)
	path := exportParts(t, src.sp, "chats", "pictures")
	if tally := tallyOf(importParts(t, src.sp, path, library.ModeSkip, "chats"), "chats"); tally.Skipped != 1 {
		t.Errorf("skip: %+v", tally)
	}
	c, err := src.sp.Chat.Get(ctx, src.chat)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := src.sp.Chat.Export(ctx, src.chat, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := src.sp.Chat.DeleteRow(ctx, src.chat, rows.Rows[1].ID, rows.Rows[1].Revision); err != nil {
		t.Fatal(err)
	}
	if tally := tallyOf(importParts(t, src.sp, path, library.ModeCopy, "chats", "pictures"), "chats"); tally.Renamed != 1 {
		t.Errorf("copy: %+v", tally)
	}
	if got := chatsNamed(t, src.sp, "First night (2)"); len(got) != 1 {
		t.Errorf("copy = %+v", got)
	}
	if tally := tallyOf(importParts(t, src.sp, path, library.ModeOverwrite, "chats", "pictures"), "chats"); tally.Overwritten != 1 {
		t.Errorf("overwrite: %+v", tally)
	}
	got := chatsNamed(t, src.sp, "First night")
	if len(got) != 1 || got[0].ID == src.chat || got[0].CreatedAt != c.CreatedAt {
		t.Fatalf("overwritten = %+v", got)
	}
	if _, err := src.sp.Images.Get(ctx, got[0].ID, src.image); err != nil {
		t.Errorf("picture: %v", err)
	}
}

// A chat that is overwritten from a file without its pictures and music keeps
// its own. A picture whose message the file lacks goes to the gallery.
func TestOverwrittenChatKeepsWhatTheFileLeavesOut(t *testing.T) {
	ctx := context.Background()
	f := newProfileFixture(t)
	path := exportParts(t, f.sp, "chats")
	if _, err := f.sp.Chat.AppendRow(ctx, f.chat, chat.RowInput{Role: "user", Text: "Later."}); err != nil {
		t.Fatal(err)
	}
	rows := ok[chat.Transcript](t)(f.sp.Chat.Export(ctx, f.chat, true, nil)).Rows
	later, extra := rows[len(rows)-1].ID, library.NewID()
	if err := f.sp.Chat.WriteTx(ctx, f.chat, func(tx storage.Tx) error {
		return f.sp.Images.ImportTx(ctx, tx, chat.Imported{ChatID: f.chat, Rows: map[string]string{later: later}}, []images.Image{{
			ID: extra, ShortID: "later", Position: 9000, AnchorTurnID: &later, Status: images.StatusReady, Origin: images.OriginManual, MIME: "image/png",
		}}, pictureFiles(extra), false)
	}); err != nil {
		t.Fatal(err)
	}
	made := ok[media.Asset](t)(f.sp.Media.AddMadeTrack(ctx, media.KindChat, f.chat, []byte("ID3aaaa"), "calm", []string{"calm"}, media.Made{ChatID: f.chat, ReplyRowID: f.row}))

	if tally := tallyOf(importParts(t, f.sp, path, library.ModeOverwrite, "chats"), "chats"); tally.Overwritten != 1 {
		t.Fatalf("overwrite: %+v", tally)
	}
	now := chatsNamed(t, f.sp, "First night")[0].ID
	kept := ok[images.Image](t)(f.sp.Images.Get(ctx, now, f.image))
	if kept.Removed || kept.AnchorTurnID == nil {
		t.Errorf("picture of a message that is still there = %+v", kept)
	}
	if gone := ok[images.Image](t)(f.sp.Images.Get(ctx, now, extra)); !gone.Removed || gone.AnchorTurnID != nil {
		t.Errorf("picture of a message that is gone = %+v", gone)
	}
	tracks := ok[[]media.Asset](t)(f.sp.Media.Tracks(ctx, media.KindChat, now))
	if len(tracks) != 1 || tracks[0].ShortID != made.ShortID || tracks[0].Made.ChatID != now || tracks[0].Made.ReplyRowID != *kept.AnchorTurnID {
		t.Errorf("tracks = %+v", tracks)
	}
}

// A chat file holds the pictures and the music unless they are left out.
func TestChatFilePicturesAndMusic(t *testing.T) {
	ctx := context.Background()
	f := newProfileFixture(t)
	if _, err := f.sp.Media.AddMadeTrack(ctx, media.KindChat, f.chat, []byte("ID3aaaa"), "calm", nil, media.Made{ChatID: f.chat}); err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		opts             catalog.ArchiveExport
		pictures, tracks int
	}{
		"everything": {catalog.ArchiveExport{Music: true}, 1, 1},
		"no music":   {catalog.ArchiveExport{}, 1, 0},
		"text only":  {catalog.ArchiveExport{NoPictures: true}, 0, 0},
	} {
		raw, _, err := f.sp.Catalog.ExportArchiveWith(ctx, bundle.KindChat, f.chat, tc.opts)
		if err != nil {
			t.Fatal(err)
		}
		in, err := f.sp.Catalog.ImportArchive(ctx, raw, library.ModeCopy, catalog.Source{})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		id := in.Results[0].ID
		pictures, _, err := f.sp.Images.Export(ctx, id)
		tracks := ok[[]media.Asset](t)(f.sp.Media.Tracks(ctx, media.KindChat, id))
		if err != nil || len(pictures) != tc.pictures || len(tracks) != tc.tracks {
			t.Errorf("%s: %d pictures, %d tracks, %v", name, len(pictures), len(tracks), err)
		}
	}
}

func TestProfileFileRefusesOtherFiles(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	path := t.TempDir() + "/x.zip"
	if err := os.WriteFile(path, []byte("not a zip"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := sp.ProfileFile.Preview(path); err == nil {
		t.Error("read a file that is none")
	}
	if _, err := profilefile.ParseParts([]string{"settings", "keys"}); err == nil {
		t.Error("keys without connections")
	}
}

func TestProfileFileMusic(t *testing.T) {
	ctx := context.Background()
	from, _, _, _ := newInternalSpace(t)
	sound := func(fill byte) []byte {
		return append([]byte("ID3\x04\x00\x00\x00\x00\x00\x00"), bytes.Repeat([]byte{fill}, 64)...)
	}
	added := ok[[]media.Asset](t)(from.Media.AddTracks(ctx, media.KindProfile, media.OwnMusicID,
		[]media.TrackFile{{Name: "Quiet inn.mp3", Data: sound(1)}, {Name: "Storm.mp3", Data: sound(2)}}, []string{"mood:calm", "category:Fantasy"}))
	if err := from.Media.Measured(ctx, added[0].ID, media.Sound{Seconds: 60, Loudness: -20, Ends: 50}); err != nil {
		t.Fatal(err)
	}
	path := exportParts(t, from, "music")

	to, _, _, _ := newInternalSpace(t)
	if got := tallyOf(importParts(t, to, path, library.ModeSkip, "music"), "music"); got.Added != 2 {
		t.Fatalf("first import: %+v", got)
	}
	tracks := ok[[]media.Asset](t)(to.Media.Tracks(ctx, media.KindProfile, media.OwnMusicID))
	if len(tracks) != 2 || tracks[0].Note != "Quiet inn" || !slices.Equal(tracks[0].Tags, []string{"mood:calm", "category:Fantasy"}) ||
		tracks[0].Sound == nil || tracks[0].Sound.Ends != 50 || tracks[1].Sound != nil {
		t.Fatalf("tracks: %+v", tracks)
	}
	// Once more, here and where the tracks have other ids: nothing doubles.
	for _, sp := range []*Space{from, to} {
		if got := tallyOf(importParts(t, sp, path, library.ModeCopy, "music"), "music"); got.Duplicate != 2 || got.Added != 0 {
			t.Fatalf("second import: %+v", got)
		}
	}
}
