package party

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

const memberColumns = `member_id, position, is_user, name, character_id, enabled, present,
	trigger_mode, triggers_json, toggles_json, toggle_state_json,
	match_turns, fuzzy, word_order, cooldown, connection_id, overrides_json, created_at, updated_at, revision`

// Manager owns party state and roster rows. It is the single SQL writer for
// party_state and party_member, opening chat databases through chat.Store.
type Manager struct {
	store *chat.Store
	bus   *notify.Bus
	clock func() time.Time
	hooks Hooks
}

// NewManager builds a party manager over the chat store. A nil clock uses
// time.Now.
func NewManager(store *chat.Store, bus *notify.Bus, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{store: store, bus: bus, clock: clock, hooks: hooks}
}

func (m *Manager) nowMs() int64 { return m.clock().UnixMilli() }

func (m *Manager) publishParty(chatID string) {
	chat.PublishChange(m.bus, scroll.Change{ChatID: chatID, Kind: scroll.ChangeParty})
}

// publishFlow announces flow state that no prompt renders, so prompt caches
// stay valid.
func (m *Manager) publishFlow(chatID string) {
	chat.PublishChange(m.bus, scroll.Change{ChatID: chatID, Kind: scroll.ChangePartyFlow})
}

// acquireExisting opens an existing registered chat database without creating
// one. The chat id is validated before the registration hook runs; a malformed
// id fails validation, an unregistered chat fails with the hook's NotFound,
// and missing chat data returns apperr.NotFound without creating files.
func (m *Manager) acquireExisting(ctx context.Context, chatID string) (*chat.Session, error) {
	if _, err := m.store.Path(chatID); err != nil {
		return nil, err
	}
	if m.hooks.ChatExists != nil {
		if err := m.hooks.ChatExists(ctx, chatID); err != nil {
			return nil, err
		}
	}
	return chat.AcquireExisting(ctx, m.store, chatID)
}

type rawMemberRow struct {
	position, isUser, enabled, present                        int64
	matchTurns, fuzzy, cooldown                               int64
	wordOrder                                                 string
	createdAt, updatedAt, revision                            int64
	id, name, characterID, triggerMode                        string
	triggersJSON, togglesJSON, toggleStateJSON, overridesJSON string
	connectionID                                              string
}

func scanRawMember(sc storage.Row) (rawMemberRow, error) {
	var r rawMemberRow
	err := sc.Scan(&r.id, &r.position, &r.isUser, &r.name, &r.characterID,
		&r.enabled, &r.present, &r.triggerMode, &r.triggersJSON, &r.togglesJSON,
		&r.toggleStateJSON, &r.matchTurns, &r.fuzzy, &r.wordOrder, &r.cooldown, &r.connectionID, &r.overridesJSON,
		&r.createdAt, &r.updatedAt, &r.revision)
	return r, err
}

type storedMember struct {
	Position int64
	IsUser   bool
	Member   Member
}

func decodeJSONField(raw, field string, dst any) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	if err := json.Unmarshal([]byte(trimmed), dst); err != nil {
		return apperr.Internal(fmt.Errorf("party: decode %s: %w", field, err))
	}
	return nil
}

func decodeStoredMember(r rawMemberRow) (storedMember, error) {
	var triggers []string
	if err := decodeJSONField(r.triggersJSON, "triggers_json", &triggers); err != nil {
		return storedMember{}, err
	}
	if triggers == nil {
		triggers = []string{}
	}
	var toggles map[string]bool
	if err := decodeJSONField(r.togglesJSON, "toggles_json", &toggles); err != nil {
		return storedMember{}, err
	}
	if toggles == nil {
		toggles = map[string]bool{}
	}
	var toggleState map[string]any
	if err := decodeJSONField(r.toggleStateJSON, "toggle_state_json", &toggleState); err != nil {
		return storedMember{}, err
	}
	if toggleState == nil {
		toggleState = map[string]any{}
	}
	var overrides map[string]any
	if err := decodeJSONField(r.overridesJSON, "overrides_json", &overrides); err != nil {
		return storedMember{}, err
	}
	if overrides == nil {
		overrides = map[string]any{}
	}
	tm := strings.TrimSpace(r.triggerMode)
	if tm == "" {
		tm = TriggerModeNormal
	}
	member := Member{
		ID:           r.id,
		Name:         r.name,
		CharacterID:  r.characterID,
		Enabled:      r.enabled != 0,
		Present:      r.present != 0,
		TriggerMode:  tm,
		Triggers:     vals.CloneSliceNonNil(triggers),
		Toggles:      vals.CloneMapNonNil(toggles),
		ToggleState:  vals.CloneMapNonNil(toggleState),
		MatchTurns:   int(r.matchTurns),
		Fuzzy:        r.fuzzy != 0,
		WordOrder:    r.wordOrder,
		Cooldown:     int(r.cooldown),
		ConnectionID: r.connectionID,
		Overrides:    vals.CloneMapNonNil(overrides),
		CreatedAt:    r.createdAt,
		UpdatedAt:    r.updatedAt,
		Revision:     r.revision,
	}
	return storedMember{Position: r.position, IsUser: r.isUser != 0, Member: member}, nil
}

