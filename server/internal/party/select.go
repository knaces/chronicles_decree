package party

import (
	"cmp"
	"context"
	"math/rand"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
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

func normalizeFallback(mode string) string {
	if strings.TrimSpace(mode) == FallbackLongestWaiting {
		return FallbackLongestWaiting
	}
	return FallbackNone
}

func normalizeResponseMode(mode string) string {
	switch strings.TrimSpace(mode) {
	case ResponseSequential:
		return ResponseSequential
	case ResponseGrouped:
		return ResponseGrouped
	default:
		return ResponseParallel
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

// byItself reports whether the member can reply without being asked: a trigger
// may bring it in, or it is on stage to stay. Muting is a matter of its own.
func (m Member) byItself() bool {
	return len(m.Triggers) > 0 || (m.TriggerMode == TriggerModeSticky && m.Present)
}

// loreEntry is the member as a transient lore entry: whether it speaks is
// decided anew every turn, by the search and the cooldown of the lorebook.
func (m Member) loreEntry(name string, keywords []string) lore.Entry {
	return lore.Entry{
		Ref: m.ID, Character: m.ID, Self: name, Enabled: true, Keywords: keywords, Fuzzy: m.Fuzzy, WordOrder: m.WordOrder,
		Scope: lore.Scope{Chat: true}, TurnType: lore.TurnAny, MatchTurns: max(m.MatchTurns, DefaultMatchTurns),
		Cooldown: m.Cooldown, Once: true,
	}
}

// triggerMatches evaluates one stored trigger token. A malformed one in
// stored data never fires.
func triggerMatches(m Member, tc TriggerContext, token string, rng func() float64) bool {
	parsed, err := parseTriggerToken(token)
	if err != nil {
		return false
	}
	switch parsed.kind {
	case triggerKeyword:
		return len(lore.Evaluate([]lore.Entry{m.loreEntry(tc.Names[m.ID], parsed.keywords)}, tc.Story, nil)) > 0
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
	default:
		return false
	}
}

// memberFires reports whether any trigger of the member fires. One in its
// cooldown stays out, and one without triggers never replies by itself.
func memberFires(m Member, tc TriggerContext, rng func() float64) bool {
	return !m.loreEntry("", nil).CoolingDown(tc.Story) && slices.ContainsFunc(m.Triggers, func(token string) bool {
		return triggerMatches(m, tc, token, rng)
	})
}

func shuffleMembers(list []Member, rng func() float64) {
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

// SelectParty computes one turn's selection over the roster state without
// mutating p. It is pure and deterministic for a fixed context (including Seed
// or an injected Rand).
func SelectParty(p Party, tc TriggerContext) Selection {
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

	selected := make([]Member, 0, len(p.Members))
	waiting := make([]Member, 0, len(p.Members)) // everyone who could reply
	for _, m := range p.Members {
		if !m.Enabled || !m.byItself() {
			continue
		}
		if tc.Unresolvable != nil && tc.Unresolvable[m.ID] {
			continue
		}
		waiting = append(waiting, m)
		sticky := m.TriggerMode == TriggerModeSticky
		// Sticky members already present speak every turn regardless of
		// triggers until OFFSTAGE, removal, or config change.
		if !(sticky && m.Present) {
			if !memberFires(m, tc, rng) {
				continue
			}
			if sticky {
				sel.PresenceChanges[m.ID] = true
			}
		}
		selected = append(selected, m)
	}

	if len(selected) == 0 && len(waiting) > 0 && normalizeFallback(p.Fallback) == FallbackLongestWaiting {
		// The first in the roster wins among members that never spoke.
		m := slices.MinFunc(waiting, func(a, b Member) int {
			return cmp.Compare(tc.LastSpoke[a.ID], tc.LastSpoke[b.ID])
		})
		// One reply: entering and leaving the scene belong to the triggers.
		m.TriggerMode = TriggerModeNormal
		selected = append(selected, m)
	}
	if normalizeOrderMode(p.Order) == OrderRandom {
		shuffleMembers(selected, rng)
	}
	sel.Members = selected
	sel.Grouped = responseMode == ResponseGrouped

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
// Triggers, enabled, presence, and the roster's order have no say; each member
// gets a call of its own, in turn when the party replies sequentially, and the
// universe does not react.
func (m *Manager) SelectAsked(ctx context.Context, chatID string, memberIDs []string) (Selection, error) {
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return Selection{}, err
	}
	mode := ResponseParallel
	if normalizeResponseMode(p.ResponseMode) == ResponseSequential {
		mode = ResponseSequential
	}
	sel := Selection{
		ResponseMode:    mode,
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

// InTurn marks an asked selection as picked by the turn order: a member who is
// off stage comes on with its reply.
func (s Selection) InTurn() Selection {
	s.TakesTurn = true
	for _, m := range s.Members {
		if m.TriggerMode == TriggerModeSticky && !m.Present {
			s.PresenceChanges[m.ID] = true
		}
	}
	return s
}

// Select loads the roster read-only, marks members whose character reference
// cannot be resolved, and computes selection without mutating the database.
func (m *Manager) Select(ctx context.Context, chatID string, tc TriggerContext) (Selection, error) {
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return Selection{}, err
	}

	tc.Names = make(map[string]string, len(p.Members))
	for _, mem := range p.Members {
		if tc.Names[mem.ID], err = m.resolvePromptName(ctx, mem.Name, mem.CharacterID); err != nil {
			return Selection{}, err
		}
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
