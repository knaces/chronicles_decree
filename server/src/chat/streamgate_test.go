package chat

import (
	"fmt"
	"strings"
	"testing"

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

func TestGateBoundaryKeepsUnmatchedSpan(t *testing.T) {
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
	if got := sink.String(); !strings.Contains(got, "<image foo>fox</image>") {
		t.Fatalf("span was not kept: %s", got)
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
