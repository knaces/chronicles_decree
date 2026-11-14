package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/summarizer"
)

// Variant is one swipe candidate for a reply.
type Variant struct {
	Text    string `json:"text"`
	Summary string `json:"summary,omitempty"`
}

// SwipeState is the read view handed to the UI.
type SwipeState struct {
	Variants []string `json:"variants"`
	Index    int      `json:"index"`
	Total    int      `json:"total"`
	Dirty    bool     `json:"dirty"`
	Member   int64    `json:"member"`
}

// swipeState is the in-memory mirror of one member's durable variant
// array (table swipe in the per-chat DB).
type swipeState struct {
	variants []Variant
	index    int
	dirty    bool
	anchorID int64
	member   int64
	timer    *time.Timer
}

// SwipeView returns the main-reply (member 0) swipe state.
func (m *Manager) SwipeView(chatID int64) (SwipeState, bool) {
	return m.SwipeViewFor(chatID, 0)
}

// SwipeViewFor returns one member's swipe state (0 = main reply).
func (m *Manager) SwipeViewFor(chatID, member int64) (SwipeState, bool) {
	_ = m.loadSwipes(context.Background(), chatID)
	m.swipeMu.Lock()
	defer m.swipeMu.Unlock()
	st, ok := m.swipes[chatID][member]
	if !ok {
		return SwipeState{}, false
	}
	return m.viewLocked(st), true
}

// SelectSwipe chooses a variant for the main reply.
func (m *Manager) SelectSwipe(chatID int64, index int) (SwipeState, error) {
	return m.SelectSwipeFor(chatID, 0, index)
}

// SelectSwipeFor chooses a variant for one member and arms autosave.
func (m *Manager) SelectSwipeFor(chatID, member int64, index int) (SwipeState, error) {
	_ = m.loadSwipes(context.Background(), chatID)
	m.swipeMu.Lock()
	st, ok := m.swipes[chatID][member]
	if !ok {
		m.swipeMu.Unlock()
		return SwipeState{}, fmt.Errorf("%w: no swipe state for member %d", apperr.ErrValidation, member)
	}
	if index < 0 || index >= len(st.variants) {
		m.swipeMu.Unlock()
		return SwipeState{}, fmt.Errorf("%w: swipe index %d out of range", apperr.ErrValidation, index)
	}
	st.index = index
	st.dirty = true
	m.armSwipeTimerLocked(chatID, st)
	state := m.viewLocked(st)
	m.swipeMu.Unlock()
	if err := m.persistSwipe(context.Background(), chatID, member); err != nil {
		return SwipeState{}, err
	}
	return state, nil
}

// CommitSwipe writes the selected main variant and clears the state.
func (m *Manager) CommitSwipe(ctx context.Context, chatID int64) error {
	return m.CommitSwipeFor(ctx, chatID, 0)
}

// CommitSwipeFor writes one member's selected variant as a turn.
func (m *Manager) CommitSwipeFor(ctx context.Context, chatID, member int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.commitSwipeForLocked(ctx, chatID, member)
}

// commitSwipeForLocked is CommitSwipeFor for callers already holding the
// chat mutation lock.
func (m *Manager) commitSwipeForLocked(ctx context.Context, chatID, member int64) error {
	if err := m.loadSwipes(ctx, chatID); err != nil {
		return err
	}
	m.swipeMu.Lock()
	st, ok := m.swipes[chatID][member]
	if !ok {
		m.swipeMu.Unlock()
		return nil
	}
	if st.timer != nil {
		st.timer.Stop()
	}
	v := st.variants[st.index]
	m.swipeMu.Unlock()

	origin := ""
	if member > 0 {
		origin = "party"
	}
	// Append the reply and delete the swipe row atomically; a failure
	// leaves both untouched so a retry cannot duplicate the reply.
	if _, err := m.store.CommitSwipeReply(ctx, chatID, member, v.Text, v.Summary, origin); err != nil {
		m.swipeMu.Lock()
		if cur, ok := m.swipes[chatID][member]; ok {
			m.armSwipeTimerLocked(chatID, cur)
		}
		m.swipeMu.Unlock()
		return err
	}
	m.swipeMu.Lock()
	delete(m.swipes[chatID], member)
	if len(m.swipes[chatID]) == 0 {
		delete(m.swipes, chatID)
	}
	m.swipeMu.Unlock()
	m.notify(chatID, scroll.Change{OldestTouched: 0, Kind: scroll.ChangeAppended})
	return nil
}

