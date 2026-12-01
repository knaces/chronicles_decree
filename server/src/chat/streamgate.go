package chat

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"chronicles-decree/server/src/regex"
)

// Stream gate: withhold text that may be a registered reply block or a
// boundary-captured rule span while the reply streams. It only affects
// display; the final pass is authoritative. One gate is created per stream
// call, so concurrent or out-of-order generations never share a buffer.
const (
	streamPrefixHold   = 400 * time.Millisecond
	streamBlockHold    = 30 * time.Second
	streamMaxBlockSize = 8192
	streamTailRunes    = 128
)

// gateSink emits visible text and retractions for one stream only.
type gateSink interface {
	Emit(text string) error
	Retract(chars int) error
}

type gateTag struct {
	open  string // lower-case literal start ("<preplan>")
	close string // lower-case literal end ("</preplan>")
	attrs bool   // the start tag may carry attributes (">" terminates it)
	keep  bool   // emit the body without the wrapper (grouped party <turn>)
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
	blockBody int // rune offset just after the opener
	holdSince time.Time

	now        func() time.Time
	prefixHold time.Duration
	blockHold  time.Duration
	maxBlock   int
	tailLimit  int
}

func newStreamGate(sink gateSink, tagNames []string, rules []regex.ResponseGate) *streamGate {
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
	for _, name := range tagNames {
		name = strings.ToLower(strings.TrimSpace(name))
		if name == "" {
			continue
		}
		// <turn character="..."> is the grouped-party wrapper: the start tag
		// carries attributes and only the body is visible.
		if name == "turn" {
			g.tags = append(g.tags, gateTag{open: "<turn", close: "</turn>", attrs: true, keep: true})
			continue
		}
		g.tags = append(g.tags, gateTag{open: "<" + name + ">", close: "</" + name + ">"})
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
			if len(g.pending) > g.activeMax() || g.heldTooLong(g.activeHold()) {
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

// activeHold resolves the capture window: a per-rule override, else the
// stream default.
func (g *streamGate) activeHold() time.Duration {
	if g.activeRul >= 0 {
		if ms := g.rules[g.activeRul].gate.CaptureHoldMS; ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return g.blockHold
}

// activeMax resolves the capture safety cap. It is a rune/char cap, not a
// token count; a token-based cap needs a tokenizer and belongs at the caller.
func (g *streamGate) activeMax() int {
	if g.activeRul >= 0 {
		if limit := g.rules[g.activeRul].gate.CaptureMaxChars; limit > 0 {
			return limit
		}
	}
	return g.maxBlock
}

func (g *streamGate) heldTooLong(limit time.Duration) bool {
	if g.holdSince.IsZero() {
		return false
	}
	return g.now().Sub(g.holdSince) >= limit
}

// findStart returns the earliest full start: its rune index, the body rune
// offset just after the start, and which tag/rule matched (-1 for the other).
func (g *streamGate) findStart() (int, int, int, int) {
	text := string(g.pending)
	lower := strings.ToLower(text)
	best, body, tagIndex, ruleIndex := -1, 0, -1, -1
	consider := func(start, end, tag, rule int) {
		if start < 0 || end < 0 {
			return
		}
		startRune := runeIndex(text, start)
		if best < 0 || startRune < best {
			best, body, tagIndex, ruleIndex = startRune, runeIndex(text, end), tag, rule
		}
	}
	for i, tag := range g.tags {
		if start, end, ok := tagStart(text, lower, tag); ok {
			consider(start, end, i, -1)
		}
	}
	for i := range g.rules {
		rule := &g.rules[i]
		if rule.done {
			continue
		}
		if loc := rule.gate.Begin.FindStringIndex(text); loc != nil {
			consider(loc[0], loc[1], -1, i)
		}
	}
	return best, body, tagIndex, ruleIndex
}

// tagStart locates one registered tag. Literal tags need the exact opener;
// attribute tags start at "<name" and end at the first ">".
func tagStart(text, lower string, tag gateTag) (int, int, bool) {
	if !tag.attrs {
		at := strings.Index(lower, tag.open)
		if at < 0 {
			return -1, -1, false
		}
		return at, at + len(tag.open), true
	}
	from := 0
	for {
		at := strings.Index(lower[from:], tag.open)
		if at < 0 {
			return -1, -1, false
		}
		at += from
		after := at + len(tag.open)
		if after < len(lower) {
			switch lower[after] {
			case ' ', '\t', '\n', '\r', '>', '/':
				end := strings.IndexByte(lower[after:], '>')
				if end < 0 {
					return -1, -1, false
				}
				return at, after + end + 1, true
			}
		}
		from = after
	}
}

// rebaseStart searches tail+pending for the latest start whose opener reaches
// or crosses the emitted tail boundary and retracts the overlap. Choosing the
// latest start handles a nested opener released inside an abandoned outer
// block: only the inner opener leaks, so only it is retracted.
func (g *streamGate) rebaseStart() (bool, error) {
	if len(g.tail) == 0 || len(g.pending) == 0 {
		return false, nil
	}
	combined := append(append([]rune(nil), g.tail...), g.pending...)
	text := string(combined)
	lower := strings.ToLower(text)
	tailRunes := len(g.tail)
	best := -1
	consider := func(start, end int) {
		if start < 0 || end < 0 {
			return
		}
		startRune := runeIndex(text, start)
		endRune := runeIndex(text, end)
		if startRune >= tailRunes || endRune < tailRunes {
			return
		}
		if best < 0 || startRune > best {
			best = startRune
		}
	}
	for _, tag := range g.tags {
		if start, end, ok := tagStart(text, lower, tag); ok {
			consider(start, end)
		}
	}
	for i := range g.rules {
		if g.rules[i].done {
			continue
		}
		if loc := g.rules[i].gate.Begin.FindStringIndex(text); loc != nil {
			consider(loc[0], loc[1])
		}
	}
	if best < 0 {
		return false, nil
	}
	drop := tailRunes - best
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
	text := string(g.pending)
	lower := strings.ToLower(text)
	best := -1
	consider := func(pos int) {
		if pos >= 0 && (best < 0 || pos < best) {
			best = pos
		}
	}
	for _, tag := range g.tags {
		if tag.attrs {
			at := -1
			for from := 0; from < len(lower); {
				next := strings.Index(lower[from:], tag.open)
				if next < 0 {
					break
				}
				next += from
				if end := strings.IndexByte(lower[next:], '>'); end < 0 {
					at = next
					break
				}
				from = next + len(tag.open)
			}
			if at >= 0 {
				consider(runeIndex(text, at))
			}
			continue
		}
		for i := strings.Index(lower, "<"); i >= 0; {
			if strings.HasPrefix(tag.open, lower[i:]) {
				consider(runeIndex(text, i))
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
			consider(runeIndex(text, at))
		}
	}
	return best
}

// closeBlock finds the active block's end and processes its span.
func (g *streamGate) closeBlock() (bool, error) {
	text := string(g.pending)
	lower := strings.ToLower(text)
	bodyByte := byteAtRune(text, g.blockBody)
	if g.activeTag >= 0 {
		tag := g.tags[g.activeTag]
		if bodyByte > len(text) {
			bodyByte = len(text)
		}
		at := strings.Index(lower[bodyByte:], tag.close)
		if at < 0 {
			return false, nil
		}
		closeStart := bodyByte + at
		endRune := runeIndex(text, closeStart+len(tag.close))
		if tag.keep {
			body := text[bodyByte:closeStart]
			if err := g.emitString(body); err != nil {
				return false, err
			}
		}
		g.pending = append([]rune(nil), g.pending[endRune:]...)
		g.resetBlock()
		return true, nil
	}
	if g.activeRul < 0 {
		g.resetBlock()
		return true, nil
	}
	rule := &g.rules[g.activeRul]
	rest := text[bodyByte:]
	loc := rule.gate.End.FindStringIndex(rest)
	if loc == nil {
		return false, nil
	}
	endRune := g.blockBody + runeIndex(rest, loc[1])
	span := string(g.pending[:endRune])
	out, matched := rule.gate.ReplaceSpan(span)
	if matched {
		if err := g.emitString(out); err != nil {
			return false, err
		}
		if rule.gate.CaptureOnce {
			rule.done = true
		}
	}
	g.pending = append([]rune(nil), g.pending[endRune:]...)
	g.resetBlock()
	return true, nil
}

// release flushes the held text as visible and abandons the current block.
// A timed-out capture releases its text but never disables the rule: the final
// pass is authoritative and a later span may still be captured.
func (g *streamGate) release() error {
	if err := g.emit(g.pending); err != nil {
		return err
	}
	g.pending = g.pending[:0]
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
	slot   string
}

func (s replyGateSink) Emit(text string) error {
	kind := ReplyEventDelta
	if s.party {
		kind = ReplyEventPartyDelta
	}
	return s.emit(ReplyEvent{Kind: kind, Text: text, Member: s.member, Slot: s.slot})
}

func (s replyGateSink) Retract(chars int) error {
	kind := ReplyEventRetract
	if s.party {
		kind = ReplyEventPartyRetract
	}
	return s.emit(ReplyEvent{Kind: kind, Chars: chars, Member: s.member, Slot: s.slot})
}

// remember keeps the last emitted runes so a late-completing start can be
// retracted from the correct stream.
func (g *streamGate) remember(text []rune) {
	g.tail = append(g.tail, text...)
	if len(g.tail) > g.tailLimit {
		g.tail = append([]rune(nil), g.tail[len(g.tail)-g.tailLimit:]...)
	}
}

// runeIndex converts a byte offset in text to a rune offset.
func runeIndex(text string, byteAt int) int {
	if byteAt <= 0 {
		return 0
	}
	if byteAt >= len(text) {
		return utf8.RuneCountInString(text)
	}
	return utf8.RuneCountInString(text[:byteAt])
}

// byteAtRune converts a rune offset back to a byte offset.
func byteAtRune(text string, runes int) int {
	if runes <= 0 {
		return 0
	}
	count := 0
	for pos := range text {
		if count == runes {
			return pos
		}
		count++
	}
	return len(text)
}
