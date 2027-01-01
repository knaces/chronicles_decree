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
	"chronicles-decree/server/internal/storage"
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
	// SettingChatWaiting weighs waiting against everything else: 1 is normal.
	// More evens the turns out, less lets a lively exchange run longer.
	SettingChatWaiting = "party.chat.waiting"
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
	ReasonKeyword     = "keyword"
	ReasonTriggered   = "triggered"
)

// speaker is one member who may be picked.
type speaker struct {
	id, name string
	triggers []parsedTrigger
	cooldown int
	// entry searches a text the way the member was set up to.
	entry lore.Entry
	// stays is on stage to stay, away is off it until a trigger fires.
	stays, away bool
}

// speakerOf reads the member's triggers for the turn order. The own name is
// left out of the keywords, since being named has a weight of its own; byName
// remembers it for a member who is away.
func speakerOf(m Member, name string) speaker {
	sticky := m.TriggerMode == TriggerModeSticky
	s := speaker{id: m.ID, name: name, cooldown: m.Cooldown, entry: m.loreEntry(name, nil), stays: sticky && m.Present, away: sticky && !m.Present}
	for _, token := range m.Triggers {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			continue
		}
		if parsed.kind == triggerKeyword {
			all := len(parsed.keywords)
			parsed.keywords = slices.DeleteFunc(parsed.keywords, func(word string) bool {
				return word == OwnNameKeyword || strings.EqualFold(word, strings.TrimSpace(name))
			})
			parsed.byName = len(parsed.keywords) < all
		}
		s.triggers = append(s.triggers, parsed)
	}
	return s
}

// hearing is what a speaker's triggers made of the messages since its last turn.
type hearing struct {
	due              bool // by its cadence, or on stage to stay
	keywords, chance int  // messages with a keyword, and won rolls
	byName           bool // its own name is one of its keywords
}

func (h hearing) fired(named bool) bool {
	return h.due || h.keywords > 0 || h.chance > 0 || (h.byName && named)
}

// hear reads rows for the triggers of s, whose last turn was at message last.
// Every message since then counts, except those of the cooldown.
func (s speaker) hear(rows []chat.Row, last int) hearing {
	out := hearing{due: s.stays && len(rows) > last}
	from := last
	if last > 0 {
		from += s.cooldown
	}
	if from >= len(rows) {
		return out
	}
	listen := rows[max(from, len(rows)-listenLimit):]
	for _, trigger := range s.triggers {
		switch trigger.kind {
		case triggerTurn:
			out.due = out.due || len(rows)-last >= trigger.every
		case triggerKeyword:
			out.byName = out.byName || trigger.byName
			if len(trigger.keywords) == 0 {
				continue
			}
			entry := s.entry
			entry.Keywords = trigger.keywords
			for _, row := range listen {
				if saidIn(entry, row) {
					out.keywords++
				}
			}
		case triggerProbability:
			for _, row := range listen {
				if roll(row.ID, s.id+"\x00chance") < trigger.chance {
					out.chance++
				}
			}
		}
	}
	return out
}

// saidIn reports whether one message holds a keyword of entry.
func saidIn(entry lore.Entry, row chat.Row) bool {
	story := lore.Context{Chat: []lore.Turn{{Role: row.Role, Text: chat.StoryText(row)}}}
	return len(lore.Evaluate([]lore.Entry{entry}, story, nil)) > 0
}

// orderWeights are the settings of the turn order.
type orderWeights struct {
	waiting, mentions, variety float64
}

func orderWeightsOf(values map[string]any) orderWeights {
	w := orderWeights{waiting: 1, mentions: 1, variety: 0.5}
	for key, to := range map[string]*float64{SettingChatWaiting: &w.waiting, SettingChatMentions: &w.mentions, SettingChatVariety: &w.variety} {
		if v, ok := values[key].(float64); ok {
			*to = v
		}
	}
	return w
}

const (
	mentionWeight     = 1.0
	userMentionWeight = 3.0
	keywordWeight     = 1.0
	chanceWeight      = 1.0
	dueWeight         = 1.0
	// worldWeight is a world whose trigger fired: that of a member who is due,
	// and as much again.
	worldWeight  = 2.0
	worldWaitCap = 1.5
	// listenLimit is how many of the newest messages are searched for
	// triggers and names. Repeats
	// hardly add anything long before that.
	listenLimit = 200
)

// waited is the weight of so many rounds without a turn. It slows down, so
// that a talk in progress can go on, and has no limit, so that nobody is
// forgotten: after 1, 4 and 16 rounds it is 1, 2.8 and 8.
func (w orderWeights) waited(messages int, round float64) float64 {
	return w.waiting * math.Pow(float64(messages)/round, 0.75)
}

// repeated is the weight of something that happened count times: each repeat
// adds half of the one before, so any number stays below twice the first.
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

// part is one part of a weight and what it says about the member.
type part struct {
	weight float64
	reason string
}

