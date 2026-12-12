// Reply pipeline: the session manager's "Reply Message" flow (spec
// §Server Backend): append the user turn, pull the scroll payload,
// call the provider transport, stream deltas, then persist the
// assistant turn with its command-written summary and notify scroll.
package chat

import (
	"context"
	"fmt"
	"strings"
	"sync"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// Transport is the outbound provider call (api.Client satisfies it).
type Transport interface {
	Stream(ctx context.Context, rc api.ResolvedConnection, secret string,
		msgs []api.Message, opts api.ChatOptions, onDelta func(api.Delta) error) (string, error)
}

// SecretStore resolves a named secret (secrets.Manager satisfies it).
type SecretStore interface {
	Get(ctx context.Context, name string) (string, error)
	// Account returns the normalized account label used by cache identity.
	Account(ctx context.Context, name string) (string, error)
}

// ReplyEventKind names one pipeline event.
type ReplyEventKind string

const (
	ReplyEventStart ReplyEventKind = "start"
	ReplyEventDelta ReplyEventKind = "delta"
	// ReplyEventReasoning carries provider reasoning ("thinking") for the
	// main stream. It never becomes visible message text.
	ReplyEventReasoning ReplyEventKind = "reasoning"
	ReplyEventDone      ReplyEventKind = "done"
	ReplyEventError     ReplyEventKind = "error"
	// ReplyEventRetract removes the last N emitted runes from the main
	// stream (a prefix leak). PartyRetract does the same for a party stream.
	ReplyEventRetract      ReplyEventKind = "retract"
	ReplyEventPartyRetract ReplyEventKind = "party_retract"

	// Party phases (emitted after the main done event).
	ReplyEventPartyStart     ReplyEventKind = "party_start"
	ReplyEventPartyDelta     ReplyEventKind = "party_delta"
	ReplyEventPartyReasoning ReplyEventKind = "party_reasoning"
	ReplyEventPartyDone      ReplyEventKind = "party_done"
	ReplyEventPartyError     ReplyEventKind = "party_error"
)

// SwipeInfo reports the variant position after regeneration.
type SwipeInfo struct {
	Index int `json:"index"`
	Total int `json:"total"`
}

// ReplyEvent is one streaming event from the pipeline.
// Stream keys carried on ReplyEvent.Member. They identify one progress
// buffer/snapshot slot; they are deliberately separate from TurnMeta
// owner/target fields (a universe reaction still owns universe and targets
// party, but streams on its own slot).
const (
	StreamMain             int64 = 0
	StreamUniverseReaction int64 = -1
	StreamPartyGroup       int64 = -2
)

type ReplyEvent struct {
	Kind   ReplyEventKind
	Text   string            // delta text / done text
	Turn   *storage.ChatTurn // done: persisted assistant turn
	Swipe  *SwipeInfo        // done: variant position
	Member int64             // stream slot (Stream* constants)
	Chars  int               // retract: runes to trim from this stream
	Err    error             // error

	// Chat sync identity (Phase 1B). TurnID is the committed chatlog id or
	// the slot's TMP id; Slot is the stable slot key.
	TurnID      string
	TmpID       string
	Slot        string
	TargetID    int64
	CandidateID string
	StreamSeq   int64
	Final       bool
}

// Reply runs one full turn: payload with the new message as its main ->
// provider dispatch -> user boundary row -> `start` -> stream -> commit.
// No row exists while the payload is built (M-6/F19), and `start` never
// precedes the boundary row the client seals on.
func (m *Manager) Reply(ctx context.Context, chatID int64, text string, emit func(ReplyEvent) error) error {
	return m.generateMainReply(ctx, chatID, mainReplyPlan{
		origin: "user",
		// Prompt-affecting inbound commands run on the text before the pull;
		// the new message has no row to anchor to yet.
		main: func(ctx context.Context) (scroll.Main, error) {
			m.runInboundCommands(ctx, chatID, text, 0, inboundBeforePrompt)
			return scroll.Main{Kind: scroll.MainText, Text: text}, nil
		},
		// The boundary write settles the previous scope, then appends the
		// user row. Row-dependent commands run afterwards: they can no longer
		// change the prompt that is already dispatched.
		boundary: func(ctx context.Context) (storage.ChatTurn, error) {
			member := int64(0)
			turn, err := m.AppendTurn(ctx, chatID, "user", &member, text)
			if err != nil {
				return storage.ChatTurn{}, err
			}
			m.runInboundCommands(ctx, chatID, text, turn.ID, inboundAfterRow)
			return turn, nil
		},
		slot: "main", phase: "reply",
	}, emit)
}

// mainReplyPlan is one main universe reply. The shared pipeline owns the
// provider call, <db>/<state>/outbound transforms, the boundary write order,
// the main row, and the party/universe phases; the plan supplies the guard
// origin, the payload main, and the anchor step.
type mainReplyPlan struct {
	// origin labels the generation guard (user | continue).
	origin string
	// main runs before the payload is built and returns the request main.
	main func(context.Context) (scroll.Main, error)
	// boundary runs after dispatch and returns the turn the new reply anchors
	// after. It may append the boundary row (reply) or return the tail row
	// unchanged (continue).
	boundary func(context.Context) (storage.ChatTurn, error)
	// slot is the internal streaming stage key ("main", "main:continue").
	slot string
	// phase is the committed row's meta.phase ("reply", "continue").
	phase string
}

// generateMainReply is the one main-reply pipeline behind Reply and Continue.
// Write order is fixed: payload -> dispatch -> boundary row -> start ->
// deltas -> commit. Events are emitted synchronously; a non-nil emit error
// aborts the pipeline.
func (m *Manager) generateMainReply(ctx context.Context, chatID int64, plan mainReplyPlan, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	// Preconditions first, so a misconfigured session does not orphan
	// a user turn or cancel work for nothing.
	gen, err := m.prepareGeneration(ctx, chatID)
	if err != nil {
		return err
	}
	guard := generationKey{ChatID: chatID, Kind: "chat", ConnectionID: gen.rc.ID, Origin: plan.origin}
	if err := m.acquireGeneration(guard); err != nil {
		return err
	}
	defer m.releaseGeneration(guard)

	main, err := plan.main(ctx)
	if err != nil {
		return err
	}
	// Build the payload before any row exists: the main reference carries the
	// message, so the history and the budget are resolved without the row.
	built, err := m.buildMessagesForGeneration(ctx, chatID, main)
	if err != nil {
		return err
	}
	applyProfileHints(gen, built.payload)

	// Dispatch the provider stream without consuming deltas. Chunk
	// application is gated on ready, which closes only after the boundary row
	// and `start` exist.
	ready := make(chan struct{})
	var readyOnce sync.Once
	openReady := func() { readyOnce.Do(func() { close(ready) }) }
	deliver := emit
	gated := func(ev ReplyEvent) error {
		select {
		case <-ready:
		case <-ctx.Done():
			return ctx.Err()
		}
		return deliver(ev)
	}
	streamDone := make(chan struct{})
	var (
		final     string
		streamErr error
	)
	go func() {
		defer close(streamDone)
		final, streamErr = m.streamGeneration(ctx, chatID, gen, built.messages, gated)
	}()

	// The boundary write settles the prior scope and appends the row; the new
	// token is minted from that anchor. A failure before the row leaves no
	// orphan and aborts the provider stream.
	anchor, err := plan.boundary(ctx)
	if err != nil {
		openReady()
		<-streamDone
		return err
	}
	turn, mainPosition, mainMeta := m.beginMainTurn(chatID, anchor, plan)
	deliver = m.wrapTurnEmit(chatID, turn.Token, emit)

	// `start` follows the row: the client seals on it.
	if err := deliver(ReplyEvent{Kind: ReplyEventStart}); err != nil {
		openReady()
		<-streamDone
		return err
	}
	openReady()
	<-streamDone
	if streamErr != nil {
		return streamErr
	}

	m.rememberResponseID(ctx, chatID, gen, built.window)
	promptMeta := m.promptMetaFor(ctx, chatID, gen, built.messages, final)

	// <db>/<state> extraction + outbound transform, on the final
	// text: per-chunk regex would break across boundaries. The <preplan>
	// COT block is now one seeded from-provider rule, not an action.
	replyCtx := replyContextFromMeta(mainMeta)
	blocks := m.runReplyActions(ctx, chatID, final, true, replyCtx)
	visible, commands := m.applyResponse(ctx, chatID, blocks.Visible, regex.TargetToUserResponse)

	// An empty provider reply is a failure, not a silent success: a blank
	// assistant turn hides the problem and pollutes the Scroll.
	if strings.TrimSpace(final) == "" {
		return fmt.Errorf("%w: empty reply", apperr.ErrUpstream)
	}
	// Text a rule or action removed is deliberate suppression: no row and
	// no reactions to a message the user never sees.
	if strings.TrimSpace(visible) == "" {
		m.turns.DropSlot(chatID, turn.Token, plan.slot)
		return deliver(ReplyEvent{Kind: ReplyEventDone, Text: ""})
	}

	// A late completion from the previous turn is dropped; AppendTurn has
	// already committed any text that had streamed before the new prompt.
	mainMeta = withReasoning(mainMeta, gen.reasoning)
	mainRow, ok, err := m.commitReplySlot(ctx, chatID, turn.Token, plan.slot, "assistant", nil, visible, "", mainMeta, promptMeta, mainPosition)
	if err != nil {
		return err
	}
	if !ok {
		return deliver(ReplyEvent{Kind: ReplyEventDone, Text: visible})
	}
	if err := deliver(ReplyEvent{Kind: ReplyEventDone, Text: visible}); err != nil {
		return err
	}
	// Party reactions + universe phase (non-fatal).
	if err := m.runPartyPhases(ctx, chatID, turn.Token, mainPosition, mainRow.ID, visible, true, 0, deliver); err != nil {
		return err
	}
	m.runGeneratedCommands(ctx, chatID, &mainRow.ID, replyCtx, regex.TargetToUserResponse, blocks, commands)
	if plan.origin == "continue" {
		// Continue is not a new prompt: snapshots derive the frontier from
		// the newest prompt so the whole reply set stays one current turn.
		m.turns.DropTurn(chatID)
	}
	return nil
}

// beginMainTurn mints the new turn for a committed anchor. A user boundary uses
// BeginWithUser; a continue tail uses BeginWithAnchor under its own stage key.
// Either way the anchor is an identity slot with no candidate (M-2).
func (m *Manager) beginMainTurn(chatID int64, anchor storage.ChatTurn, plan mainReplyPlan) (*CurrentTurn, float64, storage.TurnMeta) {
	mainPosition := anchor.Position + 1000
	mainMeta := storage.TurnMeta{
		Slot: "main", Phase: plan.phase,
		OwnerKind: "universe", TargetKind: "user",
		ReplyToTurnID: anchor.ID, AnchorTurnID: anchor.ID, Source: "llm",
	}
	anchorKey := anchorSlotKey(anchor)
	if anchorKey == "user" && plan.slot == "main" {
		return m.turns.BeginWithUser(chatID, anchor, mainPosition, mainMeta), mainPosition, mainMeta
	}
	return m.turns.BeginWithAnchor(chatID, anchor, anchorKey, plan.slot, mainPosition, mainMeta), mainPosition, mainMeta
}

// anchorSlotKey names the identity slot of a committed anchor row.
func anchorSlotKey(row storage.ChatTurn) string {
	if !isBoundary(row) {
		return slotLegacyKey(row)
	}
	if row.Role == "user" {
		return "user"
	}
	return "greeting"
}

// AppendReply persists an assistant turn with its summary, touches
// activity, and notifies scroll.
func (m *Manager) AppendReply(ctx context.Context, chatID int64, member *int64, text, summary string) (storage.ChatTurn, error) {
	return m.AppendReplyOrigin(ctx, chatID, member, text, summary, "")
}

// AppendReplyOrigin is AppendReply with an origin marker.
func (m *Manager) AppendReplyOrigin(ctx context.Context, chatID int64, member *int64, text, summary, origin string) (storage.ChatTurn, error) {
	return m.AppendReplyMeta(ctx, chatID, member, text, summary, origin, storage.TurnMeta{})
}

// AppendReplyMeta persists an assistant turn with ownership/target metadata.
func (m *Manager) AppendReplyMeta(ctx context.Context, chatID int64, member *int64, text, summary, origin string, meta storage.TurnMeta) (storage.ChatTurn, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	turn, err := m.store.AppendReplyTxMeta(ctx, chatID, member, text, summary, origin, meta)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	m.notify(chatID, scroll.Change{OldestTouched: 0, Kind: scroll.ChangeAppended})
	return turn, nil
}

// parseInt64 parses a decimal string (settings storage).
func parseInt64(s string) (int64, error) {
	var v int64
	_, err := fmt.Sscanf(s, "%d", &v)
	return v, err
}
