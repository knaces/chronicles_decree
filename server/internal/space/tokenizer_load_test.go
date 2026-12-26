package space

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/tokenizer"

	"github.com/pkoukk/tiktoken-go"
)

// heldBpeLoader keeps a tokenizer table from arriving until release is closed.
type heldBpeLoader struct{ release chan struct{} }

func (l heldBpeLoader) LoadTiktokenBpe(string) (map[string]int, error) {
	<-l.release
	return nil, errors.New("no table")
}

// A slow tokenizer table may hold up the prompt that needs it, but not the
// queue: the action is accepted and started, and the chat stays readable.
func TestSendIsAcceptedWhileTheTokenizerTableLoads(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	held := heldBpeLoader{release: make(chan struct{})}
	tiktoken.SetBpeLoader(held)
	release := sync.OnceFunc(func() { close(held.release) })
	t.Cleanup(func() {
		release()
		tiktoken.SetBpeLoader(tiktoken.NewDefaultBpeLoader())
	})

	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:        "slow-table",
		Type:        "chat",
		APIID:       seedProviderAPIInternal(t, sp),
		Model:       "some-model",
		Tokenizer:   tokenizer.EncP50k, // no other test loads it
		ContextSize: 8192,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{"chat.connection_id": conn.ID}, nil); err != nil {
		t.Fatalf("Profile.Patch: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Slow Table"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}

	owner := generation.Owner{Kind: generation.OwnerChat, ID: created.ID}
	done := make(chan error, 1)
	go func() {
		res, err := sp.Generation.Submit(ctx, generation.SubmitRequest{
			Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hello"}`), IdempotencyKey: "slow-table-1",
		})
		if err == nil && res.JobID == "" {
			err = errors.New("the action was not started")
		}
		if err == nil {
			_, err = sp.Generation.ListActiveActions(ctx, owner)
		}
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		release()
		<-done
		t.Fatal("the send waited for the tokenizer table")
	}
}