func scanMember(sc storage.Row) (storedMember, error) {
	r, err := scanRawMember(sc)
	if err != nil {
		return storedMember{}, err
	}
	return decodeStoredMember(r)
}

type partyStateRow struct {
	NextMemberSeq    int64
	Fallback         string
	Order            string
	ResponseMode     string
	UniverseReaction string
	CreatedAt        int64
	UpdatedAt        int64
	Revision         int64
}

type loadedParty struct {
	Party   Party
	State   partyStateRow
	UserRow *storedMember
	NPCs    []storedMember
}

func (m *Manager) loadPartyTx(ctx context.Context, tx storage.Tx) (loadedParty, error) {
	var st partyStateRow
	err := tx.QueryRow(ctx,
		`SELECT next_member_seq, fallback, order_mode, response_mode, universe_reaction,
		        created_at, updated_at, revision
		 FROM party_state WHERE id = 1`).
		Scan(&st.NextMemberSeq, &st.Fallback, &st.Order, &st.ResponseMode, &st.UniverseReaction,
			&st.CreatedAt, &st.UpdatedAt, &st.Revision)
	if errors.Is(err, storage.ErrNoRows) {
		return loadedParty{}, apperr.NotFound("party state not found")
	}
	if err != nil {
		return loadedParty{}, err
	}
	rows, err := tx.Query(ctx,
		`SELECT `+memberColumns+` FROM party_member ORDER BY position ASC, member_id ASC`)
	if err != nil {
		return loadedParty{}, err
	}
	var members []storedMember
	for rows.Next() {
		sm, serr := scanMember(rows)
		if serr != nil {
			_ = rows.Close()
			return loadedParty{}, serr
		}
		members = append(members, sm)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return loadedParty{}, err
	}
	if err := rows.Close(); err != nil {
		return loadedParty{}, err
	}
	p := Party{
		Members:          []Member{},
		Fallback:         st.Fallback,
		Order:            st.Order,
		ResponseMode:     st.ResponseMode,
		UniverseReaction: st.UniverseReaction,
		CreatedAt:        st.CreatedAt,
		UpdatedAt:        st.UpdatedAt,
		Revision:         st.Revision,
	}
	lp := loadedParty{State: st, NPCs: []storedMember{}}
	for i := range members {
		sm := members[i]
		if sm.Member.ID == UserMemberID || sm.IsUser {
			if lp.UserRow == nil {
				cp := sm
				lp.UserRow = &cp
				p.User = User{Name: sm.Member.Name, CharacterID: sm.Member.CharacterID}
				continue
			}
		}
		lp.NPCs = append(lp.NPCs, sm)
		p.Members = append(p.Members, sm.Member)
	}
	lp.Party = p
	return lp, nil
}

func (m *Manager) profilePersonaForInit(ctx context.Context) (name, characterID string, err error) {
	if m.hooks.ProfilePersona == nil {
		return "", "", nil
	}
	charID, pname, err := m.hooks.ProfilePersona(ctx)
	if err != nil {
		return "", "", err
	}
	charID = strings.TrimSpace(charID)
	name = strings.TrimSpace(pname)
	if name == "" && charID != "" && m.hooks.ResolveCharacter != nil {
		ch, rerr := m.hooks.ResolveCharacter(ctx, charID)
		if rerr != nil {
			if apperr.Is(rerr, apperr.CodeNotFound) {
				return "", "", apperr.Validation("invalid profile persona", "character not found: "+charID)
			}
			return "", "", rerr
		}
		name = strings.TrimSpace(ch.Name)
	}
	return name, charID, nil
}

func (m *Manager) initDefaultsTx(ctx context.Context, tx storage.Tx, now int64) error {
	name, charID, err := m.profilePersonaForInit(ctx)
	if err != nil {
		return err
	}
	return insertDefaultsTx(ctx, tx, name, charID, now)
}

func insertDefaultsTx(ctx context.Context, tx storage.Tx, name, charID string, now int64) error {
	if _, err := tx.Exec(ctx,
		`INSERT INTO party_state (id, next_member_seq, order_mode, response_mode, universe_reaction,
		                          created_at, updated_at, revision)
		 VALUES (1, 1, ?, ?, ?, ?, ?, 1)`,
		OrderRoster, ResponseParallel, UniverseReactionOff, now, now); err != nil {
		return err
	}
	_, err := tx.Exec(ctx,
		`INSERT INTO party_member (member_id, position, is_user, name, character_id, enabled, present,
		                           trigger_mode, triggers_json, toggles_json, toggle_state_json,
		                           connection_id, overrides_json, created_at, updated_at, revision)
		 VALUES (?, 0, 1, ?, ?, 1, 1, ?, '[]', '{}', '{}', '', '{}', ?, ?, 1)`,
		UserMemberID, name, charID, TriggerModeNormal, now, now)
	return err
}

