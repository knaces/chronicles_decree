package scroll

import (
	"slices"
	"strings"

	"chronicles-decree/server/internal/macros"
)

// ExampleMode says how long the example messages of the universe and of party
// members stay in the prompt.
type ExampleMode string

const (
	// ExampleOnce shows an example before the first reply of its speaker. It
	// leaves with the turns around it.
	ExampleOnce ExampleMode = "once"
	// ExampleAlways keeps one copy among the whole turns.
	ExampleAlways ExampleMode = "always"
	// ExamplePeriodic is ExampleOnce with a reminder after a long stretch.
	ExamplePeriodic ExampleMode = "periodic"
)

// ValidExampleMode reports whether mode is one a chat can hold.
func ValidExampleMode(mode string) bool {
	return slices.Contains([]ExampleMode{ExampleOnce, ExampleAlways, ExamplePeriodic}, ExampleMode(mode))
}

// ExampleSettings are the chat's choice; an empty mode is ExampleOnce.
type ExampleSettings struct {
	Mode ExampleMode `json:"mode,omitempty"`
	// Turns is how many turns ExamplePeriodic lets pass between two copies; 0
	// waits until one whole context size of story has passed.
	Turns int `json:"turns,omitempty"`
}

// styleExample is the example of one speaker; the member is empty for the
// universe.
type styleExample struct {
	member string
	block  Block
}

// exampleMark places an example before the row with this index.
type exampleMark struct {
	at     int
	member string
	block  Block
}

// examplePlan is where the examples of one pull belong. It follows from the
// rows alone, so every call of the chat, a second try, and a prompt built after
// a restart agree on it.
type examplePlan struct {
	examples []styleExample
	marks    []exampleMark // ascending; those past end stand inside the main message
	end      int           // how many rows the history has
	next     []exampleMark // for the reply this call writes, after the main message
}

// styleExamples lists the examples a call can show. A call with a prompt of its
// own gets only those of the speakers it writes for.
func styleExamples(snap Snapshot, profile ProfileKind) []styleExample {
	if !profileIncludesLore(profile) {
		return nil
	}
	own := !profileIncludesStaticPrefix(profile)
	var out []styleExample
	add := func(member, name, text, manner string) {
		if text = strings.TrimSpace(macros.ExpandSelf(text, name)); text == "" {
			return
		}
		out = append(out, styleExample{member, Block{
			Section: SectionVolatile, Source: SourceCardExample, Name: "example", Role: "system",
			Text: "[Style example, not part of the story: " + manner + ". Nothing in it has happened.]\n\n" + text + "\n\n[End of the style example.]",
		}})
	}
	if snap.Card != nil && !(own && writesMembers(profile)) {
		add("", cardSelf(snap), snap.Card.Example, "how the narration reads")
	}
	if own && !writesMembers(profile) {
		return out
	}
	for _, member := range snap.Party.Members {
		sheet, ok := snap.Characters[member.CharacterID]
		if !ok || member.IsUser || (own && !slices.Contains(snap.PartyPrompts.Speakers, member.ID)) {
			continue
		}
		name := partyMemberName(snap, member)
		if name == "" {
			name = strings.TrimSpace(sheet.Name)
		}
		add(member.ID, name, sheet.Example, "how "+name+" speaks and acts")
	}
	return out
}

func writesMembers(profile ProfileKind) bool {
	profile = profile.Normalized()
	return profile == ProfilePartyPiggyback || profile == ProfilePartyShort
}

