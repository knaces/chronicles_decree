package party

import (
	"context"
	"math/rand"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func normalizeOrderMode(mode string) string {
	switch strings.TrimSpace(mode) {
	case OrderRandom:
		return OrderRandom
	default:
		return OrderRoster
	}
}

func normalizeResponseMode(mode string) string {
	switch strings.TrimSpace(mode) {
	case ResponseIndividualTurn:
		return ResponseIndividualTurn
	case ResponseGrouped:
		return ResponseGrouped
	default:
		return ResponseIndividual
	}
}

func normalizeUniverseReaction(mode string) string {
	switch strings.TrimSpace(mode) {
	case UniverseReactionUser:
		return UniverseReactionUser
	case UniverseReactionGrouped:
		return UniverseReactionGrouped
	case UniverseReactionIndividual:
		return UniverseReactionIndividual
	default:
		return UniverseReactionOff
	}
}

func toggleActive(m Member, name string, tc TriggerContext) bool {
	if tc.ActiveToggles[name] {
		return true
	}
	if v, ok := m.ToggleState[name]; ok {
		if b, ok := v.(bool); ok {
			return b
		}
		return false
	}
	if b, ok := m.Toggles[name]; ok {
		return b
	}
	return false
}

// triggerMatches evaluates one stored trigger token. Malformed or undeclared
// tokens (legacy stored data) are tolerated and never fire.
func triggerMatches(m Member, tc TriggerContext, token string, rng func() float64) bool {
	parsed, err := parseTriggerToken(token)
	if err != nil {
		return false
	}
	switch parsed.kind {
	case triggerAlways:
		return true
	case triggerKeyword:
		reply := strings.ToLower(tc.LatestReply)
		for _, kw := range parsed.keywords {
			if strings.Contains(reply, strings.ToLower(kw)) {
				return true
			}
		}
		return false
	case triggerTurn:
		var count int
		switch parsed.basis {
		case "universe":
			count = tc.Counts.Universe
		case "round":
			count = tc.Counts.Round
		case "any":
			count = tc.Counts.Any
		default:
			return false
		}
		return count > 0 && count%parsed.every == 0
	case triggerProbability:
		return rng() < parsed.chance
	case triggerToggle:
		return toggleActive(m, parsed.toggle, tc)
	case triggerLabel:
		return tc.Active[parsed.label]
	default:
		return false
	}
}

// memberFires evaluates normal/sticky-entry firing: direct explicit/member-id
// active selection wins, then any active declared toggle, then trigger tokens;
// a member with no triggers and no toggles fires every turn.
func memberFires(m Member, tc TriggerContext, rng func() float64) bool {
	if tc.Explicit[m.ID] || tc.Active[m.ID] {
		return true
	}
	if len(m.Triggers) == 0 && len(m.Toggles) == 0 {
		return true
	}
	for name := range m.Toggles {
		if toggleActive(m, name, tc) {
			return true
		}
	}
	for _, raw := range m.Triggers {
		token := strings.TrimSpace(raw)
		if triggerMatches(m, tc, token, rng) {
			return true
		}
	}
	return false
}

type turnCandidate struct {
	member Member
	rank   int
}

func shuffleCandidates(list []turnCandidate, rng func() float64) {
	for i := len(list) - 1; i > 0; i-- {
		f := rng()
		j := int(f * float64(i+1))
		if j < 0 {
			j = 0
		}
		if j > i {
			j = i
		}
		list[i], list[j] = list[j], list[i]
	}
}

func lessTurnCandidate(a, b turnCandidate) bool {
	if a.member.LastSpokeTurn != b.member.LastSpokeTurn {
		return a.member.LastSpokeTurn < b.member.LastSpokeTurn
	}
	return a.rank < b.rank
}

// SelectParty computes one turn's selection over the roster state without
// mutating p. It is pure and deterministic for a fixed context (including Seed
// or an injected Rand).
func SelectParty(p Party, tc TriggerContext) Selection {
	orderMode := normalizeOrderMode(p.Order)
	responseMode := normalizeResponseMode(p.ResponseMode)
	universeMode := normalizeUniverseReaction(p.UniverseReaction)

	rng := tc.Rand
	if rng == nil {
		seed := tc.Seed
		if seed == 0 {
			seed = 1
		}
		r := rand.New(rand.NewSource(seed))
		rng = r.Float64
	}

	sel := Selection{
		OrderMode:       orderMode,
		ResponseMode:    responseMode,
		UniverseMode:    universeMode,
		Members:         []Member{},
		Reacting:        []Member{},
		PresenceChanges: map[string]bool{},
		Skipped:         []string{},
	}

	for _, m := range p.Members {
		if tc.Unresolvable != nil && tc.Unresolvable[m.ID] {
			sel.Skipped = append(sel.Skipped, m.ID)
		}
	}

	triggered := make([]turnCandidate, 0, len(p.Members))
	for _, m := range p.Members {
		if !m.Enabled {
			continue
		}
		if tc.Unresolvable != nil && tc.Unresolvable[m.ID] {
			continue
		}
		sticky := m.TriggerMode == TriggerModeSticky
		selected := false
		entering := false
		if sticky && m.Present {
			// Sticky members already present speak every turn regardless of
			// triggers/toggles until OFFSTAGE, removal, or config change.
			selected = true
		} else if memberFires(m, tc, rng) {
			selected = true
			entering = sticky && !m.Present
		}
		if !selected {
			continue
		}
		if entering {
			sel.PresenceChanges[m.ID] = true
		}
		triggered = append(triggered, turnCandidate{member: m})
	}

	if orderMode == OrderRandom {
		shuffleCandidates(triggered, rng)
	}
	for i := range triggered {
		triggered[i].rank = i
	}

	ordered := make([]Member, len(triggered))
	for i := range triggered {
		ordered[i] = triggered[i].member
	}

	switch responseMode {
	case ResponseGrouped:
		sel.Grouped = true
		sel.Members = ordered
	case ResponseIndividualTurn:
		if len(triggered) > 0 {
			best := 0
			for i := 1; i < len(triggered); i++ {
				if lessTurnCandidate(triggered[i], triggered[best]) {
					best = i
				}
			}
			sel.Members = []Member{triggered[best].member}
		}
	default:
		sel.Members = ordered
	}

	switch universeMode {
	case UniverseReactionUser:
		sel.DeferredNotice = len(sel.Members) > 0
	case UniverseReactionGrouped, UniverseReactionIndividual:
		if len(sel.Members) > 0 {
			sel.Reacting = make([]Member, len(sel.Members))
			copy(sel.Reacting, sel.Members)
		}
	}
	return sel
}

// loadRoster reads the roster without mutating the database.
func (m *Manager) loadRoster(ctx context.Context, chatID string) (Party, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Party{}, err
	}
	defer sess.Release()
	var p Party
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		lp, lerr := m.loadPartyTx(ctx, tx)
		if lerr != nil {
			return lerr
		}
		p = lp.Party
		return nil
	})
	return p, err
}

