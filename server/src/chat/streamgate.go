package chat

import (
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/src/regex"
)

// Stream gate: withhold text that may be a registered reply block or a
// boundary-captured rule span while the reply streams. It only affects
// display; the final pass is authoritative. One gate is created per stream
// call, so concurrent or out-of-order generations never share a buffer.
const (
	streamPrefixHold   = 400 * time.Millisecond
	streamBlockHold    = 3 * time.Second
	streamMaxBlockSize = 8192
	streamTailRunes    = 128
)

// gateSink emits visible text and retractions for one stream only.
type gateSink interface {
	Emit(text string) error
	Retract(chars int) error
}

type gateTag struct {
	open  string // lower-case "<tag>"
	close string // lower-case "</tag>"
}

type gateRule struct {
	gate regex.ResponseGate
	done bool
}

// streamGate withholds candidate block text. Fields are unexported so tests in
// this package can tune the limits/clock.
type streamGate struct {
	sink  gateSink
	tags  []gateTag
	rules []gateRule

	pending   []rune
	tail      []rune
	inBlock   bool
	activeTag int
	activeRul int
	blockBody int
	holdSince time.Time

	now        func() time.Time
	prefixHold time.Duration
	blockHold  time.Duration
	maxBlock   int
	tailLimit  int
}

func newStreamGate(sink gateSink, tags []string, rules []regex.ResponseGate) *streamGate {
	g := &streamGate{
		sink:       sink,
		activeTag:  -1,
		activeRul:  -1,
		now:        time.Now,
		prefixHold: streamPrefixHold,
		blockHold:  streamBlockHold,
		maxBlock:   streamMaxBlockSize,
		tailLimit:  streamTailRunes,
	}
	for _, tag := range tags {
		tag = strings.ToLower(strings.TrimSpace(tag))
		if tag == "" {
			continue
		}
		g.tags = append(g.tags, gateTag{open: "<" + tag + ">", close: "</" + tag + ">"})
	}
	for _, rule := range rules {
		g.rules = append(g.rules, gateRule{gate: rule})
	}
	return g
}

// Write feeds one provider delta and flushes anything that cannot be a block.
func (g *streamGate) Write(delta string) error {
	if g == nil || delta == "" {
		return nil
	}
	g.pending = append(g.pending, []rune(delta)...)
	for steps := 0; ; steps++ {
		if steps > 1000 {
			return fmt.Errorf("stream gate: no progress (pending=%d block=%v)", len(g.pending), g.inBlock)
		}
		if g.inBlock {
			closed, err := g.closeBlock()
			if err != nil {
				return err
			}
			if closed {
				continue
			}
			if len(g.pending) > g.maxBlock || g.heldTooLong(g.blockHold) {
				if err := g.release(); err != nil {
					return err
				}
				continue
			}
			return nil
		}

		if rebased, err := g.rebaseStart(); err != nil {
			return err
		} else if rebased {
			continue
		}

		idx, body, tagIndex, ruleIndex := g.findStart()
		if idx >= 0 {
			if idx > 0 {
				if err := g.emit(g.pending[:idx]); err != nil {
					return err
				}
				g.pending = append([]rune(nil), g.pending[idx:]...)
				body -= idx
			}
			g.inBlock = true
			g.activeTag = tagIndex
			g.activeRul = ruleIndex
			g.blockBody = body
			g.holdSince = g.now()
			continue
		}

		partial := g.partialIndex()
		if partial >= 0 {
			if partial > 0 {
				if err := g.emit(g.pending[:partial]); err != nil {
					return err
				}
				g.pending = append([]rune(nil), g.pending[partial:]...)
			}
			if g.holdSince.IsZero() {
				g.holdSince = g.now()
			}
			if g.heldTooLong(g.prefixHold) {
				if err := g.emit(g.pending); err != nil {
					return err
				}
				g.pending = g.pending[:0]
				g.holdSince = time.Time{}
			}
			return nil
		}

		if err := g.emit(g.pending); err != nil {
			return err
		}
		g.pending = g.pending[:0]
		g.holdSince = time.Time{}
		return nil
	}
}

// Close flushes anything left (a partial prefix or an unterminated block).
func (g *streamGate) Close() error {
	if g == nil || len(g.pending) == 0 {
		return nil
	}
	return g.release()
}

func (g *streamGate) heldTooLong(limit time.Duration) bool {
	if g.holdSince.IsZero() {
		return false
	}
	return g.now().Sub(g.holdSince) >= limit
}

// findStart returns the earliest full start: its index, the body offset just
// after the start, and which tag/rule matched (-1 for the other).
func (g *streamGate) findStart() (int, int, int, int) {
	lower := strings.ToLower(string(g.pending))
	best, body, tagIndex, ruleIndex := -1, 0, -1, -1
	for i, tag := range g.tags {
		if at := strings.Index(lower, tag.open); at >= 0 && (best < 0 || at < best) {
			best, body, tagIndex, ruleIndex = at, at+len(tag.open), i, -1
		}
	}
	text := string(g.pending)
	for i := range g.rules {
		rule := &g.rules[i]
		if rule.done {
			continue
		}
		loc := rule.gate.Begin.FindStringIndex(text)
		if loc == nil {
			continue
		}
		if best < 0 || loc[0] < best {
			best, body, tagIndex, ruleIndex = loc[0], loc[1], -1, i
		}
	}
	return best, body, tagIndex, ruleIndex
}

