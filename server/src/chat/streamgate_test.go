package chat

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/regex"
)

type gateRecorder struct {
	events []string
}

func (r *gateRecorder) Emit(text string) error {
	r.events = append(r.events, "E:"+text)
	return nil
}

func (r *gateRecorder) Retract(chars int) error {
	r.events = append(r.events, fmt.Sprintf("R:%d", chars))
	return nil
}

func (r *gateRecorder) String() string { return strings.Join(r.events, "|") }

func responseGates(t *testing.T, rules ...regex.Rule) []regex.ResponseGate {
	t.Helper()
	engine, errs := regex.Compile(rules)
	if len(errs) != 0 {
		t.Fatalf("compile: %v", errs)
	}
	return engine.ResponseGates(regex.TargetToUserResponse)
}

func TestGateProsePassesThrough(t *testing.T) {
	t.Parallel()
	sink := &gateRecorder{}
	gate := newStreamGate(sink, []string{"state", "preplan"}, nil)
	if err := gate.Write("hello world"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "E:hello world" {
		t.Fatalf("events = %s", got)
	}
}

func TestGateHidesSplitTag(t *testing.T) {
	t.Parallel()
	sink := &gateRecorder{}
	gate := newStreamGate(sink, []string{"state"}, nil)
	if err := gate.Write("hi <STA"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "E:hi " {
		t.Fatalf("partial events = %s", got)
	}
	if err := gate.Write("TE>hidden</state> after"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "E:hi |E: after" {
		t.Fatalf("events = %s", got)
	}
	if err := gate.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
}

func TestGateRetractsLateTagCompletion(t *testing.T) {
	t.Parallel()
	sink := &gateRecorder{}
	gate := newStreamGate(sink, []string{"state"}, nil)
	gate.prefixHold = 0 // flush a possible prefix immediately
	if err := gate.Write("hi <sta"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "E:hi |E:<sta" {
		t.Fatalf("flushed prefix = %s", got)
	}
	if err := gate.Write("te>hidden</state> after"); err != nil {
		t.Fatalf("write: %v", err)
	}
	want := "E:hi |E:<sta|R:4|E: after"
	if got := sink.String(); got != want {
		t.Fatalf("events = %s, want %s", got, want)
	}
}

func TestGateBoundaryReplacement(t *testing.T) {
	t.Parallel()
	gates := responseGates(t, regex.Rule{
		Name: "image", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Replace: "",
	})
	sink := &gateRecorder{}
	gate := newStreamGate(sink, nil, gates)
	if err := gate.Write("a <image>fox</image> b"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "E:a |E: b" {
		t.Fatalf("events = %s", got)
	}
}

func TestGateBoundaryHidesUnmatchedSpan(t *testing.T) {
	t.Parallel()
	gates := responseGates(t, regex.Rule{
		Name: "image", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Replace: "",
	})
	sink := &gateRecorder{}
	gate := newStreamGate(sink, nil, gates)
	if err := gate.Write("<image foo>fox</image>"); err != nil {
		t.Fatalf("write: %v", err)
	}
	// A matched boundary declares a non-display span even when Find does not
	// match; the final ApplyResponse pass remains authoritative for storage.
	if got := sink.String(); got != "" {
		t.Fatalf("unmatched boundary span leaked: %s", got)
	}
}

func TestGateCaptureOnceStopsAfterFirstBlock(t *testing.T) {
	t.Parallel()
	gates := responseGates(t, regex.Rule{
		Name: "image", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Replace: "", CaptureOnce: true,
	})
	sink := &gateRecorder{}
	gate := newStreamGate(sink, nil, gates)
	if err := gate.Write("<image>one</image> mid <image>two</image>"); err != nil {
		t.Fatalf("write: %v", err)
	}
	got := sink.String()
	if !strings.Contains(got, " mid ") || !strings.Contains(got, "<image>two</image>") {
		t.Fatalf("events = %s", got)
	}
	if strings.Contains(got, "<image>one</image>") {
		t.Fatalf("first block leaked: %s", got)
	}
}

func TestGateReleasesOversizedBlock(t *testing.T) {
	t.Parallel()
	sink := &gateRecorder{}
	gate := newStreamGate(sink, []string{"state"}, nil)
	gate.maxBlock = 8
	if err := gate.Write("<state>abcdef"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "E:<state>abcdef" {
		t.Fatalf("released block = %s", got)
	}
}

func TestGateCloseFlushesPartial(t *testing.T) {
	t.Parallel()
	sink := &gateRecorder{}
	gate := newStreamGate(sink, []string{"state"}, nil)
	if err := gate.Write("<sta"); err != nil {
		t.Fatalf("write: %v", err)
	}
	if got := sink.String(); got != "" {
		t.Fatalf("held = %s", got)
	}
	if err := gate.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	if got := sink.String(); got != "E:<sta" {
		t.Fatalf("close = %s", got)
	}
}

func TestGateStreamsAreIndependent(t *testing.T) {
	t.Parallel()
	one, two := &gateRecorder{}, &gateRecorder{}
	main := newStreamGate(one, []string{"state"}, nil)
	member := newStreamGate(two, []string{"state"}, nil)
	if err := main.Write("A <sta"); err != nil {
		t.Fatalf("main: %v", err)
	}
	if err := member.Write("B <sta"); err != nil {
		t.Fatalf("member: %v", err)
	}
	if err := member.Write("te>hidden</state> C"); err != nil {
		t.Fatalf("member: %v", err)
	}
	if got := one.String(); got != "E:A " {
		t.Fatalf("main events = %s", got)
	}
	if got := two.String(); got != "E:B |E: C" {
		t.Fatalf("member events = %s", got)
	}
}

// visibleGateRecorder applies retractions so a test can assert the visible
// stream instead of raw gate events.
type visibleGateRecorder struct {
	events  []string
	visible []rune
}

func (r *visibleGateRecorder) Emit(text string) error {
	r.events = append(r.events, "E:"+text)
	r.visible = append(r.visible, []rune(text)...)
	return nil
}

func (r *visibleGateRecorder) Retract(chars int) error {
	r.events = append(r.events, fmt.Sprintf("R:%d", chars))
	if chars > len(r.visible) {
		chars = len(r.visible)
	}
	r.visible = r.visible[:len(r.visible)-chars]
	return nil
}

func (r *visibleGateRecorder) String() string { return string(r.visible) }

// TestGateRetractsFlushedBoundary pins the rebase boundary leak: once the
// prefix hold has flushed a whole opener, `rebaseStart` must still retract it
// when the block body arrives.
func TestGateRetractsFlushedBoundary(t *testing.T) {
	t.Parallel()
	sink := &visibleGateRecorder{}
	gate := newStreamGate(sink, []string{"preplan"}, nil)
	gate.blockHold = time.Hour
	if err := gate.emit([]rune("<preplan>")); err != nil {
		t.Fatalf("seed flushed opener: %v", err)
	}

	if err := gate.Write("hidden</preplan> tail"); err != nil {
		t.Fatalf("write body: %v", err)
	}
	if err := gate.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	if len(sink.events) < 2 || sink.events[1] != "R:9" {
		t.Fatalf("opener was not retracted before the body: events=%v", sink.events)
	}
	got := sink.String()
	if strings.Contains(got, "<preplan") || strings.Contains(got, "hidden") {
		t.Fatalf("visible stream leaked the block: %q (events=%v)", got, sink.events)
	}
	if !strings.Contains(got, "tail") {
		t.Fatalf("visible stream lost trailing text: %q (events=%v)", got, sink.events)
	}
}

// TestGateRetractsReleasedNestedOpener pins the realistic path: a timed-out
// outer block releases a complete inner opener, and the next body delta must
// retract that inner opener instead of leaking it.
func TestGateRetractsReleasedNestedOpener(t *testing.T) {
	t.Parallel()
	sink := &visibleGateRecorder{}
	gate := newStreamGate(sink, []string{"state", "preplan"}, nil)
	gate.blockHold = 0 // the outer block times out on the next write
	if err := gate.Write("<state>abc<preplan>"); err != nil {
		t.Fatalf("write outer block: %v", err)
	}
	if err := gate.Write("hidden</preplan> tail"); err != nil {
		t.Fatalf("write inner body: %v", err)
	}
	if err := gate.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	if len(sink.events) < 2 || sink.events[1] != "R:9" {
		t.Fatalf("inner opener was not retracted after the outer release: events=%v", sink.events)
	}
	got := sink.String()
	if strings.Contains(got, "<preplan") || strings.Contains(got, "hidden") {
		t.Fatalf("visible stream leaked the inner block: %q (events=%v)", got, sink.events)
	}
	if !strings.Contains(got, "tail") {
		t.Fatalf("visible stream lost trailing text: %q (events=%v)", got, sink.events)
	}
}

// TestGateRetractsFlushedRegexBoundary pins the same leak for a
// boundary-bearing regex rule, not just a registered action tag.
func TestGateRetractsFlushedRegexBoundary(t *testing.T) {
	t.Parallel()
	gates := responseGates(t, regex.Rule{
		Name: "image", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Replace: "",
	})
	sink := &visibleGateRecorder{}
	gate := newStreamGate(sink, nil, gates)
	gate.blockHold = time.Hour
	if err := gate.emit([]rune("<image src>")); err != nil {
		t.Fatalf("seed flushed opener: %v", err)
	}

	if err := gate.Write("secret</image> tail"); err != nil {
		t.Fatalf("write body: %v", err)
	}
	if err := gate.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	if len(sink.events) < 2 || sink.events[1] != "R:11" {
		t.Fatalf("opener was not retracted before the body: events=%v", sink.events)
	}
	got := sink.String()
	if strings.Contains(got, "<image") || strings.Contains(got, "secret") {
		t.Fatalf("visible stream leaked the rule span: %q (events=%v)", got, sink.events)
	}
	if !strings.Contains(got, "tail") {
		t.Fatalf("visible stream lost trailing text: %q (events=%v)", got, sink.events)
	}
}

// TestGateGroupedTurnKeepsBodyHidesWrapper pins the party contract: <turn>
// wrappers are removed while the body still streams.
func TestGateGroupedTurnKeepsBodyHidesWrapper(t *testing.T) {
	t.Parallel()
	sink := &gateRecorder{}
	gate := newStreamGate(sink, []string{"turn"}, nil)
	if err := gate.Write(`<turn character="Mira">Mira line.</turn><turn character="Jax">Jax line.</turn>`); err != nil {
		t.Fatalf("write: %v", err)
	}
	got := sink.String()
	if strings.Contains(got, "<turn") || strings.Contains(got, "</turn>") {
		t.Fatalf("grouped party stream leaked turn tags: %s", got)
	}
	if !strings.Contains(got, "Mira line.") || !strings.Contains(got, "Jax line.") {
		t.Fatalf("grouped party stream lost bodies: %s", got)
	}
}

func TestGateKeepsCapturingAfterTimedOutRule(t *testing.T) {
	t.Parallel()
	gates := responseGates(t, regex.Rule{
		Name: "image", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Replace: "", CaptureOnce: true,
	})
	sink := &gateRecorder{}
	gate := newStreamGate(sink, nil, gates)
	gate.blockHold = 0
	if err := gate.Write("<image>one"); err != nil {
		t.Fatalf("write timed out: %v", err)
	}
	if err := gate.Write("</image> mid <image>two</image>"); err != nil {
		t.Fatalf("write second span: %v", err)
	}
	got := sink.String()
	if !strings.Contains(got, "<image>one") {
		t.Fatalf("timed-out span was not released: %s", got)
	}
	if strings.Contains(got, "<image>two</image>") {
		t.Fatalf("rule was disabled after the timeout: %s", got)
	}
}

func TestGatePerRuleCaptureCap(t *testing.T) {
	t.Parallel()
	gates := responseGates(t, regex.Rule{
		Name: "state", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<state>`, BoundaryEnd: `</state>`,
		Find: `<state>.*?</state>`, Replace: "", CaptureMaxChars: 12,
	})
	sink := &gateRecorder{}
	gate := newStreamGate(sink, nil, gates)
	gate.blockHold = time.Hour
	if err := gate.Write("<state>abcdefghijklmnop"); err != nil {
		t.Fatalf("write: %v", err)
	}
	got := sink.String()
	if !strings.Contains(got, "<state>") || !strings.Contains(got, "abcdefghijklmnop") {
		t.Fatalf("cap did not release the buffered span: %s", got)
	}
}

func TestTrimTrailingRunes(t *testing.T) {
	t.Parallel()
	cases := []struct {
		text  string
		chars int
		want  string
	}{
		{"hello", 2, "hel"},
		{"héllo", 1, "héll"},
		{"hi", 9, ""},
		{"hi", 0, "hi"},
	}
	for _, c := range cases {
		if got := trimTrailingRunes(c.text, c.chars); got != c.want {
			t.Fatalf("trim(%q,%d) = %q, want %q", c.text, c.chars, got, c.want)
		}
	}
}