// CommitAllSwipes commits every pending member state (new prompt path).
func (m *Manager) CommitAllSwipes(ctx context.Context, chatID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.commitAllSwipesLocked(ctx, chatID)
}

// commitAllSwipesLocked is CommitAllSwipes for callers already holding
// the chat mutation lock.
func (m *Manager) commitAllSwipesLocked(ctx context.Context, chatID int64) error {
	if err := m.loadSwipes(ctx, chatID); err != nil {
		return err
	}
	m.swipeMu.Lock()
	members := make([]int64, 0, len(m.swipes[chatID]))
	for member := range m.swipes[chatID] {
		members = append(members, member)
	}
	sort.Slice(members, func(i, j int) bool { return members[i] < members[j] })
	m.swipeMu.Unlock()
	for _, member := range members {
		if err := m.commitSwipeForLocked(ctx, chatID, member); err != nil {
			return err
		}
	}
	return nil
}

// beginSwipe prepares regeneration state for one member: its last turn
// moves into variants[0], the row (and any derived turns after it) is
// removed, so generation runs against the history before that turn.
func (m *Manager) beginSwipe(ctx context.Context, chatID, member int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()

	m.swipeMu.Lock()
	_, exists := m.swipes[chatID][member]
	m.swipeMu.Unlock()
	if exists {
		return nil
	}

	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	idx := -1
	if member == 0 {
		for i := len(turns) - 1; i >= 0; i-- {
			if turns[i].Role == "assistant" && turns[i].Origin == "" {
				idx = i
				break
			}
		}
	} else {
		for i := len(turns) - 1; i >= 0; i-- {
			if turns[i].Member != nil && *turns[i].Member == member {
				idx = i
				break
			}
		}
	}
	if idx < 0 {
		return fmt.Errorf("%w: nothing to regenerate for member %d", apperr.ErrValidation, member)
	}
	target := turns[idx]
	summary := ""
	if target.Summary != nil {
		summary = *target.Summary
	}
	anchor := int64(0)
	if idx > 0 {
		anchor = turns[idx-1].ID
	}

	// Persist the original response into the durable swipe array before
	// removing any rows. A crash after this point leaves the original
	// recoverable on the client/server.
	m.swipeMu.Lock()
	if m.swipes[chatID] == nil {
		m.swipes[chatID] = map[int64]*swipeState{}
	}
	if _, ok := m.swipes[chatID][member]; ok {
		m.swipeMu.Unlock()
		return nil
	}
	st := &swipeState{
		variants: []Variant{{Text: target.Text, Summary: summary}},
		index:    0, dirty: true, anchorID: anchor, member: member,
	}
	m.swipes[chatID][member] = st
	m.swipeMu.Unlock()
	if err := m.persistSwipe(ctx, chatID, member); err != nil {
		return err
	}

	// Remove the target and every derived turn after it.
	oldest := target.ID
	for _, t := range turns[idx:] {
		if err := m.store.DeleteChatTurn(ctx, chatID, t.ID); err != nil {
			return err
		}
		if t.ID < oldest {
			oldest = t.ID
		}
	}
	m.notify(chatID, scroll.Change{OldestTouched: oldest, Kind: scroll.ChangeDeleted})
	// Do not arm autosave here: the original variant is durable, and a
	// timer firing mid-regeneration would commit it and delete the state
	// while the new variant is still streaming. Selection/append arms it.
	return nil
}

// addVariant appends a generated variant and selects it.
func (m *Manager) addVariant(chatID, member int64, v Variant) (SwipeState, error) {
	m.swipeMu.Lock()
	st, ok := m.swipes[chatID][member]
	if !ok {
		m.swipeMu.Unlock()
		return SwipeState{}, fmt.Errorf("chat: swipe state lost during regeneration")
	}
	st.variants = append(st.variants, v)
	st.index = len(st.variants) - 1
	st.dirty = true
	m.armSwipeTimerLocked(chatID, st)
	state := m.viewLocked(st)
	m.swipeMu.Unlock()
	if err := m.persistSwipe(context.Background(), chatID, member); err != nil {
		return SwipeState{}, err
	}
	return state, nil
}

// armSwipeTimerLocked (re)arms autosave. Caller holds swipeMu.
func (m *Manager) armSwipeTimerLocked(chatID int64, st *swipeState) {
	if st.timer != nil {
		st.timer.Stop()
	}
	member := st.member
	st.timer = time.AfterFunc(m.SwipeTimeout, func() {
		_ = m.CommitSwipeFor(context.Background(), chatID, member)
	})
}