// rebaseStart searches tail+pending for a start that was only partially
// emitted (its end extends into the pending text) and retracts the overlap. A
// start fully inside the tail is already-emitted prose (or a processed span),
// not a leak, so it is ignored.
func (g *streamGate) rebaseStart() (bool, error) {
	if len(g.tail) == 0 {
		return false, nil
	}
	combined := append(append([]rune(nil), g.tail...), g.pending...)
	text := string(combined)
	best, bestEnd := -1, 0
	lower := strings.ToLower(text)
	for _, tag := range g.tags {
		if at := strings.Index(lower, tag.open); at >= 0 && (best < 0 || at < best) {
			best, bestEnd = at, at+len(tag.open)
		}
	}
	for i := range g.rules {
		if g.rules[i].done {
			continue
		}
		if loc := g.rules[i].gate.Begin.FindStringIndex(text); loc != nil && (best < 0 || loc[0] < best) {
			best, bestEnd = loc[0], loc[1]
		}
	}
	if best < 0 || best >= len(g.tail) || bestEnd <= len(g.tail) {
		return false, nil
	}
	drop := len(g.tail) - best
	if drop > 0 {
		if err := g.sink.Retract(drop); err != nil {
			return false, err
		}
		g.tail = append([]rune(nil), g.tail[:best]...)
	}
	g.pending = combined[best:]
	return true, nil
}

// partialIndex finds the earliest tail position that could still become a
// registered tag or a boundary start literal.
func (g *streamGate) partialIndex() int {
	lower := strings.ToLower(string(g.pending))
	best := -1
	consider := func(pos int) {
		if pos >= 0 && (best < 0 || pos < best) {
			best = pos
		}
	}
	for _, tag := range g.tags {
		for i := strings.Index(lower, "<"); i >= 0; {
			if strings.HasPrefix(tag.open, lower[i:]) {
				consider(i)
				break
			}
			next := strings.Index(lower[i+1:], "<")
			if next < 0 {
				break
			}
			i += 1 + next
		}
	}
	for i := range g.rules {
		if g.rules[i].done {
			continue
		}
		prefix, _ := g.rules[i].gate.Begin.LiteralPrefix()
		if prefix == "" {
			continue
		}
		if at := strings.LastIndex(lower, strings.ToLower(prefix)); at >= 0 {
			consider(at)
		}
	}
	return best
}

// closeBlock finds the active block's end and processes its span.
func (g *streamGate) closeBlock() (bool, error) {
	lower := strings.ToLower(string(g.pending))
	if g.activeTag >= 0 {
		tag := g.tags[g.activeTag]
		if at := strings.Index(lower[g.blockBody:], tag.close); at >= 0 {
			end := g.blockBody + at + len(tag.close)
			g.pending = append([]rune(nil), g.pending[end:]...)
			g.resetBlock()
			return true, nil
		}
		return false, nil
	}
	if g.activeRul < 0 {
		g.resetBlock()
		return true, nil
	}
	rule := &g.rules[g.activeRul]
	text := string(g.pending[g.blockBody:])
	loc := rule.gate.End.FindStringIndex(text)
	if loc == nil {
		return false, nil
	}
	end := g.blockBody + loc[1]
	span := string(g.pending[:end])
	out, matched := rule.gate.ReplaceSpan(span)
	if matched {
		if err := g.emitString(out); err != nil {
			return false, err
		}
		if rule.gate.CaptureOnce {
			rule.done = true
		}
	} else if err := g.emitString(span); err != nil {
		return false, err
	}
	g.pending = append([]rune(nil), g.pending[end:]...)
	g.resetBlock()
	return true, nil
}

// release flushes the held text as visible and abandons the current block.
func (g *streamGate) release() error {
	if g.activeRul >= 0 {
		g.rules[g.activeRul].done = true
	}
	if err := g.emit(g.pending); err != nil {
		return err
	}
	g.pending = g.pending[:0]
	g.tail = g.tail[:0]
	g.resetBlock()
	return nil
}

func (g *streamGate) resetBlock() {
	g.inBlock = false
	g.activeTag = -1
	g.activeRul = -1
	g.blockBody = 0
	g.holdSince = time.Time{}
}

func (g *streamGate) emit(text []rune) error {
	if len(text) == 0 {
		return nil
	}
	g.remember(text)
	return g.sink.Emit(string(text))
}

func (g *streamGate) emitString(text string) error {
	return g.emit([]rune(text))
}

// replyGateSink emits visible text/retractions for one stream only, so
// concurrent or out-of-order generations never trim each other's buffer.
type replyGateSink struct {
	emit   func(ReplyEvent) error
	member int64
	party  bool
}

func (s replyGateSink) Emit(text string) error {
	kind := ReplyEventDelta
	if s.party {
		kind = ReplyEventPartyDelta
	}
	return s.emit(ReplyEvent{Kind: kind, Text: text, Member: s.member})
}

func (s replyGateSink) Retract(chars int) error {
	kind := ReplyEventRetract
	if s.party {
		kind = ReplyEventPartyRetract
	}
	return s.emit(ReplyEvent{Kind: kind, Chars: chars, Member: s.member})
}

// remember keeps the last emitted runes so a late-completing start can be
// retracted from the correct stream.
func (g *streamGate) remember(text []rune) {
	g.tail = append(g.tail, text...)
	if len(g.tail) > g.tailLimit {
		g.tail = append([]rune(nil), g.tail[len(g.tail)-g.tailLimit:]...)
	}
}