// InitTx creates the default party_state row and the user row from the profile
// persona. It runs inside the chat creation transaction.
func (m *Manager) InitTx(ctx context.Context, tx storage.Tx) error {
	return m.initDefaultsTx(ctx, tx, m.nowMs())
}

// InitPersonaTx is InitTx with the persona picked for this chat; empty is no
// persona. The profile persona is not read.
func (m *Manager) InitPersonaTx(ctx context.Context, tx storage.Tx, characterID string) error {
	characterID = strings.TrimSpace(characterID)
	name := ""
	if characterID != "" {
		var err error
		if name, err = m.resolveCharacterForWrite(ctx, characterID); err != nil {
			return err
		}
	}
	return insertDefaultsTx(ctx, tx, name, characterID, m.nowMs())
}

// SeedMembersTx fills the roster of a chat being created with library
// characters, in the given order. The members get the defaults of a member
// added later, and the creation-time roster keeps revision 1.
func (m *Manager) SeedMembersTx(ctx context.Context, tx storage.Tx, characterIDs []string) error {
	if len(characterIDs) == 0 {
		return nil
	}
	now := m.nowMs()
	for i, charID := range characterIDs {
		name, err := m.resolveCharacterForWrite(ctx, charID)
		if err != nil {
			return err
		}
		if err := insertMemberTx(ctx, tx, i+1, Member{
			ID: strconv.Itoa(i + 1), Name: name, CharacterID: charID, Enabled: true,
			TriggerMode: TriggerModeNormal, MatchTurns: DefaultMatchTurns, Fuzzy: true, WordOrder: lore.WordsAnyOrder,
			CreatedAt: now, UpdatedAt: now, Revision: 1,
		}); err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, `UPDATE party_state SET next_member_seq = ? WHERE id = 1`, len(characterIDs)+1)
	return err
}

// Clone copies party_state (preserving next_member_seq, revisions, and
// timestamps) and every member row between chat transactions. A missing source
// party_state initializes destination defaults so older chats branch safely.
func (m *Manager) Clone(ctx context.Context, srcTx, dstTx storage.Tx) error {
	var (
		nextSeq                        int64
		fallback, order                string
		response, universe             string
		createdAt, updatedAt, revision int64
	)
	err := srcTx.QueryRow(ctx,
		`SELECT next_member_seq, fallback, order_mode, response_mode, universe_reaction,
		        created_at, updated_at, revision
		 FROM party_state WHERE id = 1`).
		Scan(&nextSeq, &fallback, &order, &response, &universe, &createdAt, &updatedAt, &revision)
	if errors.Is(err, storage.ErrNoRows) {
		return m.initDefaultsTx(ctx, dstTx, m.nowMs())
	}
	if err != nil {
		return err
	}
	if _, err := dstTx.Exec(ctx,
		`INSERT INTO party_state (id, next_member_seq, fallback, order_mode, response_mode,
		                          universe_reaction, created_at, updated_at, revision)
		 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
		nextSeq, fallback, order, response, universe, createdAt, updatedAt, revision); err != nil {
		return err
	}
	rows, err := srcTx.Query(ctx,
		`SELECT `+memberColumns+` FROM party_member ORDER BY position ASC, member_id ASC`)
	if err != nil {
		return err
	}
	var copied []rawMemberRow
	for rows.Next() {
		r, serr := scanRawMember(rows)
		if serr != nil {
			_ = rows.Close()
			return serr
		}
		copied = append(copied, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, r := range copied {
		if _, err := dstTx.Exec(ctx,
			`INSERT INTO party_member (member_id, position, is_user, name, character_id, enabled, present,
			                           trigger_mode, triggers_json, toggles_json, toggle_state_json,
			                           match_turns, fuzzy, word_order, cooldown,
			                           connection_id, overrides_json, created_at, updated_at, revision)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.id, r.position, r.isUser, r.name, r.characterID, r.enabled, r.present, r.triggerMode,
			r.triggersJSON, r.togglesJSON, r.toggleStateJSON, r.matchTurns, r.fuzzy, r.wordOrder, r.cooldown, r.connectionID,
			r.overridesJSON, r.createdAt, r.updatedAt, r.revision); err != nil {
			return err
		}
	}
	return nil
}

// Get returns the party aggregate for an existing chat.
func (m *Manager) Get(ctx context.Context, chatID string) (Party, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Party{}, err
	}
	defer sess.Release()
	var out Party
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		lp, lerr := m.loadPartyTx(ctx, tx)
		if lerr != nil {
			return lerr
		}
		out = lp.Party
		return nil
	})
	if err != nil {
		return Party{}, err
	}
	return out, nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func encodeJSONField(v any, field string) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", apperr.Internal(fmt.Errorf("party: encode %s: %w", field, err))
	}
	return string(b), nil
}