// planExamples works out where the examples belong. The universe's stands at
// the beginning of the chat, a member's before its first reply. A speaker that
// was silent for a whole context size of story has nothing of its own left in
// the prompt, so its example comes again; ExamplePeriodic also repeats it.
func planExamples(snap Snapshot, profile ProfileKind, grouping Grouping, mcw int, main ResolvedMain, count func(string) int) examplePlan {
	plan := examplePlan{examples: styleExamples(snap, profile), end: len(main.History)}
	if len(plan.examples) == 0 {
		return plan
	}
	rows, end := snap.Rows, plan.end
	settings := snap.Scroll.Examples
	everyRow := NormalizedGrouping(grouping) == GroupingMessages
	// Story bytes and turns before each row.
	size, turns := make([]int, len(rows)+1), make([]int, len(rows)+1)
	for i, row := range rows {
		turns[i+1] = turns[i]
		if everyRow || isUserRow(row) || isGreetingRow(row) {
			turns[i+1]++
		}
		size[i+1] = size[i] + len(row.Text)
	}
	// fillsContext reports whether the rows between two places hold a whole
	// context size of story. Counting every row of a long chat takes as long as
	// the rest of the prompt, and a token is never shorter than a byte, so the
	// usual short stretch is told by its length alone.
	counted := make([]int, len(rows))
	fillsContext := func(from, to int) bool {
		if size[to]-size[from] < mcw {
			return false
		}
		total := 0
		for i := from; i < to && total < mcw; i++ {
			if counted[i] == 0 {
				counted[i] = countText(count, rows[i].Text)
			}
			total += counted[i]
		}
		return total >= mcw
	}
	inMain := map[string]bool{}
	for _, b := range main.Blocks {
		inMain[b.TurnID] = b.TurnID != "" && profileMainInHistory(profile)
	}
	for _, ex := range plan.examples {
		last, spoke := -1, -1 // where the example stood and its speaker replied
		due := func(at int) bool {
			defer func() { spoke = at }()
			switch {
			case last < 0:
			case settings.Mode == ExampleAlways:
				return false
			case fillsContext(spoke, at):
			case settings.Mode != ExamplePeriodic:
				return false
			case settings.Turns > 0:
				if turns[at]-turns[last] < settings.Turns {
					return false
				}
			case !fillsContext(last, at):
				return false
			}
			last = at
			return true
		}
		mark := func(at int) {
			if due(at) {
				plan.marks = append(plan.marks, exampleMark{at, ex.member, ex.block})
			}
		}
		if ex.member == "" {
			mark(0)
		}
		for i, row := range rows {
			if isUserRow(row) || isGreetingRow(row) || strings.EqualFold(row.Role, "system") || speakerOf(row) != ex.member {
				continue
			}
			at := i
			// The story's reply was written with the user's message last, after
			// everything else, so its example stands before that message.
			if ex.member == "" && !everyRow && i > 0 && isUserRow(rows[i-1]) {
				at--
			}
			if at <= end || inMain[row.ID] {
				mark(at)
			}
		}
		if !writesNext(snap, profile, ex.member) {
			continue
		}
		if !profileMainInHistory(profile) {
			mark(end)
		} else if due(len(rows)) {
			plan.next = append(plan.next, exampleMark{len(rows), ex.member, ex.block})
		}
	}
	slices.SortStableFunc(plan.marks, func(a, b exampleMark) int { return a.at - b.at })
	return plan
}

func speakerOf(row Row) string {
	if member := strings.TrimSpace(row.Member); member != "0" {
		return member
	}
	return ""
}

// writesNext reports whether the call writes the next reply of the speaker.
func writesNext(snap Snapshot, profile ProfileKind, member string) bool {
	if profile.Normalized() == ProfileDraft || writesMembers(profile) != (member != "") {
		return false
	}
	return member == "" || slices.Contains(snap.PartyPrompts.Speakers, member)
}

// addToMain puts the examples of replies that are part of the main message
// before them, and those of the coming reply after it.
func (p examplePlan) addToMain(main *ResolvedMain, rows []Row, count func(string) int) {
	var out []Block
	add := func(b Block) {
		b.Tokens = countText(count, b.Text)
		main.CT += b.Tokens
		out = append(out, b)
	}
	for _, block := range main.Blocks {
		if i := rowIndexByID(rows, block.TurnID); i >= 0 {
			for _, m := range p.marks {
				if m.at == i && i > p.end {
					add(m.block)
				}
			}
		}
		out = append(out, block)
	}
	for _, m := range p.next {
		add(m.block)
	}
	main.Blocks = out
}

