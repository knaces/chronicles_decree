package images

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/generation"
)

// A request is found while it waits, when it runs without a row yet, and when it
// gets its row between the two looks; a finished or failed one is not.
func TestSceneInTheMakingFindsOneThatStartsMeanwhile(t *testing.T) {
	env := newTestEnv(t)
	c := env.createChat("inn")
	var queue []generation.ImagePayload
	starts := func() {}
	env.mgr.deps.PendingImages = func(context.Context, string) ([]generation.ImagePayload, error) {
		starts()
		return queue, nil
	}
	find := func(place, want string) {
		t.Helper()
		if got, err := env.mgr.SceneInTheMaking(env.ctx, c.ID, place); err != nil || got != want {
			t.Fatalf("in the making for %q = %q, %v; want %q", place, got, err, want)
		}
	}
	find("the inn", "")
	queue = []generation.ImagePayload{{ID: "waiting", Background: true, Tags: []string{"The Old Inn"}}}
	find("the inn", "waiting")
	find("the harbor", "")
	starts = func() {
		starts = func() {}
		env.seedImage(c.ID, Image{ID: "waiting", Status: StatusGenerating, Background: true, Tags: []string{"The Old Inn"}}, nil)
	}
	find("the inn", "waiting")
	// The request ends a moment after its row.
	env.rawUpdateStatus(c.ID, "waiting", StatusReady)
	find("the inn", "")
	env.rawUpdateStatus(c.ID, "waiting", StatusError)
	find("the inn", "")
}