// lineUp weighs who answers the newest of rows, the heaviest first. roster is
// every member who may speak; passed maps a member to the message it last had
// nothing to say to, which counts as its turn there. A weight is the sum of
// parts, each read from the messages since the member's last turn. All but
// waiting are limited, so in the end everyone gets a turn:
//
//   - waiting, in rounds, the time in which all others have a turn;
//   - its cadence: a member who is due weighs a little more;
//   - being named, by the user or, for less, by others;
//   - its keywords;
//   - chance: a little for everyone, and what its own probability won.
//
// Nothing here forces who is next. Whoever wrote last has nothing to add up
// and so comes last. Left out are those who passed on the newest message, those
// off stage whom no trigger called, and one who only chance speaks for when
// nobody else is there. world, when not nil, is the universe's own wish.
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
	for i := max(oldest, len(rows)-listenLimit); i <= newest; i++ {
		counts, named := byOthers, []bool(nil)
		if rows[i].Role == "user" {
			counts, named = byUser, namedByUser(chat.StoryText(rows[i]), names)
		} else {
			named = lore.NamesIn(chat.StoryText(rows[i]), names)
		}
		for k, s := range roster {
			if named[k] && i >= last[s.id] {
				counts[k]++
			}
		}
	}
	inLine := make([]int, 0, len(roster))
	ears := make([]hearing, len(roster))
	for i, s := range roster {
		ears[i] = s.hear(rows, last[s.id])
		if !s.away || ears[i].fired(byUser[i]+byOthers[i] > 0) {
			inLine = append(inLine, i)
		}
	}
	round := float64(max(1, len(inLine)-1))
	var line []Candidate
	reasons := false
	add := func(c Candidate, waiting, chance float64, parts ...part) {
		c.weight = waiting
		c.Reason = ReasonWaited
		for _, p := range parts {
			c.weight += p.weight
			if p.reason != "" && p.weight > 0 && (p.weight >= waiting || p.reason == ReasonTriggered) {
				c.Reason = p.reason
			}
		}
		reasons = reasons || c.weight > 0
		c.weight += chance
		line = append(line, c)
	}
	for _, i := range inLine {
		s := roster[i]
		if passed[s.id] == rows[newest].ID {
			continue
		}
		waited := len(rows) - last[s.id]
		due, chance := 0.0, 0.0
		if ears[i].due {
			due = dueWeight
		}
		if waited > 0 {
			chance = w.variety*roll(rows[newest].ID, s.id) + repeated(chanceWeight, ears[i].chance)
		}
		add(Candidate{MemberID: s.id, Waited: waited}, w.waited(waited, round), chance,
			part{weight: due},
			part{repeated(keywordWeight, ears[i].keywords), ReasonKeyword},
			part{w.mentions * repeated(mentionWeight, byOthers[i]), ReasonNamed},
			part{w.mentions * repeated(userMentionWeight, byUser[i]), ReasonNamedByUser})
	}
	if world != nil {
		add(*world, min(w.waiting*worldWaitCap, w.waited(world.Waited, round)), w.variety*roll(rows[newest].ID, WorldID), part{worldWeight, ReasonTriggered})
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
	listen := rows[min(len(rows), from+max(0, room-1)):]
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
			entry := Member{ID: WorldID, Fuzzy: true}.loreEntry("", parsed.keywords)
			return slices.ContainsFunc(listen, func(row chat.Row) bool { return saidIn(entry, row) })
		case triggerProbability:
			return slices.ContainsFunc(listen, func(row chat.Row) bool {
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

// Next picks who writes next in a party chat. A muted member, one without a
// character and one that nothing brings in are never picked, and nobody is while the party is off, which mutes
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
		if !on || !mem.Enabled || !mem.byItself() {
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
		roster = append(roster, speakerOf(mem, name))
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
// members, members nothing brings in and members whose character is not in
// characters. Who passed is only known to the client and has no part.
func (m *Manager) TurnOrder(ctx context.Context, tx storage.Tx, values map[string]any, rows []chat.Row, characters map[string]scroll.CharacterSheet) ([]string, error) {
	if !PartyEnabled(values) {
		return nil, nil
	}
	stored, err := m.loadPartyTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	var speakers []speaker
	owner := map[string]string{}
	for _, mem := range stored.Party.Members {
		_, known := characters[mem.CharacterID]
		if !mem.Enabled || !mem.byItself() || (!known && (mem.CharacterID != "" || mem.Name == "")) {
			continue
		}
		name, err := m.resolvePromptName(ctx, mem.Name, mem.CharacterID)
		if err != nil {
			return nil, err
		}
		speakers = append(speakers, speakerOf(mem, name))
		owner[mem.ID] = mem.CharacterID
	}
	var out []string
	for _, one := range lineUp(rows, speakers, nil, orderWeightsOf(values), nil) {
		if id := owner[one.MemberID]; id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out, nil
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