func (m *Manager) viewLocked(st *swipeState) SwipeState {
	texts := make([]string, len(st.variants))
	for i, v := range st.variants {
		texts[i] = v.Text
	}
	return SwipeState{
		Variants: texts, Index: st.index, Total: len(st.variants),
		Dirty: st.dirty, Member: st.member,
	}
}

func encodeVariants(variants []Variant) string {
	b, err := json.Marshal(variants)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func decodeVariants(raw string) []Variant {
	var out []Variant
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}

func swipeStateFromRecord(rec storage.SwipeRecord) *swipeState {
	return &swipeState{
		variants: decodeVariants(rec.Variants),
		index:    rec.Selected,
		dirty:    rec.Dirty,
		anchorID: rec.AnchorID,
		member:   rec.Member,
	}
}

// loadSwipes hydrates the in-memory cache from the per-chat swipe table.
func (m *Manager) loadSwipes(ctx context.Context, chatID int64) error {
	m.swipeMu.Lock()
	loaded := m.swipeLoaded[chatID]
	m.swipeMu.Unlock()
	if loaded {
		return nil
	}
	records, err := m.store.ListSwipes(ctx, chatID)
	if err != nil {
		return err
	}
	m.swipeMu.Lock()
	defer m.swipeMu.Unlock()
	if m.swipeLoaded[chatID] {
		return nil
	}
	if m.swipes[chatID] == nil {
		m.swipes[chatID] = map[int64]*swipeState{}
	}
	for _, rec := range records {
		st := swipeStateFromRecord(rec)
		if len(st.variants) > 0 {
			m.swipes[chatID][rec.Member] = st
		}
	}
	m.swipeLoaded[chatID] = true
	return nil
}

// ListSwipeStates returns all persisted member swipe states.
func (m *Manager) ListSwipeStates(ctx context.Context, chatID int64) ([]SwipeState, error) {
	if err := m.loadSwipes(ctx, chatID); err != nil {
		return nil, err
	}
	m.swipeMu.Lock()
	defer m.swipeMu.Unlock()
	states := make([]SwipeState, 0, len(m.swipes[chatID]))
	for _, st := range m.swipes[chatID] {
		states = append(states, m.viewLocked(st))
	}
	sort.Slice(states, func(i, j int) bool { return states[i].Member < states[j].Member })
	return states, nil
}

// persistSwipe writes the current cached state for one member.
func (m *Manager) persistSwipe(ctx context.Context, chatID, member int64) error {
	m.swipeMu.Lock()
	st, ok := m.swipes[chatID][member]
	if !ok {
		m.swipeMu.Unlock()
		return nil
	}
	rec := storage.SwipeRecord{
		Member: member, Variants: encodeVariants(st.variants),
		Selected: st.index, AnchorID: st.anchorID, Dirty: st.dirty,
		UpdatedAt: time.Now().Unix(),
	}
	m.swipeMu.Unlock()
	return m.store.PutSwipe(ctx, chatID, rec)
}

// Regenerate streams a fresh variant for the main reply.
func (m *Manager) Regenerate(ctx context.Context, chatID int64, emit func(ReplyEvent) error) error {
	return m.RegenerateFor(ctx, chatID, 0, emit)
}

// RegenerateFor streams a fresh variant for one member (0 = main reply,
// >0 = party member).
func (m *Manager) RegenerateFor(ctx context.Context, chatID, member int64, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	var (
		gen  *generation
		msgs []api.Message
		err  error
	)
	if member == 0 {
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
		if err != nil {
			return err
		}
	} else {
		gen, err = m.preparePartyGeneration(ctx, chatID, member)
		if err != nil {
			return err
		}
	}
	guard := generationKey{ChatID: chatID, Kind: "chat", ConnectionID: gen.rc.ID, Origin: "user"}
	if member > 0 {
		guard.Origin = fmt.Sprintf("party:%d", member)
	}
	if err := m.acquireGeneration(guard); err != nil {
		return err
	}
	defer m.releaseGeneration(guard)
	if err := m.beginSwipe(ctx, chatID, member); err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart, Member: member}); err != nil {
		return err
	}
	if member == 0 {
		msgs, err = m.buildMessagesForGeneration(ctx, chatID)
	} else {
		msgs, err = m.partyMessagesForMember(ctx, chatID, member, false)
	}
	if err != nil {
		return err
	}
	final, err := m.streamMember(ctx, gen, msgs, member, emit)
	if err != nil {
		return err
	}
	summary, stripped := summarizer.Extract(final)
	visible := m.applyOutbound(ctx, chatID, stripped)
	state, err := m.addVariant(chatID, member, Variant{Text: visible, Summary: summary})
	if err != nil {
		return err
	}
	return emit(ReplyEvent{
		Kind: ReplyEventDone, Text: visible, Member: member,
		Swipe: &SwipeInfo{Index: state.Index, Total: state.Total},
	})
}