// resolvable reports whether a member can speak: its character exists, or it
// has none but a name. It always holds without a character resolver.
func (m *Manager) resolvable(ctx context.Context, mem Member) (bool, error) {
	if m.hooks.ResolveCharacter == nil {
		return true, nil
	}
	charID := strings.TrimSpace(mem.CharacterID)
	if charID == "" {
		return strings.TrimSpace(mem.Name) != "", nil
	}
	if _, err := m.hooks.ResolveCharacter(ctx, charID); err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// SelectAsked selects the members the user asked to reply, in the given order.
// Triggers, enabled, presence, and the roster's order and response modes have no
// say; each member gets a call of its own and the universe does not react.
func (m *Manager) SelectAsked(ctx context.Context, chatID string, memberIDs []string) (Selection, error) {
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return Selection{}, err
	}
	sel := Selection{
		OrderMode:       OrderRoster,
		ResponseMode:    ResponseIndividual,
		UniverseMode:    UniverseReactionOff,
		Asked:           true,
		Members:         make([]Member, 0, len(memberIDs)),
		Reacting:        []Member{},
		PresenceChanges: map[string]bool{},
		Skipped:         []string{},
	}
	for _, id := range memberIDs {
		i := slices.IndexFunc(p.Members, func(mem Member) bool { return mem.ID == id })
		if i < 0 {
			return Selection{}, apperr.Validation("no such party member in this chat", "member_ids: "+id)
		}
		ok, err := m.resolvable(ctx, p.Members[i])
		if err != nil {
			return Selection{}, err
		}
		if !ok {
			return Selection{}, apperr.Validation("the party member has no character to play", "member_ids: "+id)
		}
		sel.Members = append(sel.Members, p.Members[i])
	}
	return sel, nil
}

// Select loads the roster read-only, marks members whose character reference
// cannot be resolved, and computes selection without mutating the database.
func (m *Manager) Select(ctx context.Context, chatID string, tc TriggerContext) (Selection, error) {
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return Selection{}, err
	}

	if m.hooks.ResolveCharacter != nil {
		unres := make(map[string]bool, len(tc.Unresolvable)+len(p.Members))
		for id, v := range tc.Unresolvable {
			unres[id] = v
		}
		for _, mem := range p.Members {
			ok, err := m.resolvable(ctx, mem)
			if err != nil {
				return Selection{}, err
			}
			if !ok {
				unres[mem.ID] = true
			}
		}
		tc.Unresolvable = unres
	} else if tc.Unresolvable != nil {
		unres := make(map[string]bool, len(tc.Unresolvable))
		for id, v := range tc.Unresolvable {
			unres[id] = v
		}
		tc.Unresolvable = unres
	}
	return SelectParty(p, tc), nil
}
