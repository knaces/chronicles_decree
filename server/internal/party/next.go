package party

import (
	"cmp"
	"context"
	"hash/fnv"
	"math"
	"math/rand"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
)

// Settings of a party chat (chat.TypeParty). The windows that show the chat
// run it, so the server only keeps these.
const (
	// SettingChatReadingSpeed is the words a minute the break after a reply
	// gives to read it; 0 is no break.
	SettingChatReadingSpeed = "party.chat.reading_speed"
	// SettingChatWaitForMe lets one member reply, then waits for the user.
	SettingChatWaitForMe = "party.chat.wait_for_me"
	// SettingChatReplyLimit is how many replies follow the user at most.
	SettingChatReplyLimit = "party.chat.reply_limit"
	// SettingChatCutOnPause has Pause stop the reply being written.
	SettingChatCutOnPause = "party.chat.cut_on_pause"
	// SettingChatMentions weighs being named against waiting: 1 is normal, 0
	// ignores names.
	SettingChatMentions = "party.chat.mentions"
	// SettingChatVariety is the most that chance adds to a member's weight, in
	// rounds of waiting: 0 is none.
	SettingChatVariety = "party.chat.variety"
	// SettingChatWorld lets the universe take turns of its own.
	SettingChatWorld = "party.chat.world"
	// SettingChatWorldTriggers says when: trigger tokens of a member, of the
	// kinds keyword, turn (every so many messages, or with the basis party so
	// many rounds of the party) and probability (rolled once per message).
	// Unset is once per round.
	SettingChatWorldTriggers = "party.chat.world_triggers"
)

// WorldID stands for the universe where a party chat names who writes next.
const WorldID = "world"

// defaultWorldTrigger follows the size of the party.
const defaultWorldTrigger = "turn:party:1"

// NextSpeaker is who writes next in a party chat. MemberID is empty when
// nobody has anything to add to the newest message, and WorldID for the
// universe. Line is everyone who could write, the likeliest first.
type NextSpeaker struct {
	AfterRowID string
	MemberID   string
	Name       string
	Line       []Candidate
}

// Candidate is one who could write next and what speaks most for it.
type Candidate struct {
	MemberID string
	Reason   string
	// Waited is how many messages came since its last turn.
	Waited int

	weight float64
}

// Values of Candidate.Reason.
const (
	ReasonWaited      = "waited"
	ReasonNamed       = "named"
	ReasonNamedByUser = "named_by_user"
	ReasonTriggered   = "triggered"
)

// speaker is one member who may be picked.
type speaker struct {
	id, name string
}

// orderWeights are the settings of the turn order.
type orderWeights struct {
	mentions, variety float64
}

func orderWeightsOf(values map[string]any) orderWeights {
	w := orderWeights{mentions: 1, variety: 0.5}
	if v, ok := values[SettingChatMentions].(float64); ok {
		w.mentions = v
	}
	if v, ok := values[SettingChatVariety].(float64); ok {
		w.variety = v
	}
	return w
}

const (
	mentionWeight     = 1.0
	userMentionWeight = 3.0
	triggerWeight     = 1.0
	worldWaitCap      = 1.5
)

// repeated is the weight of being named count times: each repeat adds half of
// the one before, so any number stays below twice the first.
func repeated(first float64, count int) float64 {
	return first * (2 - math.Pow(2, 1-float64(count)))
}

// roll is a number from 0 to 1 that stays the same for the same message, so a
// reload or a second look does not change who is next.
func roll(rowID, id string) float64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(rowID + "\x00" + id))
	return rand.New(rand.NewSource(int64(h.Sum64()))).Float64()
}

