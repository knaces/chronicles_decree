package action_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/action"
)

// TestExtract pins the block contract: registered tags are stripped whatever
// their case, non-empty bodies are collected in reply order, and unknown tags
// stay visible.
func TestExtract(t *testing.T) {
	t.Parallel()
	text := "<PREPLAN>one</PREPLAN>\nvisible\n<state>a</state> tail <state></state> <other>x</other>"
	bodies, rest := action.Extract(text, "preplan")
	if len(bodies) != 1 || bodies[0] != "one" {
		t.Fatalf("preplan bodies = %v", bodies)
	}
	if !strings.Contains(rest, "<state>a</state>") {
		t.Fatalf("another tag was stripped: %q", rest)
	}
	bodies, rest = action.Extract(rest, "state")
	if len(bodies) != 1 || bodies[0] != "a" {
		t.Fatalf("state bodies = %v (empty bodies are dropped)", bodies)
	}
	if strings.Contains(rest, "state") || !strings.Contains(rest, "<other>x</other>") {
		t.Fatalf("unknown tags must stay visible: %q", rest)
	}
	if bodies, rest := action.Extract("plain", "state"); bodies != nil || rest != "plain" {
		t.Fatalf("no blocks = %v / %q", bodies, rest)
	}
}

// TestRunDispatchesInScope pins the pipeline: actions run in slice order, an
// out-of-scope (main-only) action is stripped but never applied, and every
// block is stripped from the visible text.
func TestRun(t *testing.T) {
	t.Parallel()
	var applied []string
	actions := []action.Action{
		{Tag: "first"},
		{
			Tag: "second",
			Parse: func(bodies []string) (any, error) {
				return strings.Join(bodies, "|"), nil
			},
			Apply: func(_ context.Context, req action.Request, payload any) error {
				applied = append(applied, payload.(string))
				if req.ChatID != 7 {
					t.Errorf("request chat = %d", req.ChatID)
				}
				return nil
			},
		},
		{
			Tag:      "notes",
			MainOnly: true,
			Apply: func(context.Context, action.Request, any) error {
				applied = append(applied, "notes")
				return nil
			},
		},
	}
	text := "body <first>f</first> <second>a</second> <second>b</second>"

	res := action.Run(context.Background(), text, actions, action.Request{ChatID: 7, Main: false})
	if res.Visible != "body" {
		t.Fatalf("visible = %q", res.Visible)
	}
	if len(res.Blocks["second"]) != 2 || len(res.Blocks["first"]) != 1 {
		t.Fatalf("blocks = %+v", res.Blocks)
	}
	if len(applied) != 1 || applied[0] != "a|b" {
		t.Fatalf("applied = %v (main-only must be skipped)", applied)
	}
	if len(res.Errors) != 0 {
		t.Fatalf("errors = %v", res.Errors)
	}

	applied = nil
	action.Run(context.Background(), "<notes>n</notes>", actions, action.Request{ChatID: 7, Main: true})
	if len(applied) != 1 || applied[0] != "notes" {
		t.Fatalf("main reply applied = %v", applied)
	}
}

// TestRunCollectsErrors pins that a failing parser or handler never drops the
// reply text and never stops later actions.
func TestRunCollectsErrors(t *testing.T) {
	t.Parallel()
	ran := false
	actions := []action.Action{
		{
			Tag: "bad",
			Parse: func([]string) (any, error) {
				return nil, errors.New("bad payload")
			},
			Apply: func(context.Context, action.Request, any) error {
				t.Fatal("apply ran after a parse error")
				return nil
			},
		},
		{
			Tag: "boom",
			Apply: func(context.Context, action.Request, any) error {
				return errors.New("handler failed")
			},
		},
		{
			Tag: "ok",
			Apply: func(context.Context, action.Request, any) error {
				ran = true
				return nil
			},
		},
	}
	res := action.Run(context.Background(),
		"text <bad>x</bad> <boom>y</boom> <ok>z</ok>", actions, action.Request{Main: true})
	if res.Visible != "text" {
		t.Fatalf("visible = %q", res.Visible)
	}
	if len(res.Errors) != 2 {
		t.Fatalf("errors = %v", res.Errors)
	}
	if !ran {
		t.Fatal("a failed action stopped the pipeline")
	}
}
