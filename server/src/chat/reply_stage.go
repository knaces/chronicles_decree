// Primary (2a) stage: the one stream -> actions -> commit path behind reply,
// continue, and destructive regenerate. The caller owns the token, party
// phases, and generated commands so their order stays fixed (commit -> party ->
// commands).
package chat

import (
	"context"
	"fmt"
	"strings"
	"sync"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
)

// mainStream is one dispatched provider stream. Deltas are gated on ready,
// which opens only after the stage owns a token and has emitted `start`; the
// deliver callback is swapped to the token-aware wrapper before open.
type mainStream struct {
	ready    chan struct{}
	openOnce sync.Once
	done     chan struct{}
	deliver  func(ReplyEvent) error
	final    string
	err      error
}

// openMainStream dispatches the provider stream without consuming deltas. It is
// called before the boundary row (reply) or before the new token (regenerate)
// so the payload is never built from a row it is meant to replace.
func (m *Manager) openMainStream(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, deliver func(ReplyEvent) error) *mainStream {
	st := &mainStream{
		ready: make(chan struct{}), done: make(chan struct{}),
		deliver: deliver,
	}
	gated := func(ev ReplyEvent) error {
		select {
		case <-st.ready:
		case <-ctx.Done():
			return ctx.Err()
		}
		return st.deliver(ev)
	}
	go func() {
		defer close(st.done)
		st.final, st.err = m.streamGeneration(ctx, chatID, gen, msgs, gated)
	}()
	return st
}

// open releases the gated deltas and waits for the stream to finish.
func (s *mainStream) open() {
	s.openOnce.Do(func() { close(s.ready) })
	<-s.done
}

// mainStage is one primary stage: the turn token, its streaming slot, the
// reserved row position, the provider generation and payload, and the row
// metadata/channel the commit uses.
type mainStage struct {
	Token    string
	SlotKey  string
	Position float64
	Member   int64
	Gen      *generation
	Built    profilePrompt
	MainMeta storage.TurnMeta
	Channel  string
	Stream   *mainStream
}

// stageResult is the committed primary stage. Row.ID == 0 means no row was
// written (suppressed text, or a late completion the token rejected), so the
// caller must not run party phases or commands.
type stageResult struct {
	Row      storage.ChatTurn
	Text     string
	Blocks   action.Result
	Commands []regex.Command
}

// runMainStage delivers one dispatched primary stream into its slot and commits
// the visible row at the reserved position. `start` precedes any delta; a stop
// settles the streamed prefix through the caller's settlement defer.
func (m *Manager) runMainStage(ctx context.Context, chatID int64, st mainStage, emit func(ReplyEvent) error) (stageResult, error) {
	stream := st.Stream
	stream.deliver = m.wrapTurnEmit(chatID, st.Token, emit)
	// `start` follows the token: the client seals on it.
	if err := stream.deliver(ReplyEvent{Kind: ReplyEventStart, Member: st.Member}); err != nil {
		stream.open()
		return stageResult{}, err
	}
	stream.open()
	if stream.err != nil {
		if ctx.Err() == nil {
			_ = stream.deliver(ReplyEvent{Kind: ReplyEventError, Slot: st.SlotKey, Member: StreamMain, Err: stream.err})
			m.turns.DropSlot(chatID, st.Token, st.SlotKey)
		}
		return stageResult{}, stream.err
	}
	final := stream.final

	m.rememberResponseID(ctx, chatID, st.Gen, st.Built.window)
	promptMeta := m.promptMetaFor(ctx, chatID, st.Gen, st.Built.messages, final)

	// <db>/<state> extraction + outbound transform, on the final text: per-chunk
	// regex would break across boundaries.
	replyCtx := replyContextFromMeta(st.MainMeta)
	blocks := m.runReplyActions(ctx, chatID, final, st.Channel == regex.TargetToUserResponse, replyCtx)
	visible, commands := m.applyResponse(ctx, chatID, blocks.Visible, st.Channel)

	// An empty provider reply is a failure, not a silent success: a blank
	// assistant turn hides the problem and pollutes the Scroll. The terminal
	// pair (slot_error then slot_remove) follows the error event.
	if strings.TrimSpace(final) == "" {
		err := fmt.Errorf("%w: empty reply", apperr.ErrUpstream)
		if ctx.Err() == nil {
			_ = stream.deliver(ReplyEvent{Kind: ReplyEventError, Slot: st.SlotKey, Member: StreamMain, Err: err})
			m.turns.DropSlot(chatID, st.Token, st.SlotKey)
		}
		return stageResult{}, err
	}
	// Text a rule or action removed is deliberate suppression: no row and no
	// reactions to a message the user never sees.
	if strings.TrimSpace(visible) == "" {
		m.turns.DropSlot(chatID, st.Token, st.SlotKey)
		return stageResult{}, stream.deliver(ReplyEvent{Kind: ReplyEventDone, Text: "", Member: st.Member})
	}

	// A late completion from the previous turn is dropped; the boundary write
	// has already committed any text that had streamed before the new prompt.
	mainMeta := withReasoning(st.MainMeta, st.Gen.reasoning)
	row, ok, err := m.commitReplySlot(ctx, chatID, st.Token, st.SlotKey, "assistant", nil, visible, "", mainMeta, promptMeta, st.Position)
	if err != nil {
		return stageResult{}, err
	}
	if !ok {
		return stageResult{Text: visible}, stream.deliver(ReplyEvent{Kind: ReplyEventDone, Text: visible, Member: st.Member})
	}
	if err := stream.deliver(ReplyEvent{Kind: ReplyEventDone, Text: visible, Member: st.Member}); err != nil {
		return stageResult{}, err
	}
	return stageResult{Row: row, Text: visible, Blocks: blocks, Commands: commands}, nil
}