// lineUp weighs who answers the newest of rows, the heaviest first. roster is
// every member who may speak; passed maps a member to the message it last had
// nothing to say to, which counts as its turn there. The unit is one round, the
// time in which all others have a turn. A weight is the sum of
//
//   - waiting: the messages since its last turn. It has no limit and the rest
//     has, so in the end everyone gets a turn;
//   - being named since then, by the user or, for less, by others;
//   - chance.
//
// Whoever wrote last has waited for nothing and so comes last. Left out are
// those who passed on the newest message, and one who only chance speaks for
// when nobody else is there. world, when not nil, is the universe's own wish.
func lineUp(rows []chat.Row, roster []speaker, passed map[string]string, w orderWeights, world *Candidate) []Candidate {
	if len(rows) == 0 {
		return nil
	}
	newest := len(rows) - 1
	at := make(map[string]int, len(rows))
	last := make(map[string]int, len(roster)) // member -> messages up to its last turn
	for i, row := range rows {
		at[row.ID] = i
		if row.MemberID != "" && row.Role != "user" && row.Origin != "universe" {
			last[row.MemberID] = i + 1
		}
	}
	for id, rowID := range passed {
		if i, ok := at[rowID]; ok {
			last[id] = max(last[id], i+1)
		}
	}
	names := make([]string, len(roster))
	oldest := len(rows)
	for i, s := range roster {
		names[i] = s.name
		oldest = min(oldest, last[s.id])
	}
	byUser, byOthers := make([]int, len(roster)), make([]int, len(roster))
	for i := oldest; i <= newest; i++ {
		counts, named := byOthers, []bool(nil)
		if rows[i].Role == "user" {
			counts, named = byUser, namedByUser(rows[i].Text, names)
		} else {
			named = lore.NamesIn(rows[i].Text, names)
		}
		for k, s := range roster {
			if named[k] && i >= last[s.id] {
				counts[k]++
			}
		}
	}
	round := float64(max(1, len(roster)-1))
	var line []Candidate
	reasons := false
	add := func(c Candidate, waiting, named, user, trigger float64) {
		c.weight = waiting + named + user + trigger
		reasons = reasons || c.weight > 0
		c.Reason = ReasonWaited
		for _, r := range []struct {
			weight float64
			reason string
		}{{named, ReasonNamed}, {trigger, ReasonTriggered}, {user, ReasonNamedByUser}} {
			if r.weight > 0 && (r.weight >= waiting || r.reason == ReasonTriggered) {
				c.Reason = r.reason
			}
		}
		c.weight += w.variety * roll(rows[newest].ID, c.MemberID)
		line = append(line, c)
	}
	for i, s := range roster {
		if passed[s.id] == rows[newest].ID {
			continue
		}
		waited := len(rows) - last[s.id]
		add(Candidate{MemberID: s.id, Waited: waited}, float64(waited)/round,
			w.mentions*repeated(mentionWeight, byOthers[i]), w.mentions*repeated(userMentionWeight, byUser[i]), 0)
	}
	if world != nil {
		add(*world, min(worldWaitCap, float64(world.Waited)/round), 0, 0, triggerWeight)
	}
	if !reasons {
		return nil
	}
	slices.SortStableFunc(line, func(a, b Candidate) int { return cmp.Compare(b.weight, a.weight) })
	return line
}

// worldWish is the universe as a candidate once one of its triggers fired
// since its last turn, else nil. A round is as many messages as members can
// speak, at least two. A keyword or chance waits for a round after its turn, so
// it cannot crowd them out; a number of messages counts as it was set.
func worldWish(rows []chat.Row, members int, passed map[string]string, triggers []string) *Candidate {
	round := max(2, members)
	from, room := 0, 0
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].Origin == "universe" || rows[i].ID == passed[WorldID] {
			from, room = i+1, round
			break
		}
	}
	since := len(rows) - from
	if since < 1 {
		return nil
	}
	// The message that ends the room is the first that can trigger.
	heard := rows[min(len(rows), from+max(0, room-1)):]
	fires := func(token string) bool {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			return false
		}
		switch parsed.kind {
		case triggerTurn:
			if parsed.basis == basisParty {
				return since/round >= parsed.every
			}
			return since >= parsed.every
		case triggerKeyword:
			entry := []lore.Entry{Member{ID: WorldID, Fuzzy: true}.loreEntry("", parsed.keywords)}
			return slices.ContainsFunc(heard, func(row chat.Row) bool {
				story := lore.Context{Chat: []lore.Turn{{Role: row.Role, Text: row.Text}}}
				return len(lore.Evaluate(entry, story, nil)) > 0
			})
		case triggerProbability:
			return slices.ContainsFunc(heard, func(row chat.Row) bool {
				return roll(row.ID, token) < parsed.chance
			})
		}
		return false
	}
	if !slices.ContainsFunc(triggers, fires) {
		return nil
	}
	return &Candidate{MemberID: WorldID, Waited: since}
}

