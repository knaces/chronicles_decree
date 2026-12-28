package images

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

func (e *testEnv) bytesOf(chatID, imageID string) []byte {
	e.t.Helper()
	row, err := e.mgr.Get(e.ctx, chatID, imageID)
	if err != nil {
		e.t.Fatal(err)
	}
	data, err := e.mediaStore.Read(e.ctx, row.StoragePath)
	if err != nil {
		e.t.Fatal(err)
	}
	return data
}

func TestRegenerateInPlace(t *testing.T) {
	env := newTestEnv(t)
	env.releaseProvider()
	ch := env.createChat("in-place")
	owner := chatOwner(ch.ID)
	run := func(typ string, payload map[string]any, key, state string) string {
		t.Helper()
		act := env.waitActionTerminal(owner, env.mustSubmit(owner, typ, payload, key).Action.ID)
		if act.State != state {
			t.Fatalf("%s action = %+v, want %s", key, act, state)
		}
		id, _ := act.Outcome["image_id"].(string)
		return id
	}
	root := run("image", map[string]any{"mode": "raw", "prompt": "first"}, "ip-1", "done")
	variant := run("image.regenerate", map[string]any{"image_id": root}, "ip-2", "done")
	before, _ := env.mgr.Get(env.ctx, ch.ID, variant)
	oldBytes := env.bytesOf(ch.ID, variant)

	var made bytes.Buffer
	if err := png.Encode(&made, image.NewGray(image.Rect(0, 0, 30, 20))); err != nil {
		t.Fatal(err)
	}
	newBytes := made.Bytes()
	setResult := func(data []byte, err error) {
		env.mu.Lock()
		defer env.mu.Unlock()
		env.generateImageFn = func(context.Context, provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
			if err != nil {
				return provider.GenerateImageResult{}, err
			}
			return provider.GenerateImageResult{Images: []provider.GeneratedImage{{Data: data}}}, nil
		}
	}

	// A failed run leaves the row and its picture alone.
	setResult(nil, apperr.New(apperr.CodeUpstream, "boom", nil))
	payload := map[string]any{"image_id": variant, "in_place": true, "overrides": map[string]any{"prompt": "second"}}
	run("image.regenerate", payload, "ip-3", "error")
	if row, _ := env.mgr.Get(env.ctx, ch.ID, variant); row.Revision != before.Revision || row.Status != StatusReady || row.Prompt != before.Prompt {
		t.Fatalf("failed in-place run changed the row: %+v", row)
	}
	if !bytes.Equal(env.bytesOf(ch.ID, variant), oldBytes) {
		t.Fatal("failed in-place run changed the picture")
	}

	setResult(newBytes, nil)
	if id := run("image.regenerate", payload, "ip-4", "done"); id != variant {
		t.Fatalf("in-place result id = %q, want %q", id, variant)
	}
	after, _ := env.mgr.Get(env.ctx, ch.ID, variant)
	if after.Position != before.Position || after.VariantOf != root || after.CreatedAt != before.CreatedAt ||
		after.Prompt != "second" || after.Status != StatusReady || after.Revision <= before.Revision {
		t.Fatalf("in-place row = %+v, before %+v", after, before)
	}
	if !bytes.Equal(env.bytesOf(ch.ID, variant), newBytes) {
		t.Fatal("picture was not replaced")
	}
	// The file's own size is kept beside the size asked for, which the next
	// version asks for again.
	if after.FileWidth != 30 || after.FileHeight != 20 || after.Width != before.Width || after.Height != before.Height {
		t.Fatalf("sizes = %d x %d, asked %d x %d", after.FileWidth, after.FileHeight, after.Width, after.Height)
	}
	if _, err := env.mediaStore.Read(env.ctx, before.StoragePath); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("old picture still stored: %v", err)
	}
	if rows := env.rawImages(ch.ID); len(rows) != 2 {
		t.Fatalf("rows = %d, want 2", len(rows))
	}

	_, err := env.submit(owner, "image.regenerate", map[string]any{
		"image_id": variant, "in_place": true, "overrides": map[string]any{"anchor_turn_id": "x"},
	}, "ip-5")
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "invalid action payload") {
		t.Fatalf("anchor override = %v, want validation", err)
	}
	next, _ := env.mgr.Get(env.ctx, ch.ID, run("image.regenerate", map[string]any{"image_id": variant}, "ip-5", "done"))
	if next.FileWidth != 30 || next.FileHeight != 20 || next.Width != before.Width || next.Height != before.Height {
		t.Fatalf("next version = %+v", next)
	}
}

func TestRegenerateInPlaceOfRowDeletedMeanwhile(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("in-place-deleted")
	owner := chatOwner(ch.ID)
	src := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "first"}, "ipd-1")
	id, _ := env.waitActionTerminal(owner, src.Action.ID).Outcome["image_id"].(string)

	started, release := make(chan struct{}), make(chan struct{})
	data := env.bytesOf(ch.ID, id)
	env.mu.Lock()
	env.generateImageFn = func(context.Context, provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
		close(started)
		<-release
		return provider.GenerateImageResult{Images: []provider.GeneratedImage{{Data: data}}}, nil
	}
	env.mu.Unlock()
	res := env.mustSubmit(owner, "image.regenerate", map[string]any{"image_id": id, "in_place": true}, "ipd-2")
	waitSignal(t, started, "provider start")
	row, _ := env.mgr.Get(env.ctx, ch.ID, id)
	if err := env.mgr.Delete(env.ctx, ch.ID, id, row.Revision); err != nil {
		t.Fatal(err)
	}
	close(release)
	if act := env.waitActionTerminal(owner, res.Action.ID); act.State != "error" || act.Outcome["code"] != string(apperr.CodeNotFound) {
		t.Fatalf("action = %+v, want not_found", act)
	}
	if rows := env.rawImages(ch.ID); len(rows) != 0 {
		t.Fatalf("deleted row came back: %+v", rows)
	}
}
