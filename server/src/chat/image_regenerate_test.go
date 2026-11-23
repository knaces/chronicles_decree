package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
)

// TestImageRegenerateVariant pins the per-image regenerate path: a new row
// joins the source's variant group and carries its own generator overrides.
func TestImageRegenerateVariant(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, provider := newImageStack(t)
	ctx := context.Background()

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "a quiet harbor",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("source job = %+v", view)
	}

	seed := int64(99)
	variant, vjob, err := m.RegenerateImage(ctx, chatID, img.ID, chat.ImageRegenerateRequest{
		Prompt: "a loud harbor", Width: 768, Height: 512, Steps: 12, CFG: 4.5, Seed: &seed,
	})
	if err != nil {
		t.Fatalf("RegenerateImage: %v", err)
	}
	if variant.VariantOf != img.ID {
		t.Fatalf("variant_of = %d, want %d", variant.VariantOf, img.ID)
	}
	if view := waitJob(t, m, chatID, vjob.ID); view.State != chat.JobDone {
		t.Fatalf("variant job = %+v", view)
	}

	req := provider.lastRequest()
	if req["prompt"] != "a loud harbor" || req["size"] != "768x512" ||
		req["steps"] != float64(12) || req["cfg_scale"] != float64(4.5) || req["seed"] != float64(99) {
		t.Fatalf("variant request = %+v", req)
	}

	got, err := m.GetImageView(ctx, chatID, variant.ID)
	if err != nil {
		t.Fatalf("GetImageView: %v", err)
	}
	if got.Prompt != "a loud harbor" || got.VariantOf != img.ID || got.Steps != 12 {
		t.Fatalf("variant row = %+v", got)
	}

	// A variant of a variant joins the same group and inherits its prompt.
	next, _, err := m.RegenerateImage(ctx, chatID, variant.ID, chat.ImageRegenerateRequest{Negative: "blurry"})
	if err != nil {
		t.Fatalf("RegenerateImage(variant): %v", err)
	}
	if next.VariantOf != img.ID {
		t.Fatalf("nested variant_of = %d, want root %d", next.VariantOf, img.ID)
	}
	if next.Prompt != "a loud harbor" || next.Negative != "blurry" {
		t.Fatalf("nested variant = %+v", next)
	}
}

// TestImageRegenerateMissingSource rejects unknown image ids.
func TestImageRegenerateMissingSource(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, _ := newImageStack(t)
	_, _, err := m.RegenerateImage(context.Background(), chatID, 999, chat.ImageRegenerateRequest{})
	if err == nil {
		t.Fatal("expected an error for a missing image")
	}
}

// TestImageRegenerateHonorsScenePromptOverride pins C-02: an inspector prompt
// on a scene image skips textgen and is not overwritten by the runner.
func TestImageRegenerateHonorsScenePromptOverride(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, provider := newImageStack(t)
	ctx := context.Background()
	tr := &lockedTransport{reply: "a misty gate"}
	m.SetReplyDeps(tr, fakeSecrets{})

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Focus: "freefocus", FocusText: "the gate",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("source job = %+v", view)
	}
	calls := tr.callCount()
	if calls != 1 {
		t.Fatalf("textgen calls = %d, want 1", calls)
	}

	variant, vjob, err := m.RegenerateImage(ctx, chatID, img.ID, chat.ImageRegenerateRequest{
		Prompt: "a custom gate at dawn",
	})
	if err != nil {
		t.Fatalf("RegenerateImage: %v", err)
	}
	if view := waitJob(t, m, chatID, vjob.ID); view.State != chat.JobDone {
		t.Fatalf("variant job = %+v", view)
	}
	if got := tr.callCount(); got != calls {
		t.Fatalf("textgen reran for an explicit override: %d -> %d", calls, got)
	}
	req := provider.lastRequest()
	if prompt, _ := req["prompt"].(string); !strings.Contains(prompt, "a custom gate at dawn") {
		t.Fatalf("provider prompt = %q", req["prompt"])
	}
	row, err := store.GetImage(ctx, chatID, variant.ID)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if !row.PromptOverride {
		t.Fatal("prompt override flag not stored")
	}
	if !strings.Contains(row.Prompt, "a custom gate at dawn") {
		t.Fatalf("stored prompt = %q", row.Prompt)
	}
}
