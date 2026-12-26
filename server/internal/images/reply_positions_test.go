package images

import (
	"context"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/storage"
)

func textsOf(rows []chat.Row) (out []string) {
	for _, r := range rows {
		out = append(out, r.Text)
	}
	return
}

func (e *testEnv) rowTexts(id string) []string {
	st, err := e.chat.State(e.ctx, id, 200)
	if err != nil {
		e.t.Logf("State error: %v", err)
		return nil
	}
	return textsOf(st.Rows)
}

// An image cannot take the place of the reply that is being written.
func TestMoveDuringReplyKeepsReply(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("c1")
	env.appendRow(ch.ID, "user", "u0", posPtr(0))
	img := env.seedImage(ch.ID, Image{ID: "img1", Position: 1000}, testPNG)
	start, err := env.chat.BeginSend(env.ctx, ch.ID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	moved, merr := env.mgr.Move(env.ctx, ch.ID, img.ID, img.Revision, &Neighbor{Kind: "row", ID: start.Boundary.ID}, nil)
	t.Logf("move during stream: pos=%d err=%v reserved=%d", moved.Position, merr, start.Request.PrimaryPosition)
	_, ok, serr := env.chat.SettleStage(env.ctx, ch.ID, "main", chat.StageCommitInput{Text: "generated reply", Meta: chat.RowMeta{Phase: "reply"}})
	t.Logf("settle ok=%v err=%v rows=%v", ok, serr, env.rowTexts(ch.ID))
	if merr == nil && serr != nil {
		t.Fatal("reply lost because the move took its reserved slot")
	}
}

// An image cannot take the place of rows a regenerate may bring back.
func TestMoveDuringRegenerateKeepsRows(t *testing.T) {
	for _, restart := range []bool{true, false} {
		env := newTestEnv(t)
		ch := env.createChat("c2")
		u := env.appendRow(ch.ID, "user", "u1", posPtr(0))
		env.chat.ReserveStage(env.ctx, ch.ID, "main", 1000)
		if _, _, err := env.chat.SettleStage(env.ctx, ch.ID, "main", chat.StageCommitInput{Text: "old reply", Meta: chat.RowMeta{Phase: "reply"}}); err != nil {
			t.Fatal(err)
		}
		env.appendRow(ch.ID, "user", "u2", posPtr(2000))
		img := env.seedImage(ch.ID, Image{ID: "img1", Position: 3000}, testPNG)
		env.appendRow(ch.ID, "user", "u3", posPtr(4000))
		before := env.rowTexts(ch.ID)
		env.chat.SetStageRunner(chat.StageRunnerFunc(func(ctx context.Context, req chat.StageRunRequest) error {
			// image after u1 is the reserved main; drag it before itself: use the image move API
			m, err := env.mgr.Move(env.ctx, ch.ID, img.ID, img.Revision, nil, &Neighbor{Kind: "image", ID: "img2"})
			t.Logf("move: pos=%d err=%v", m.Position, err)
			return errors.New("provider failed")
		}))
		env.seedImage(ch.ID, Image{ID: "img2", Position: 5000}, testPNG)
		rerr := env.chat.RegenerateTurn(env.ctx, ch.ID, u.ID, nil)
		t.Logf("regenerate err: %v; rows before=%v now=%v", rerr, before, env.rowTexts(ch.ID))
		if restart {
			_ = env.store.Close()
			store := chat.NewStore(env.dir+"/chats", chat.StoreOptions{IdleTTL: time.Hour, Clock: env.clock.Now})
			mgr := chat.NewManager(env.profileDB, store, notify.New(), env.clock.Now, chat.Options{})
			mgr.RegisterPositionSource(PositionSource{})
			_, err := mgr.State(env.ctx, ch.ID, 50)
			t.Logf("after restart State err=%v", err)
			env.mgr.deps.Chat = mgr
			t.Logf("images.Recover err=%v", env.mgr.Recover(env.ctx))
			_ = store.Close()
			if err != nil {
				t.Error("chat cannot be opened after restart")
			}
		} else {
			_, err := env.chat.BeginSend(env.ctx, ch.ID, "next")
			t.Logf("BeginSend err=%v", err)
			env.chat.DropStage(env.ctx, ch.ID, "main")
			_ = env.store.Close()
			store := chat.NewStore(env.dir+"/chats", chat.StoreOptions{IdleTTL: time.Hour, Clock: env.clock.Now})
			mgr := chat.NewManager(env.profileDB, store, notify.New(), env.clock.Now, chat.Options{})
			st, err := mgr.State(env.ctx, ch.ID, 50)
			t.Logf("after send+restart rows=%v err=%v", textsOf(st.Rows), err)
			_ = store.Close()
			if len(st.Rows) < 3 {
				t.Error("replaced rows permanently discarded")
			}
		}
	}
}

// A turn with an image after its message can still be answered.
func TestImageAfterUnansweredMessageAllowsRetry(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("d")
	start, err := env.chat.BeginSend(env.ctx, ch.ID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	env.chat.DropStage(env.ctx, ch.ID, "main") // reply failed
	var pos int64
	act := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "x"}, "d-1")
	env.releaseProvider()
	env.waitActionTerminal(chatOwner(ch.ID), act.Action.ID)
	for _, i := range env.rawImages(ch.ID) {
		pos = i.Position
	}
	env.chat.SetStageRunner(chat.StageRunnerFunc(func(ctx context.Context, req chat.StageRunRequest) error { return nil }))
	e1 := env.chat.RegenerateTurn(env.ctx, ch.ID, start.Boundary.ID, nil)
	e2 := env.chat.GenerateResponses(env.ctx, ch.ID, nil)
	t.Logf("boundary=%d image=%d regenerate=%v generate=%v", start.Boundary.Position, pos, e1, e2)
	if e1 != nil {
		t.Fatal("turn can never be regenerated")
	}
}

// A chat with a missing image file can be branched.
func TestBranchWithMissingImageFile(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("e")
	env.appendRow(ch.ID, "user", "u1", posPtr(0))
	img := env.seedImage(ch.ID, Image{ID: "img1", Position: 1000}, testPNG)
	r := env.appendRow(ch.ID, "user", "u2", posPtr(2000))
	_ = env.mediaStore.Delete(env.ctx, img.StoragePath)
	src, _ := env.store.Acquire(env.ctx, ch.ID)
	dst := env.createChat("e2")
	d, _ := env.store.Acquire(env.ctx, dst.ID)
	berr := src.DB.Read(env.ctx, func(stx storage.Tx) error {
		return d.DB.Write(env.ctx, func(dtx storage.Tx) error {
			return env.mgr.BranchHookTx(env.ctx, chat.BranchHookTx{SourceTx: stx, DestTx: dtx, DestChatID: dst.ID, SourceChatID: ch.ID, CopiedRowIDs: []string{r.ID}, ThroughPosition: 2000, ThroughRowID: r.ID})
		})
	})
	src.Release()
	d.Release()
	t.Logf("branch hook err=%v", berr)
	if berr != nil {
		t.Fatal("missing file blocks branching")
	}
}