func worldTriggers(values map[string]any) []string {
	if on, _ := values[SettingChatWorld].(bool); !on {
		return nil
	}
	if triggers := settingStrings(values[SettingChatWorldTriggers]); triggers != nil {
		return triggers
	}
	return []string{defaultWorldTrigger}
}

// settingStrings reads a string list as parsed or as decoded from storage.
func settingStrings(value any) []string {
	switch list := value.(type) {
	case []string:
		return list
	case []any:
		out := make([]string, 0, len(list))
		for _, item := range list {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}

// namedByUser is lore.NamesIn for what the user typed, who may not bother with
// capitals: when no name matches as written, letter case is ignored.
func namedByUser(text string, names []string) []bool {
	found := lore.NamesIn(text, names)
	if slices.Contains(found, true) {
		return found
	}
	upper := make([]string, len(names))
	for i, name := range names {
		upper[i] = strings.ToUpper(name)
	}
	return lore.NamesIn(strings.ToUpper(text), upper)
}

// Next picks who writes next in a party chat. A muted member and one without a
// character are never picked, and nobody is while the party is off, which mutes
// everyone; values are the chat's settings. It writes nothing.
func (m *Manager) Next(ctx context.Context, chatID string, values map[string]any, rows []chat.Row, passed map[string]string) (NextSpeaker, error) {
	if len(rows) == 0 {
		return NextSpeaker{}, apperr.New(apperr.CodeGenerateRequired, "there is nothing to reply to yet", nil)
	}
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return NextSpeaker{}, err
	}
	var roster []speaker
	on := PartyEnabled(values)
	for _, mem := range p.Members {
		if !on || !mem.Enabled {
			continue
		}
		ok, err := m.resolvable(ctx, mem)
		if err != nil {
			return NextSpeaker{}, err
		}
		if !ok {
			continue
		}
		name, err := m.resolvePromptName(ctx, mem.Name, mem.CharacterID)
		if err != nil {
			return NextSpeaker{}, err
		}
		roster = append(roster, speaker{id: mem.ID, name: name})
	}
	out := NextSpeaker{AfterRowID: rows[len(rows)-1].ID}
	if len(roster) == 0 {
		return out, nil
	}
	world := worldWish(rows, len(roster), passed, worldTriggers(values))
	out.Line = lineUp(rows, roster, passed, orderWeightsOf(values), world)
	if len(out.Line) == 0 {
		return out, nil
	}
	out.MemberID = out.Line[0].MemberID
	for _, s := range roster {
		if s.id == out.MemberID {
			out.Name = s.name
		}
	}
	return out, nil
}

// TurnOrder lists the characters of a party chat by the weight Next gives them,
// the heaviest first. Those who take no turns are not in it: the user's, muted
// members and members whose character is not in characters. Who passed is only
// known to the client and has no part.
func TurnOrder(values map[string]any, rows []chat.Row, roster scroll.PartyRoster, characters map[string]scroll.CharacterSheet) []string {
	if !PartyEnabled(values) {
		return nil
	}
	var speakers []speaker
	owner := map[string]string{}
	for _, mem := range roster.Members {
		_, known := characters[mem.CharacterID]
		if mem.IsUser || !mem.Enabled || (!known && (mem.CharacterID != "" || mem.Name == "")) {
			continue
		}
		speakers = append(speakers, speaker{id: mem.ID, name: mem.Name})
		owner[mem.ID] = mem.CharacterID
	}
	var out []string
	for _, one := range lineUp(rows, speakers, nil, orderWeightsOf(values), nil) {
		if id := owner[one.MemberID]; id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// SelectWorld is the selection of one turn of the universe in a party chat. It
// names every member, since the universe must not write for any of them.
func (m *Manager) SelectWorld(ctx context.Context, chatID string) (Selection, error) {
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return Selection{}, err
	}
	if len(p.Members) == 0 {
		return Selection{}, apperr.Validation("the party has no members", "world")
	}
	return Selection{
		ResponseMode: ResponseParallel, UniverseMode: UniverseReactionGrouped,
		Reacting: p.Members, PresenceChanges: map[string]bool{},
	}, nil
}