// exampleSpot names a mark by its speaker and the row it stands before.
type exampleSpot struct{ member, row string }

func spotOf(m exampleMark, rows []Row) exampleSpot {
	spot := exampleSpot{member: m.member}
	if m.at < len(rows) {
		spot.row = rows[m.at].ID
	}
	return spot
}

// superseded are the places a rebuild leaves empty, because their speaker's
// example stands again further on.
func (p examplePlan) superseded(rows []Row) map[exampleSpot]bool {
	newest := map[string]int{}
	for _, m := range slices.Concat(p.marks, p.next) {
		newest[m.member] = max(newest[m.member], m.at)
	}
	out := map[exampleSpot]bool{}
	for _, m := range p.marks {
		if m.at < newest[m.member] {
			out[spotOf(m, rows)] = true
		}
	}
	return out
}

func (p examplePlan) without(gone map[exampleSpot]bool, rows []Row) examplePlan {
	if len(gone) > 0 {
		p.marks = slices.DeleteFunc(slices.Clone(p.marks), func(m exampleMark) bool { return gone[spotOf(m, rows)] })
	}
	return p
}

// before returns the examples that stand before the row with this index.
func (p examplePlan) before(at int, count func(string) int) []Block {
	var out []Block
	for _, m := range p.marks {
		if m.at == at {
			b := m.block
			b.Tokens = countText(count, b.Text)
			out = append(out, b)
		}
	}
	return out
}

// after returns the examples of the rows from this index to the end of the
// history. The last ones close it, right before the main message.
func (p examplePlan) after(at int, count func(string) int) []Block {
	var out []Block
	for _, m := range p.marks {
		if m.at >= at && m.at <= p.end {
			b := m.block
			b.Tokens = countText(count, b.Text)
			out = append(out, b)
		}
	}
	return out
}

// inScroll adds the examples to the history a rebuild placed: the newest copy
// of each speaker, while the row it stands before is sent whole. ExampleAlways
// moves one whose row is not to the first turn that is. start is the index of
// the first row after these blocks.
func (p examplePlan) inScroll(blocks []Block, mode ExampleMode, start int, rows []Row, count func(string) int) []Block {
	whole := func(b Block) bool { return b.Source == SourceChatTurn && !b.Compressed }
	first := slices.IndexFunc(blocks, whole)
	if first < 0 {
		first = len(blocks)
	}
	at := make(map[int][]Block)
	for _, ex := range p.examples {
		newest := -1
		for _, m := range p.marks {
			if m.member == ex.member {
				newest = m.at
			}
		}
		if newest < 0 || newest >= start {
			continue
		}
		i := slices.IndexFunc(blocks, func(b Block) bool { return whole(b) && b.TurnID == rows[newest].ID })
		if i < 0 {
			if mode != ExampleAlways {
				continue
			}
			i = first
		}
		b := ex.block
		b.Section, b.Tokens = SectionScroll, countText(count, b.Text)
		at[i] = append(at[i], b)
	}
	if len(at) == 0 {
		return blocks
	}
	out := make([]Block, 0, len(blocks)+len(p.examples))
	for i, b := range blocks {
		out = append(append(out, at[i]...), b)
	}
	return append(out, at[len(blocks)]...)
}

func exampleTokens(blocks []Block) int {
	total := 0
	for _, b := range blocks {
		if b.Source == SourceCardExample {
			total += b.Tokens
		}
	}
	return total
}

func sameExamples(a, b []styleExample) bool {
	return slices.EqualFunc(a, b, func(a, b styleExample) bool { return a.member == b.member && a.block.Text == b.block.Text })
}

func exampleBlocks(examples []styleExample) []Block {
	out := make([]Block, len(examples))
	for i, ex := range examples {
		out[i] = ex.block
	}
	return out
}
