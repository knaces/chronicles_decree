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
	if got := list[0].Preview.Turns; got != 1 {
		t.Fatalf("turns = %d, want 1: a reply belongs to the turn of its message", got)
	}
	again, err := env.mgr.List(ctx)
	if err != nil || again[0].previewAt == 0 || again[0].Preview.LastText != "three" {
		t.Fatalf("stored preview = %+v, %v", again[0], err)
	}
}

func TestPreviewTurnsLeaveOutTheOpeningGreeting(t *testing.T) {
	env := newChatEnv(t)
	c := env.createChat(CreateInput{Name: "Harbor"})
	turns := func() int {
		t.Helper()
		list, err := env.mgr.ListPreviews(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		return list[0].Preview.Turns
	}
	for i, step := range []struct {
		row  RowInput
		want int
	}{
		{RowInput{Role: "assistant", Origin: "greeting", Text: "Welcome."}, 0},
		{RowInput{Role: "user", Text: "Hello."}, 1},
		{RowInput{Role: "assistant", Text: "Hi."}, 1},
		{RowInput{Role: "assistant", Origin: "greeting", Text: "A new scene."}, 2},
	} {
		step.row.Position = posPtr(int64(i) * 1000)
		env.appendRow(c.ID, step.row)
		if got := turns(); got != step.want {
			t.Fatalf("turns after row %d = %d, want %d", i, got, step.want)
		}
	}
}