func encodeMemberJSON(m Member) (triggers, toggles, toggleState, overrides string, err error) {
	if triggers, err = encodeJSONField(vals.CloneSliceNonNil(m.Triggers), "triggers_json"); err != nil {
		return
	}
	if toggles, err = encodeJSONField(vals.CloneMapNonNil(m.Toggles), "toggles_json"); err != nil {
		return
	}
	if toggleState, err = encodeJSONField(vals.CloneMapNonNil(m.ToggleState), "toggle_state_json"); err != nil {
		return
	}
	overrides, err = encodeJSONField(vals.CloneMapNonNil(m.Overrides), "overrides_json")
	return
}

// normalizeFallbackInput takes an empty value as the default, like an empty
// trigger mode.
func normalizeFallbackInput(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	switch v {
	case "":
		return FallbackNone, nil
	case FallbackNone, FallbackLongestWaiting:
		return v, nil
	default:
		return "", apperr.Validation("invalid party", "fallback: must be none or longest_waiting")
	}
}

func normalizeOrderModeInput(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	switch v {
	case OrderRoster, OrderRandom:
		return v, nil
	default:
		return "", apperr.Validation("invalid party", "order: must be roster or random")
	}
}

func normalizeResponseModeInput(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	switch v {
	case ResponseParallel, ResponseSequential, ResponseGrouped:
		return v, nil
	default:
		return "", apperr.Validation("invalid party", "response_mode: must be parallel, sequential, or grouped")
	}
}

func normalizeUniverseReactionInput(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	switch v {
	case UniverseReactionOff, UniverseReactionUser, UniverseReactionGrouped, UniverseReactionIndividual:
		return v, nil
	default:
		return "", apperr.Validation("invalid party", "universe_reaction: must be off, user, grouped, or individual")
	}
}

func normalizeTriggerModeInput(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return TriggerModeNormal, nil
	}
	switch v {
	case TriggerModeNormal, TriggerModeSticky:
		return v, nil
	default:
		return "", apperr.Validation("invalid party member", "trigger_mode: must be normal or sticky")
	}
}

func normalizeTriggersInput(in []string) ([]string, error) {
	if len(in) > 64 {
		return nil, apperr.Validation("invalid party member", "triggers: at most 64 entries")
	}
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		t := strings.TrimSpace(raw)
		if t == "" {
			return nil, apperr.Validation("invalid party member", "triggers: blank entry")
		}
		if seen[t] {
			return nil, apperr.Validation("invalid party member", "triggers: duplicate entry "+t)
		}
		seen[t] = true
		out = append(out, t)
	}
	return out, nil
}

func normalizeTogglesInput(in map[string]bool) (map[string]bool, error) {
	out := make(map[string]bool, len(in))
	for k, v := range in {
		key := strings.TrimSpace(k)
		if key == "" {
			return nil, apperr.Validation("invalid party member", "toggles: key is required")
		}
		if _, dup := out[key]; dup {
			return nil, apperr.Validation("invalid party member", "toggles: duplicate key "+key)
		}
		out[key] = v
	}
	return out, nil
}

func normalizeToggleStateInput(in map[string]any, toggles map[string]bool) (map[string]any, error) {
	out := make(map[string]any, len(in))
	for k, v := range in {
		key := strings.TrimSpace(k)
		if key == "" {
			return nil, apperr.Validation("invalid party member", "toggle_state: key is required")
		}
		if _, dup := out[key]; dup {
			return nil, apperr.Validation("invalid party member", "toggle_state: duplicate key "+key)
		}
		if _, ok := toggles[key]; !ok {
			return nil, apperr.Validation("invalid party member", "toggle_state: undeclared toggle "+key)
		}
		b, ok := v.(bool)
		if !ok {
			return nil, apperr.Validation("invalid party member", "toggle_state."+key+": must be a boolean")
		}
		out[key] = b
	}
	return out, nil
}

// sanitizeToggleStateStored filters a stored flow-state map to declared toggles
// with boolean values under trimmed keys. Corrupt stored entries are dropped
// silently so unrelated PUTs never surface stored corruption as client
// validation errors.
func sanitizeToggleStateStored(in map[string]any, toggles map[string]bool) map[string]any {
	out := make(map[string]any, len(in))
	keys := make([]string, 0, len(in))
	for k := range in {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, rawKey := range keys {
		key := strings.TrimSpace(rawKey)
		if key == "" {
			continue
		}
		if _, declared := toggles[key]; !declared {
			continue
		}
		b, ok := in[rawKey].(bool)
		if !ok {
			continue
		}
		out[key] = b
	}
	return out
}

var connectionOverrideKeys = []string{
	OverrideResponseConnectionID,
	OverrideGenerationConnectionID,
}

func normalizeOverridesInput(in map[string]any) (map[string]any, error) {
	out := make(map[string]any, len(in))
	for k, v := range in {
		switch k {
		case OverrideResponseConnectionID, OverrideGenerationConnectionID, OverrideInstructionAppend:
			s, ok := v.(string)
			if !ok {
				return nil, apperr.Validation("invalid party member", "overrides."+k+": must be a string")
			}
			out[k] = strings.TrimSpace(s)
		default:
			return nil, apperr.Validation("invalid party member", "overrides: unknown key "+k)
		}
	}
	return out, nil
}

func (m *Manager) resolveCharacterForWrite(ctx context.Context, id string) (string, error) {
	if m.hooks.ResolveCharacter == nil {
		return "", nil
	}
	ch, err := m.hooks.ResolveCharacter(ctx, id)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return "", apperr.Validation("invalid party roster", "character not found: "+id)
		}
		return "", err
	}
	return strings.TrimSpace(ch.Name), nil
}

