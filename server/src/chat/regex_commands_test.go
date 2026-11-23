package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestRegexImageCommandOutbound pins the default-trigger behavior: the rule
// strips the <image> block from the visible reply and runs its command once
// per match, producing a raw image from the capture group.
func TestRegexImageCommandOutbound(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID, _ := newImageStack(t)
	ctx := context.Background()

	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	_, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"regex": map[string]any{"from_provider": []any{map[string]any{
				"name": "image_tag", "find": `<image>(.*?)</image>`, "replace": "",
				"flags": "s", "targets": []string{"to_user_response"},
				"command": "/image raw $1", "enabled": true,
			}}},
		},
	})
	if err != nil {
		t.Fatalf("profile: %v", err)
	}

	m.SetReplyDeps(&lockedTransport{reply: "A fox appears. <image>a red fox in snow</image>"}, fakeSecrets{})
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
	}}
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	draft := draftBySlot(t, m, chatID, "main")
	if got := strings.TrimSpace(draft.Variants[draft.Index]); got != "A fox appears." {
		t.Fatalf("visible reply = %q, want the tag stripped", got)
	}

	waitForImageCount(t, store, chatID, 1)
	imgs, err := store.ListImages(ctx, chatID, nil)
	if err != nil || len(imgs) != 1 {
		t.Fatalf("images = %+v, err=%v", imgs, err)
	}
	if imgs[0].Prompt != "a red fox in snow" || imgs[0].AnchorTurnID == nil {
		t.Fatalf("image row = %+v", imgs[0])
	}
}

// TestRegexImageCommandInbound pins the once-at-send rule: a user prompt can
// carry the same tag without the command re-running on later prompt pulls.
func TestRegexImageCommandInbound(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID, _ := newImageStack(t)
	ctx := context.Background()

	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"regex": map[string]any{"to_provider": []any{map[string]any{
				"name": "user_image", "find": `<image>(.*?)</image>`, "replace": "",
				"flags": "s", "targets": []string{"user_message"}, "history": true,
				"command": "image raw $1", "enabled": true,
			}}},
		},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}

	m.SetReplyDeps(&lockedTransport{reply: "The picture resolves."}, fakeSecrets{})
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
	}}
	prompt := `<image>a lantern in fog</image> describe this`
	if err := m.Reply(ctx, chatID, prompt, func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	waitForImageCount(t, store, chatID, 1)
	imgs, err := store.ListImages(ctx, chatID, nil)
	if err != nil || len(imgs) != 1 {
		t.Fatalf("images = %+v, err=%v", imgs, err)
	}
	if imgs[0].Prompt != "a lantern in fog" {
		t.Fatalf("image prompt = %q", imgs[0].Prompt)
	}
}
