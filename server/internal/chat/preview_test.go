package chat

import (
	"context"
	"testing"
	"time"
)

func TestListPreviewsFollowTheChat(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	quiet := env.createChat(CreateInput{Name: "Quiet"})
	env.clock.Advance(time.Minute)
	busy := env.createChat(CreateInput{Name: "Busy"})
	env.clock.Advance(time.Minute)
	env.appendRow(quiet.ID, RowInput{Role: "user", Text: "one\n\n two", Author: "Mira", Position: posPtr(0)})

	list, err := env.mgr.ListPreviews(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != quiet.ID || list[1].ID != busy.ID {
		t.Fatalf("order = %+v, want the chat with the newest message first", list)
	}
	if got := list[0].Preview; got.LastText != "one two" || got.LastAuthor != "Mira" {
		t.Fatalf("preview = %+v", got)
	}
	if list[0].Revision != quiet.Revision || list[0].UpdatedAt != quiet.UpdatedAt {
		t.Fatal("activity must not change the revision a rename checks")
	}

	env.clock.Advance(time.Minute)
	env.appendRow(quiet.ID, RowInput{Role: "assistant", Text: "three", Position: posPtr(1000)})
	list, err = env.mgr.ListPreviews(ctx)
	if err != nil || list[0].Preview.LastText != "three" {
		t.Fatalf("preview after a reply = %+v, %v", list[0].Preview, err)
	}
	again, err := env.mgr.List(ctx)
	if err != nil || again[0].previewAt == 0 || again[0].Preview.LastText != "three" {
		t.Fatalf("stored preview = %+v, %v", again[0], err)
	}
}