func (m *Manager) validateConnectionForWrite(ctx context.Context, id string) error {
	if id == "" || m.hooks.ConnectionExists == nil {
		return nil
	}
	ok, err := m.hooks.ConnectionExists(ctx, id)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return apperr.Validation("invalid party roster", "connection not found: "+id)
		}
		return err
	}
	if !ok {
		return apperr.Validation("invalid party roster", "connection not found: "+id)
	}
	return nil
}

func (m *Manager) validateOverrideConnections(ctx context.Context, overrides map[string]any) error {
	for _, key := range connectionOverrideKeys {
		v, ok := overrides[key]
		if !ok {
			continue
		}
		s, _ := v.(string)
		if err := m.validateConnectionForWrite(ctx, s); err != nil {
			if apperr.Is(err, apperr.CodeValidation) {
				return apperr.Validation("invalid party roster", "overrides."+key+": connection not found")
			}
			return err
		}
	}
	return nil
}

type memberPlan struct {
	Existing bool
	Position int
	Member   Member
}

type putPlan struct {
	Fallback         string
	Order            string
	ResponseMode     string
	UniverseReaction string
	NextMemberSeq    int64
	User             memberPlan
	UserExists       bool
	Members          []memberPlan
	Deletes          []string
}

func (m *Manager) normalizeUserInput(ctx context.Context, in UserInput) (User, error) {
	name := strings.TrimSpace(in.Name)
	charID := strings.TrimSpace(in.CharacterID)
	if charID != "" {
		resolved, err := m.resolveCharacterForWrite(ctx, charID)
		if err != nil {
			return User{}, err
		}
		if name == "" && resolved != "" {
			name = resolved
		}
	}
	return User{Name: name, CharacterID: charID}, nil
}

// givenOut reports an id this chat gave to a member before. One that was
// removed may come back under it, so its replies and lore stay its own.
func givenOut(id string, nextSeq int64) bool {
	n, err := strconv.ParseInt(id, 10, 64)
	return err == nil && n >= 1 && n < nextSeq && strconv.FormatInt(n, 10) == id
}

