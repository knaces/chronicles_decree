package expression

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/storage"
)

// The picture of a place finishes while /scene looks for one, at each step in
// turn. No order may end in a second picture.
func TestSceneIsNotMadeTwiceWhenItFinishesMeanwhile(t *testing.T) {
	for _, finishes := range []string{"before the first look", "between the looks", "after both"} {
		t.Run(finishes, func(t *testing.T) {
			ctx := context.Background()
			dir := t.TempDir()
			db, err := storage.Open(ctx, filepath.Join(dir, "profile.db"), storage.Profile)
			if err != nil {
				t.Fatal(err)
			}
			store := chat.NewStore(filepath.Join(dir, "chats"), chat.StoreOptions{IdleTTL: time.Hour, Clock: time.Now})
			bus := notify.New()
			chats := chat.NewManager(db, store, bus, time.Now, chat.Options{})
			t.Cleanup(func() { _ = chats.Close(); _ = store.Close(); _ = db.Close(); bus.Close() })
			c, err := chats.Create(ctx, chat.CreateInput{Name: "inn"})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := chats.AppendRow(ctx, c.ID, chat.RowInput{Role: "assistant", Text: "At the inn."}); err != nil {
				t.Fatal(err)
			}

			// The looks happen one after the other; the picture is done from the
			// given one on.
			looks, done := 0, map[string]int{"before the first look": 0, "between the looks": 1, "after both": 2}[finishes]
			ready := func() bool { looks++; return looks > done }
			m := NewManager(Deps{
				Chat: chats,
				SceneInTheMaking: func(context.Context, string, string) (string, error) {
					if ready() {
						return "", nil
					}
					return "inn-picture", nil
				},
				Galleries: func(context.Context, string) ([]pictures.Gallery, error) {
					if !ready() {
						return nil, nil
					}
					return []pictures.Gallery{{Kind: pictures.KindChat, ID: c.ID, Assets: []media.Asset{{ID: "inn-picture", Tags: []string{"The Old Inn"}}}}}, nil
				},
				ViewsPerPlace: func(context.Context, string) (int, error) { return 1, nil },
				MakeScene: func(_ context.Context, req images.SceneRequest) (commands.Result, error) {
					if req.Making != "inn-picture" {
						t.Errorf("a second picture was asked for: %+v", req)
					}
					return commands.Result{}, nil
				},
			})
			if _, err := m.ExecuteScene(ctx, commands.SceneCommand{Tags: []string{"the inn"}}, commands.Invocation{Meta: commands.RequestMeta{ChatID: c.ID, Context: commands.ContextGenerated}}); err != nil {
				t.Fatal(err)
			}
			if looks != 2 {
				t.Fatalf("%d looks, want 2", looks)
			}
		})
	}
}
