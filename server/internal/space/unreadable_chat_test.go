package space

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/profilefile"
	"chronicles-decree/server/internal/storage"
)

// One chat that cannot be read never stops the profile, its settings, the other
// chats or a delete. testdata/chat_v21.sqlite is a chat an old build wrote; it
// stays older than whatever is the oldest readable version.
func TestOneUnreadableChatStopsNothingElse(t *testing.T) {
	old, err := os.ReadFile(filepath.Join("testdata", "chat_v21.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	spoil := map[string]func(t *testing.T, path string){
		chat.UnreadableOlder: func(t *testing.T, path string) {
			if err := os.WriteFile(path, old, 0o600); err != nil {
				t.Fatal(err)
			}
		},
		chat.UnreadableNewer: func(t *testing.T, path string) {
			ctx := context.Background()
			db, err := storage.Open(ctx, path, storage.Chat)
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Write(ctx, func(tx storage.Tx) error {
				_, err := tx.Exec(ctx, `INSERT INTO schema_migration (version, applied_at) VALUES (9999, 1)`)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
		},
		chat.UnreadableDamaged: func(t *testing.T, path string) {
			if err := os.WriteFile(path, bytes.Repeat([]byte("not a database. "), 512), 0o600); err != nil {
				t.Fatal(err)
			}
		},
	}
	for reason, spoilFile := range spoil {
		t.Run(reason, func(t *testing.T) {
			ctx := context.Background()
			dataDir := t.TempDir()
			sp, _, stop := openInternalSpace(t, dataDir)
			apiID := seedProviderAPIInternal(t, sp)
			used := createConnectionInternal(t, sp, apiID, "used", 4096)
			next := createConnectionInternal(t, sp, apiID, "next", 4096)
			good, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Good", ConnectionID: next.ID})
			if err != nil {
				t.Fatal(err)
			}
			bad, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Bad", ConnectionID: used.ID})
			if err != nil {
				t.Fatal(err)
			}
			path, err := sp.Chats.Path(bad.ID)
			if err != nil {
				t.Fatal(err)
			}
			stop()
			spoilFile(t, path)
			sp, _, _ = openInternalSpace(t, dataDir)
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}

			list, err := sp.Chat.ListPreviews(ctx)
			if err != nil || len(list) != 2 {
				t.Fatalf("ListPreviews = %+v, %v", list, err)
			}
			for _, c := range list {
				want := ""
				if c.ID == bad.ID {
					want = reason
				}
				if c.Unreadable != want {
					t.Fatalf("%s: unreadable = %q, want %q", c.Name, c.Unreadable, want)
				}
			}
			if _, err := sp.Chat.GetSettings(ctx, good.ID); err != nil {
				t.Fatalf("the other chat: %v", err)
			}
			if _, err := sp.Chat.GetSettings(ctx, bad.ID); !chat.Skip(bad.ID, err) || apperr.Is(err, apperr.CodeNotFound) {
				t.Fatalf("the unreadable chat = %v", err)
			}
			if _, err := sp.Profile.Get(ctx); err != nil {
				t.Fatalf("profile: %v", err)
			}
			sp.expireDetails(ctx)
			if _, err := sp.ReplaceConnection(ctx, used.ID, next.ID); err != nil {
				t.Fatalf("ReplaceConnection: %v", err)
			}
			if err := sp.Providers.DeleteConnectionWithRevision(ctx, used.ID, used.Revision); err != nil {
				t.Fatalf("delete a connection: %v", err)
			}
			if err := sp.Providers.DeleteConnectionWithRevision(ctx, next.ID, next.Revision); !apperr.Is(err, apperr.CodeConflict) {
				t.Fatalf("the connection of the readable chat = %v, want conflict", err)
			}
			for _, kind := range []string{refKindUniverse, refKindCharacter, refKindLorebook, refKindPromptbook} {
				check, release, err := newEntityReferenceScanner(sp.Chat, sp.Party, sp.Profile).prepare(ctx, kind, "some-id")
				if err != nil {
					t.Fatalf("delete a %s: %v", kind, err)
				}
				err = sp.DB.Read(ctx, func(tx storage.Tx) error { return check(ctx, tx) })
				release()
				if err != nil {
					t.Fatalf("delete a %s: %v", kind, err)
				}
			}
			left, err := sp.ProfileFile.Export(ctx, io.Discard, profilefile.Parts{profilefile.PartLibrary, profilefile.PartChats}, "test")
			if err != nil || !slices.Equal(left, []profilefile.LeftOut{{Name: "Bad", Reason: reason}}) {
				t.Fatalf("export left out %+v, %v", left, err)
			}

			if after, err := os.ReadFile(path); err != nil || !bytes.Equal(before, after) {
				t.Fatalf("the unreadable chat changed (%v)", err)
			}
			if err := sp.Chat.Delete(ctx, bad.ID, bad.Revision); err != nil {
				t.Fatalf("delete it: %v", err)
			}
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatalf("its file is still there (%v)", err)
			}
			list, err = sp.Chat.List(ctx)
			if err != nil || slices.ContainsFunc(list, func(c chat.Chat) bool { return c.ID != good.ID }) {
				t.Fatalf("after the delete: %+v, %v", list, err)
			}
		})
	}
}