func (m *Manager) planPut(ctx context.Context, lp loadedParty, in PutInput, now int64) (putPlan, error) {
	fallback, err := normalizeFallbackInput(in.Fallback)
	if err != nil {
		return putPlan{}, err
	}
	order, err := normalizeOrderModeInput(in.Order)
	if err != nil {
		return putPlan{}, err
	}
	responseMode, err := normalizeResponseModeInput(in.ResponseMode)
	if err != nil {
		return putPlan{}, err
	}
	universeReaction, err := normalizeUniverseReactionInput(in.UniverseReaction)
	if err != nil {
		return putPlan{}, err
	}
	user, err := m.normalizeUserInput(ctx, in.User)
	if err != nil {
		return putPlan{}, err
	}

	existing := make(map[string]storedMember, len(lp.NPCs))
	for _, sm := range lp.NPCs {
		existing[sm.Member.ID] = sm
	}
	seen := make(map[string]bool, len(in.Members))
	for _, mi := range in.Members {
		id := strings.TrimSpace(mi.ID)
		if id == "" {
			continue
		}
		if id == UserMemberID {
			return putPlan{}, apperr.Validation("invalid party roster", "members: reserved member id")
		}
		if seen[id] {
			return putPlan{}, apperr.Validation("invalid party roster", "members: duplicate id "+id)
		}
		seen[id] = true
		if _, ok := existing[id]; !ok && !givenOut(id, lp.State.NextMemberSeq) {
			return putPlan{}, apperr.Validation("invalid party roster", "members: unknown id "+id)
		}
	}

	nextSeq := lp.State.NextMemberSeq
	if nextSeq < 1 {
		nextSeq = 1
	}
	allocated := make(map[string]bool, len(in.Members))
	plans := make([]memberPlan, 0, len(in.Members))
	for i, mi := range in.Members {
		id := strings.TrimSpace(mi.ID)
		cur, exists := existing[id]
		if id == "" {
			for {
				cand := strconv.FormatInt(nextSeq, 10)
				nextSeq++
				if cand == UserMemberID {
					continue
				}
				if _, used := existing[cand]; used {
					continue
				}
				if allocated[cand] {
					continue
				}
				id = cand
				allocated[cand] = true
				break
			}
		}

		name := strings.TrimSpace(mi.Name)
		charID := strings.TrimSpace(mi.CharacterID)
		if charID != "" {
			resolved, rerr := m.resolveCharacterForWrite(ctx, charID)
			if rerr != nil {
				return putPlan{}, rerr
			}
			if name == "" && resolved != "" {
				name = resolved
			}
		}

		if exists && charID == cur.Member.CharacterID && cur.Member.Name != "" {
			// The same member goes by another name only through Rename, which
			// also sees to the messages.
			name = cur.Member.Name
		}

		triggerMode, err := normalizeTriggerModeInput(mi.TriggerMode)
		if err != nil {
			return putPlan{}, err
		}

		var toggles map[string]bool
		if mi.Toggles != nil {
			toggles, err = normalizeTogglesInput(mi.Toggles)
			if err != nil {
				return putPlan{}, err
			}
		} else if exists {
			toggles = vals.CloneMapNonNil(cur.Member.Toggles)
		} else {
			toggles = map[string]bool{}
		}

		var toggleState map[string]any
		if mi.ToggleState != nil {
			toggleState, err = normalizeToggleStateInput(mi.ToggleState, toggles)
			if err != nil {
				return putPlan{}, err
			}
		} else if exists {
			toggleState = sanitizeToggleStateStored(cur.Member.ToggleState, toggles)
		} else {
			toggleState = map[string]any{}
		}

		var triggers []string
		if mi.Triggers != nil {
			triggers, err = normalizeTriggersInput(mi.Triggers)
			if err != nil {
				return putPlan{}, err
			}
			if err := validateMemberTriggers(triggers, toggles); err != nil {
				return putPlan{}, err
			}
		} else if exists {
			triggers = vals.CloneSliceNonNil(cur.Member.Triggers)
		} else {
			triggers = []string{}
		}

		matchTurns, fuzzy, wordOrder, cooldown := DefaultMatchTurns, true, lore.WordsAnyOrder, 0
		if exists {
			matchTurns, fuzzy, wordOrder, cooldown = cur.Member.MatchTurns, cur.Member.Fuzzy, cur.Member.WordOrder, cur.Member.Cooldown
		}
		if mi.MatchTurns != nil {
			matchTurns = *mi.MatchTurns
		}
		if mi.Fuzzy != nil {
			fuzzy = *mi.Fuzzy
		}
		if mi.WordOrder != nil {
			var err error
			if wordOrder, err = lore.ParseWordOrder(*mi.WordOrder); err != nil {
				return putPlan{}, err
			}
		}
		if mi.Cooldown != nil {
			cooldown = *mi.Cooldown
		}
		if matchTurns < 1 {
			return putPlan{}, apperr.Validation("invalid party member", "match_turns: must be 1 or more")
		}
		if cooldown < 0 {
			return putPlan{}, apperr.Validation("invalid party member", "cooldown: must be 0 or more")
		}

		connID := strings.TrimSpace(mi.ConnectionID)
		if err := m.validateConnectionForWrite(ctx, connID); err != nil {
			return putPlan{}, err
		}

		var overrides map[string]any
		if mi.Overrides != nil {
			overrides, err = normalizeOverridesInput(mi.Overrides)
			if err != nil {
				return putPlan{}, err
			}
		} else if exists {
			overrides, err = normalizeOverridesInput(cur.Member.Overrides)
			if err != nil {
				return putPlan{}, err
			}
		} else {
			overrides = map[string]any{}
		}
		if err := m.validateOverrideConnections(ctx, overrides); err != nil {
			return putPlan{}, err
		}

		enabled := true
		if mi.Enabled != nil {
			enabled = *mi.Enabled
		} else if exists {
			enabled = cur.Member.Enabled
		}
		present := false
		if mi.Present != nil {
			present = *mi.Present
		} else if exists {
			present = cur.Member.Present
		}
		createdAt := now
		revision := int64(1)
		if exists {
			createdAt = cur.Member.CreatedAt
			revision = cur.Member.Revision + 1
		}
		member := Member{
			ID:           id,
			Name:         name,
			CharacterID:  charID,
			Enabled:      enabled,
			Present:      present,
			TriggerMode:  triggerMode,
			Triggers:     triggers,
			Toggles:      toggles,
			ToggleState:  toggleState,
			MatchTurns:   matchTurns,
			Fuzzy:        fuzzy,
			WordOrder:    wordOrder,
			Cooldown:     cooldown,
			ConnectionID: connID,
			Overrides:    overrides,
			CreatedAt:    createdAt,
			UpdatedAt:    now,
			Revision:     revision,
		}
		plans = append(plans, memberPlan{Existing: exists, Position: i + 1, Member: member})
	}

	var deletes []string
	for _, sm := range lp.NPCs {
		if !seen[sm.Member.ID] {
			deletes = append(deletes, sm.Member.ID)
		}
	}

	userExists := lp.UserRow != nil
	userMember := Member{
		ID:           UserMemberID,
		Name:         user.Name,
		CharacterID:  user.CharacterID,
		Enabled:      true,
		Present:      true,
		TriggerMode:  TriggerModeNormal,
		Triggers:     []string{},
		Toggles:      map[string]bool{},
		ToggleState:  map[string]any{},
		MatchTurns:   DefaultMatchTurns,
		Fuzzy:        true,
		WordOrder:    lore.WordsAnyOrder,
		ConnectionID: "",
		Overrides:    map[string]any{},
		CreatedAt:    now,
		UpdatedAt:    now,
		Revision:     1,
	}
	if userExists {
		userMember.CreatedAt = lp.UserRow.Member.CreatedAt
		userMember.Revision = lp.UserRow.Member.Revision + 1
	}

	return putPlan{
		Fallback:         fallback,
		Order:            order,
		ResponseMode:     responseMode,
		UniverseReaction: universeReaction,
		NextMemberSeq:    nextSeq,
		User:             memberPlan{Existing: userExists, Position: 0, Member: userMember},
		UserExists:       userExists,
		Members:          plans,
		Deletes:          deletes,
	}, nil
}

