package chat

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// A stop that lands while the replaced rows are deleted still brings them back.
func TestRegenerateStoppedAtDeleteKeepsRows(t *testing.T) {
	env := newChatEnv(t)
	bg := context.Background()
	env.mgr.SetStageRunner(StageRunnerFunc(func(ctx context.Context, req StageRunRequest) error { return ctx.Err() }))
	lost, broken := 0, 0
	const trials = 80
	for i := 0; i < trials; i++ {
		c := env.createChat(CreateInput{Name: fmt.Sprint("c", i)})
		u := env.appendRow(c.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
		env.commitVariants(c.ID, 1000, strings.Repeat("old reply ", 200))
		env.appendRow(c.ID, RowInput{Role: "user", Text: "u2"})
		ctx, cancel := context.WithCancel(bg)
		go func() { time.Sleep(time.Duration(i%80) * 20 * time.Microsecond); cancel() }()
		err := env.mgr.RegenerateTurn(ctx, c.ID, u.ID, nil)
		cancel()
		st, serr := env.mgr.State(bg, c.ID, 50)
		if serr != nil {
			broken++
			if broken == 1 {
				t.Logf("chat unusable: regen err=%v; State err=%v", err, serr)
			}
			continue
		}
		if len(st.Rows) != 3 {
			lost++
			if lost == 1 {
				t.Logf("rows missing: regen err=%v rows=%d held=%v journal=%d", err, len(st.Rows), env.mgr.hasHeldPositions(c.ID), env.replacedRowCount(c.ID))
				if _, err := env.mgr.BeginSend(bg, c.ID, "hello?"); err != nil {
					t.Log(err)
				}
				env.mgr.DropStage(bg, c.ID, "main")
				id := c.ID
				env.crash()
				env.mgr.SetStageRunner(StageRunnerFunc(func(ctx context.Context, req StageRunRequest) error { return ctx.Err() }))
				after, aerr := env.mgr.State(bg, id, 50)
				t.Logf("after send+restart rows=%d journal=%d err=%v", len(after.Rows), env.replacedRowCount(id), aerr)
			}
		}
	}
	t.Logf("trials=%d rows vanished=%d chat unusable=%d", trials, lost, broken)
	if lost+broken > 0 {
		t.Fail()
	}
}
