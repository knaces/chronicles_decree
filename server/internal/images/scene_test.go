package images

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/generation"
)

// A picture that leaves the queue between the two looks is found as a row.
func TestSceneInTheMakingFindsOneThatStartsMeanwhile(t *testing.T) {
	env := newTestEnv(t)
	c := env.createChat("inn")
	var queue []generation.ImagePayload
	starts := func() {}
	env.mgr.deps.QueuedImages = func(context.Context, string) ([]generation.ImagePayload, error) {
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
	queue = nil
	starts = func() {
		starts = func() {}
		env.seedImage(c.ID, Image{ID: "started", Status: StatusGenerating, Background: true, Tags: []string{"The Old Inn"}}, nil)
	}
	find("the inn", "started")
}