// insertMemberTx writes one new roster row; the reserved id is the user row.
func insertMemberTx(ctx context.Context, tx storage.Tx, position int, mem Member) error {
	triggers, toggles, toggleState, overrides, err := encodeMemberJSON(mem)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO party_member (member_id, position, is_user, name, character_id, enabled, present,
		                           trigger_mode, triggers_json, toggles_json, toggle_state_json,
		                           match_turns, fuzzy, word_order, cooldown,
		                           connection_id, overrides_json, created_at, updated_at, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		mem.ID, position, boolToInt(mem.ID == UserMemberID), mem.Name, mem.CharacterID, boolToInt(mem.Enabled),
		boolToInt(mem.Present), mem.TriggerMode, triggers, toggles, toggleState,
		mem.MatchTurns, boolToInt(mem.Fuzzy), mem.WordOrder, mem.Cooldown,
		mem.ConnectionID, overrides, mem.CreatedAt, mem.UpdatedAt, mem.Revision)
	return err
}

// joinedCharacters lists the characters of the new roster that the old one did
// not have.
func joinedCharacters(old, now Party) []string {
	ids := func(p Party) []string {
		out := []string{p.User.CharacterID}
		for _, member := range p.Members {
			out = append(out, member.CharacterID)
		}
		return out
	}
	had := ids(old)
	return slices.DeleteFunc(ids(now), func(id string) bool { return id == "" || slices.Contains(had, id) })
}