// generation holds the resolved per-request dependencies.
type generation struct {
	rc     api.ResolvedConnection
	secret string
	opts   api.ChatOptions
}

// prepareGeneration resolves the chat connection.
func (m *Manager) prepareGeneration(ctx context.Context, chatID int64) (*generation, error) {
	return m.prepareGenerationFor(ctx, chatID, 0)
}

// prepareGenerationFor resolves a connection id (0 = chat connection).
func (m *Manager) prepareGenerationFor(ctx context.Context, chatID, connID int64) (*generation, error) {
	if connID < 1 {
		settings, err := m.store.GetUniverseSettings(ctx, chatID)
		if err != nil {
			return nil, err
		}
		connID, _ = parseInt64(settings[SettingConnection])
	}
	if connID < 1 {
		return nil, fmt.Errorf("%w: chat has no connection configured", apperr.ErrValidation)
	}
	if m.apis == nil {
		return nil, fmt.Errorf("chat: api manager not wired")
	}
	rc, err := m.apis.ResolveConnection(ctx, connID)
	if err != nil {
		return nil, err
	}
	if rc.Type != "" && !isChatConnectionType(rc.Type) {
		return nil, fmt.Errorf("%w: connection %d is not a chat connection", apperr.ErrValidation, connID)
	}
	var secret string
	if rc.SecretName != "" {
		if m.secrets == nil {
			return nil, fmt.Errorf("chat: secret store not wired")
		}
		secret, err = m.secrets.Get(ctx, rc.SecretName)
		if err != nil {
			return nil, err
		}
	}
	return &generation{rc: rc, secret: secret, opts: chatOptionsFrom(rc.Params)}, nil
}

// buildMessages returns the raw context messages (no pending prepend).
func (m *Manager) buildMessages(ctx context.Context, chatID int64) ([]api.Message, error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return nil, err
	}
	names, err := m.partyNames(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return messagesFromPayload(payload, names, m.regexEngine(ctx, chatID), m.profileName(ctx)), nil
}

// buildMessagesForGeneration prepends any pending party results to the
// user message (universe_response=user), consuming them once.
func (m *Manager) buildMessagesForGeneration(ctx context.Context, chatID int64) ([]api.Message, error) {
	msgs, err := m.buildMessages(ctx, chatID)
	if err != nil {
		return nil, err
	}
	pending := m.takePartyPending(ctx, chatID)
	if len(pending) == 0 {
		return msgs, nil
	}
	prefix := strings.Join(pending, "\n")
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == "user" {
			msgs[i].Content = prefix + "\n\n" + msgs[i].Content
			return msgs, nil
		}
	}
	msgs = append(msgs, api.Message{Role: "user", Content: prefix})
	return msgs, nil
}

// streamGeneration calls the transport and forwards main deltas.
func (m *Manager) streamGeneration(ctx context.Context, gen *generation, msgs []api.Message, emit func(ReplyEvent) error) (string, error) {
	return m.streamMember(ctx, gen, msgs, 0, emit)
}

// streamMember streams with member-aware events (party_start/delta/done
// are handled by the emitter).
func (m *Manager) streamMember(ctx context.Context, gen *generation, msgs []api.Message, member int64, emit func(ReplyEvent) error) (string, error) {
	var raw strings.Builder
	onDelta := func(chunk string) error {
		raw.WriteString(chunk)
		kind := ReplyEventDelta
		if member > 0 {
			kind = ReplyEventPartyDelta
		}
		return emit(ReplyEvent{Kind: kind, Text: chunk, Member: member})
	}
	var final string
	var err error
	if jobFromContext(ctx) != nil {
		var targets []targetKey
		if member > 0 {
			job := jobFromContext(ctx)
			targets = []targetKey{{ChatID: job.ChatID, Member: member, Type: OpChat}}
		}
		final, err = m.jobs.call(ctx, gen, msgs, member, targets, onDelta)
	} else {
		final, err = m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	if err != nil {
		return "", err
	}
	if final == "" {
		final = raw.String()
	}
	return final, nil
}