// Put applies a full roster replacement with revision CAS on
// party_state.revision. A stale revision returns apperr.Conflict carrying the
// current Party as the conflict detail.
func (m *Manager) Put(ctx context.Context, chatID string, in PutInput) (Party, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Party{}, err
	}
	now := m.nowMs()
	var out Party
	put := func(tx storage.Tx) error {
		lp, lerr := m.loadPartyTx(ctx, tx)
		if lerr != nil {
			return lerr
		}
		plan, perr := m.planPut(ctx, lp, in, now)
		if perr != nil {
			return perr
		}
		if lp.State.Revision != in.ExpectedRevision {
			return apperr.Conflict("party revision conflict", lp.Party)
		}

		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE party_state SET next_member_seq = ?, fallback = ?, order_mode = ?, response_mode = ?,
			        universe_reaction = ?, updated_at = ?, revision = revision + 1
			 WHERE id = 1 AND revision = ?`,
			plan.NextMemberSeq, plan.Fallback, plan.Order, plan.ResponseMode, plan.UniverseReaction,
			now, in.ExpectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			fresh, ferr := m.loadPartyTx(ctx, tx)
			if ferr != nil {
				return ferr
			}
			return apperr.Conflict("party revision conflict", fresh.Party)
		}

		for _, id := range plan.Deletes {
			if _, err := tx.Exec(ctx,
				`DELETE FROM party_member WHERE member_id = ? AND is_user = 0`, id); err != nil {
				return err
			}
		}

		u := plan.User.Member
		ut, utog, uts, uov, err := encodeMemberJSON(u)
		if err != nil {
			return err
		}
		if plan.UserExists {
			if _, err := tx.Exec(ctx,
				`UPDATE party_member SET position = 0, is_user = 1, name = ?, character_id = ?,
				        enabled = 1, present = 1, trigger_mode = ?, triggers_json = ?,
				        toggles_json = ?, toggle_state_json = ?,
				        connection_id = '', overrides_json = ?, updated_at = ?, revision = ?
				 WHERE member_id = ?`,
				u.Name, u.CharacterID, u.TriggerMode, ut, utog, uts, uov,
				u.UpdatedAt, u.Revision, u.ID); err != nil {
				return err
			}
		} else {
			if err := insertMemberTx(ctx, tx, 0, u); err != nil {
				return err
			}
		}

		for _, mp := range plan.Members {
			mem := mp.Member
			tj, tog, ts, ov, err := encodeMemberJSON(mem)
			if err != nil {
				return err
			}
			if mp.Existing {
				if _, err := tx.Exec(ctx,
					`UPDATE party_member SET position = ?, name = ?, character_id = ?, enabled = ?,
					        present = ?, trigger_mode = ?, triggers_json = ?, toggles_json = ?,
					        toggle_state_json = ?, match_turns = ?, fuzzy = ?, word_order = ?, cooldown = ?, connection_id = ?,
					        overrides_json = ?, updated_at = ?, revision = ?
					 WHERE member_id = ? AND is_user = 0`,
					mp.Position, mem.Name, mem.CharacterID, boolToInt(mem.Enabled),
					boolToInt(mem.Present), mem.TriggerMode, tj, tog, ts,
					mem.MatchTurns, boolToInt(mem.Fuzzy), mem.WordOrder, mem.Cooldown,
					mem.ConnectionID, ov, mem.UpdatedAt, mem.Revision, mem.ID); err != nil {
					return err
				}
			} else {
				if err := insertMemberTx(ctx, tx, mp.Position, mem); err != nil {
					return err
				}
			}
		}

		out = Party{
			User:             User{Name: u.Name, CharacterID: u.CharacterID},
			Members:          make([]Member, 0, len(plan.Members)),
			Fallback:         plan.Fallback,
			Order:            plan.Order,
			ResponseMode:     plan.ResponseMode,
			UniverseReaction: plan.UniverseReaction,
			CreatedAt:        lp.State.CreatedAt,
			UpdatedAt:        now,
			Revision:         lp.State.Revision + 1,
		}
		for _, mp := range plan.Members {
			out.Members = append(out.Members, mp.Member)
		}
		if joined := joinedCharacters(lp.Party, out); len(joined) > 0 && m.hooks.CharactersJoined != nil {
			return m.hooks.CharactersJoined(ctx, tx, joined)
		}
		return nil
	}
	werr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		if m.hooks.RefreshGreeting == nil {
			return put(tx)
		}
		return m.hooks.RefreshGreeting(ctx, tx, func() error { return put(tx) })
	})
	sess.Release()
	if werr != nil {
		return Party{}, werr
	}
	m.publishParty(chatID)
	return out, nil
}

func (m *Manager) resolvePromptName(ctx context.Context, storedName, characterID string) (string, error) {
	name := strings.TrimSpace(storedName)
	if name != "" {
		return name, nil
	}
	characterID = strings.TrimSpace(characterID)
	if characterID == "" || m.hooks.ResolveCharacter == nil {
		return "", nil
	}
	ch, err := m.hooks.ResolveCharacter(ctx, characterID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(ch.Name), nil
}

// Names returns the display names of the user's persona and every member.
func (m *Manager) Names(ctx context.Context, chatID string) ([]string, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var names []string
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		roster, rerr := m.PromptRoster(ctx, tx)
		if rerr != nil {
			return rerr
		}
		for _, member := range roster.Members {
			names = append(names, member.Name)
		}
		return nil
	})
	return names, err
}

// PromptRoster returns the ordered roster projection for scroll prompt
// building, including the user row and resolved display names.
func (m *Manager) PromptRoster(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error) {
	rows, err := tx.Query(ctx,
		`SELECT `+memberColumns+` FROM party_member ORDER BY position ASC, member_id ASC`)
	if err != nil {
		return scroll.PartyRoster{}, err
	}
	var members []storedMember
	for rows.Next() {
		sm, serr := scanMember(rows)
		if serr != nil {
			_ = rows.Close()
			return scroll.PartyRoster{}, serr
		}
		members = append(members, sm)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return scroll.PartyRoster{}, err
	}
	if err := rows.Close(); err != nil {
		return scroll.PartyRoster{}, err
	}
	out := scroll.PartyRoster{
		Members: make([]scroll.PartyMember, 0, len(members)),
		Names:   make(map[string]string, len(members)),
	}
	for _, sm := range members {
		name, rerr := m.resolvePromptName(ctx, sm.Member.Name, sm.Member.CharacterID)
		if rerr != nil {
			return scroll.PartyRoster{}, rerr
		}
		isUser := sm.IsUser || sm.Member.ID == UserMemberID
		pm := scroll.PartyMember{
			ID:           sm.Member.ID,
			Name:         name,
			CharacterID:  sm.Member.CharacterID,
			Enabled:      sm.Member.Enabled,
			Present:      sm.Member.Present,
			IsUser:       isUser,
			ConnectionID: strings.TrimSpace(sm.Member.ConnectionID),
			Overrides:    vals.CloneMapNonNil(sm.Member.Overrides),
		}
		if isUser {
			pm.Enabled = true
			pm.Present = true
			pm.Persona = name
		}
		out.Members = append(out.Members, pm)
		out.Names[pm.ID] = name
	}
	return out, nil
}
