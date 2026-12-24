package commands

import (
	"context"
	"errors"
	"sort"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/regex"
)

type dataCall struct {
	cmd DataCommand
	inv Invocation
}

type fakeDataExecutor struct {
	calls []dataCall
	err   error
}

func (f *fakeDataExecutor) ExecuteData(_ context.Context, cmd DataCommand, inv Invocation) (Result, error) {
	f.calls = append(f.calls, dataCall{cmd: cmd, inv: inv})
	if f.err != nil {
		return Result{}, f.err
	}
	return Result{Kind: ResultToast, Message: "ok", Data: map[string]any{"entry": cmd.Entry}}, nil
}

type actionCall struct {
	kind string
	inv  Invocation
}

type fakeActionQueue struct {
	calls []actionCall
	err   error
}

func (f *fakeActionQueue) SubmitAction(_ context.Context, kind string, inv Invocation) (Result, error) {
	f.calls = append(f.calls, actionCall{kind: kind, inv: inv})
	if f.err != nil {
		return Result{}, f.err
	}
	return Result{Kind: ResultJobStart, Message: kind + " started"}, nil
}

func compileResponseEngine(t *testing.T, rules ...regex.Rule) *regex.Engine {
	t.Helper()
	engine, errs := regex.CompileSet(regex.RuleSet{Response: rules}, "", "")
	if len(errs) > 0 {
		t.Fatalf("compile response rules: %v", errs)
	}
	return engine
}

func TestRegistryParseAndAliases(t *testing.T) {
	r := NewRegistry()

	inv, ok, err := r.Parse("  /search  hello  world ")
	if err != nil || !ok {
		t.Fatalf("Parse(/search) = ok %v err %v; want ok nil", ok, err)
	}
	if inv.Name != "search" || inv.Raw != "search" {
		t.Fatalf("Name/Raw = %q/%q; want search/search", inv.Name, inv.Raw)
	}
	if inv.ArgText != "hello  world" {
		t.Fatalf("ArgText = %q; want inner whitespace preserved", inv.ArgText)
	}
	if len(inv.Args) != 2 || inv.Args[0] != "hello" || inv.Args[1] != "world" {
		t.Fatalf("Args = %#v; want [hello world]", inv.Args)
	}

	inv, ok, err = r.Parse("/SEARCH hi")
	if err != nil || !ok || inv.Name != "search" || inv.Raw != "SEARCH" {
		t.Fatalf("case-insensitive Parse = %+v ok=%v err=%v", inv, ok, err)
	}

	inv, ok, err = r.Parse("/img focus cat")
	if err != nil || !ok {
		t.Fatalf("Parse(/img) failed: %v", err)
	}
	if inv.Name != "image" || inv.Raw != "img" || inv.ArgText != "focus cat" {
		t.Fatalf("alias Parse = %+v; want canonical image raw img", inv)
	}

	for _, text := range []string{"hello", "   ", "", "not /a command"} {
		if _, ok, err := r.Parse(text); ok || err != nil {
			t.Fatalf("Parse(%q) = ok %v err %v; want not-a-command", text, ok, err)
		}
	}

	for _, text := range []string{"/nope", "/nope arg", "/"} {
		_, ok, err := r.Parse(text)
		if !ok {
			t.Fatalf("Parse(%q) ok=false; want true for slash-prefixed input", text)
		}
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Parse(%q) err = %v; want validation", text, err)
		}
	}

	custom, ok, err := r.Parse("/db chat turn 1 summary hi")
	if err != nil || !ok || custom.Name != "db" {
		t.Fatalf("Parse(/db) = %+v ok=%v err=%v", custom, ok, err)
	}

	handler := func(context.Context, Invocation) (Result, error) { return Result{}, nil }
	if err := r.Register(Command{Name: " Custom ", Aliases: []string{"/c1"}, Handler: handler}); err != nil {
		t.Fatalf("Register(custom) failed: %v", err)
	}
	inv, ok, err = r.Parse("/C1 x")
	if err != nil || !ok || inv.Name != "custom" || inv.Raw != "C1" || inv.ArgText != "x" {
		t.Fatalf("custom alias Parse = %+v ok=%v err=%v", inv, ok, err)
	}

	aliases := r.Aliases()
	if !sort.StringsAreSorted(aliases) {
		t.Fatalf("Aliases not sorted: %v", aliases)
	}
	if !strings.Contains(strings.Join(aliases, ","), "c1") || !strings.Contains(strings.Join(aliases, ","), "img") {
		t.Fatalf("Aliases = %v; want c1 and img", aliases)
	}

	reserved := r.ReservedNames()
	if !sort.StringsAreSorted(reserved) {
		t.Fatalf("ReservedNames not sorted: %v", reserved)
	}
	for _, want := range []string{"custom", "c1", "db", "img", "lastreply"} {
		found := false
		for _, name := range reserved {
			if name == want {
				found = true
			}
		}
		if !found {
			t.Fatalf("ReservedNames missing %q: %v", want, reserved)
		}
	}
	if err := r.ValidateShortcut("/custom"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("registry.ValidateShortcut(/custom) = %v; want validation", err)
	}
	if err := r.ValidateShortcut("/c1"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("registry.ValidateShortcut(/c1) = %v; want validation", err)
	}
	if err := ValidateShortcut("/custom"); err != nil {
		t.Fatalf("package ValidateShortcut(/custom) = %v; want nil", err)
	}

	// Register rejects duplicates, empty/invalid names, and missing handlers.
	if err := r.Register(Command{Name: "search", Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate name Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: "dupname", Handler: handler}); err != nil {
		t.Fatalf("Register(dupname) failed: %v", err)
	}
	if err := r.Register(Command{Name: "dupname", Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: "newone", Aliases: []string{"img"}, Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("alias conflict Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: "newone", Aliases: []string{"a1", "A1"}, Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate alias Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: " ", Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty name Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: "bad name", Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid name Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: "nohandler"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing handler Register = %v; want validation", err)
	}
	if err := r.Register(Command{Name: "badalias", Aliases: []string{"/bad alias"}, Handler: handler}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid alias Register = %v; want validation", err)
	}
}

func TestExecuteContextsGatesAndUIOnly(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	data := &fakeDataExecutor{}
	queue := &fakeActionQueue{}
	r.SetDataExecutor(data)
	r.SetActionQueue(queue)

	res, err := r.Execute(ctx, "/search dragons", RequestMeta{ChatID: "chat1", Context: ContextComposer})
	if err != nil {
		t.Fatalf("/search in composer = %v", err)
	}
	if res.Kind != ResultUIOnly || res.Message == "" {
		t.Fatalf("/search result = %+v; want UIOnly with message", res)
	}
	res, err = r.Execute(ctx, "/roll 2d6", RequestMeta{Context: ContextComposer})
	if err != nil || res.Kind != ResultUIOnly {
		t.Fatalf("/roll in composer = %+v err %v; want UIOnly", res, err)
	}
	if len(data.calls) != 0 || len(queue.calls) != 0 {
		t.Fatalf("/search and /roll mutated state: data=%d queue=%d", len(data.calls), len(queue.calls))
	}

	for _, tc := range []struct {
		text string
		meta RequestMeta
	}{
		{"/search x", RequestMeta{Context: ContextGenerated}},
		{"/roll", RequestMeta{Context: ContextRule}},
		{"/lastreply universe hi", RequestMeta{Context: ContextComposer}},
	} {
		_, err := r.Execute(ctx, tc.text, tc.meta)
		if !apperr.Is(err, apperr.CodeForbidden) {
			t.Fatalf("Execute(%q, ctx=%s) = %v; want forbidden", tc.text, tc.meta.Context, err)
		}
		if tc.text == "/lastreply universe hi" && len(data.calls) != 0 {
			t.Fatalf("/lastreply denied in composer still hit executor")
		}
	}

	// /image and /party are allowed in generated and rule contexts (shipped
	// response seeds emit them as generated commands).
	allowed := []struct {
		text string
		meta RequestMeta
		kind string
		raw  string
	}{
		{"/image cat", RequestMeta{ChatID: "c1", Context: ContextGenerated}, "image", "image"},
		{"/img cat", RequestMeta{ChatID: "c1", Context: ContextRule}, "image", "img"},
		{"/party", RequestMeta{ChatID: "c1", Context: ContextGenerated}, "party", "party"},
		{"/party", RequestMeta{ChatID: "c1", Context: ContextRule}, "party", "party"},
	}
	for _, tc := range allowed {
		res, err := r.Execute(ctx, tc.text, tc.meta)
		if err != nil {
			t.Fatalf("Execute(%q, ctx=%s) = %v; want allowed", tc.text, tc.meta.Context, err)
		}
		if res.Kind != ResultJobStart {
			t.Fatalf("Execute(%q, ctx=%s) kind = %q; want job_start", tc.text, tc.meta.Context, res.Kind)
		}
		call := queue.calls[len(queue.calls)-1]
		if call.kind != tc.kind || call.inv.Raw != tc.raw || call.inv.Meta.Context != tc.meta.Context {
			t.Fatalf("queue call for %q ctx=%s = %+v", tc.text, tc.meta.Context, call)
		}
	}
	if len(queue.calls) != len(allowed) || len(data.calls) != 0 {
		t.Fatalf("generated action side effects queue=%d data=%d; want %d/0", len(queue.calls), len(data.calls), len(allowed))
	}

	// Non-command and unknown command return typed validation with no effects.
	dataBefore, queueBefore := len(data.calls), len(queue.calls)
	if _, err := r.Execute(ctx, "plain text", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("non-command Execute = %v; want validation", err)
	}
	if _, err := r.Execute(ctx, "/missing thing", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown Execute = %v; want validation", err)
	}
	if len(data.calls) != dataBefore || len(queue.calls) != queueBefore {
		t.Fatalf("unknown/non-command caused side effects")
	}

	// Gate errors pass through; context check precedes gate.
	gateCalls := 0
	handled := 0
	gateErr := apperr.Validation("gate denied", "test")
	if err := r.Register(Command{
		Name:     "gated",
		Contexts: []Context{ContextComposer},
		Gate: func(inv Invocation) error {
			gateCalls++
			if inv.Args[0] == "block" {
				return gateErr
			}
			return nil
		},
		Handler: func(context.Context, Invocation) (Result, error) {
			handled++
			return Result{Kind: ResultToast, Message: "ran"}, nil
		},
	}); err != nil {
		t.Fatalf("Register(gated): %v", err)
	}
	if _, err := r.Execute(ctx, "/gated block", RequestMeta{Context: ContextGenerated}); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("gated wrong context = %v; want forbidden", err)
	}
	if gateCalls != 0 {
		t.Fatalf("gate ran before context check")
	}
	if _, err := r.Execute(ctx, "/gated block", RequestMeta{Context: ContextComposer}); !errors.Is(err, gateErr) {
		t.Fatalf("gate error = %v; want passthrough %v", err, gateErr)
	}
	if handled != 0 {
		t.Fatalf("handler ran despite gate error")
	}
	if _, err := r.Execute(ctx, "/gated ok", RequestMeta{Context: ContextComposer}); err != nil || handled != 1 {
		t.Fatalf("gated ok = %v handled=%d", err, handled)
	}

	// Empty contexts allow no context.
	if err := r.Register(Command{Name: "noctx", Handler: func(context.Context, Invocation) (Result, error) { return Result{}, nil }}); err != nil {
		t.Fatalf("Register(noctx): %v", err)
	}
	if _, err := r.Execute(ctx, "/noctx", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("empty contexts Execute = %v; want forbidden", err)
	}
}

func TestOwnerActionCommands(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()

	// Missing queue -> NotConfigured.
	for _, text := range []string{"/image scene cat", "/img cat", "/party"} {
		if _, err := r.Execute(ctx, text, RequestMeta{ChatID: "c1", Context: ContextComposer}); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("%s without queue = %v; want not_configured", text, err)
		}
	}

	queue := &fakeActionQueue{}
	r.SetActionQueue(queue)
	res, err := r.Execute(ctx, "/image scene cat in a tree", RequestMeta{ChatID: "c1", Context: ContextComposer})
	if err != nil || res.Kind != ResultJobStart {
		t.Fatalf("/image = %+v err %v", res, err)
	}
	res, err = r.Execute(ctx, "/img focus dog", RequestMeta{ChatID: "c1", Context: ContextComposer})
	if err != nil || res.Kind != ResultJobStart {
		t.Fatalf("/img = %+v err %v", res, err)
	}
	res, err = r.Execute(ctx, "/party", RequestMeta{ChatID: "c1", Context: ContextComposer})
	if err != nil || res.Kind != ResultJobStart {
		t.Fatalf("/party = %+v err %v", res, err)
	}
	if len(queue.calls) != 3 {
		t.Fatalf("queue calls = %d; want 3", len(queue.calls))
	}
	if queue.calls[0].kind != "image" || queue.calls[0].inv.Raw != "image" ||
		strings.Join(queue.calls[0].inv.Args, ",") != "scene,cat,in,a,tree" {
		t.Fatalf("/image queue call = %+v", queue.calls[0])
	}
	if queue.calls[1].kind != "image" || queue.calls[1].inv.Name != "image" || queue.calls[1].inv.Raw != "img" ||
		strings.Join(queue.calls[1].inv.Args, ",") != "focus,dog" {
		t.Fatalf("/img queue call = %+v", queue.calls[1])
	}
	if queue.calls[2].kind != "party" || queue.calls[2].inv.Name != "party" {
		t.Fatalf("/party queue call = %+v", queue.calls[2])
	}
}

func TestParseDataCommand(t *testing.T) {
	cmd, err := ParseDataCommand([]string{"APP", "turn", "7", "SUMMARY", "hello"})
	if err != nil {
		t.Fatalf("ParseDataCommand basic: %v", err)
	}
	if cmd.Scope != ScopeApp || cmd.Target != "turn" || cmd.Entry != "7" || cmd.Selector.TurnID != "7" {
		t.Fatalf("basic cmd = %+v", cmd)
	}
	if !cmd.HasField || cmd.Field != "summary" || cmd.Value != "hello" {
		t.Fatalf("basic field/value = %+v", cmd)
	}

	cmd, err = ParseDataCommand([]string{"user", "ext", "ext:ns/key", "hello  world"})
	if err != nil {
		t.Fatalf("ParseDataCommand fieldless: %v", err)
	}
	if cmd.Scope != ScopeUser || cmd.Target != "ext" || cmd.Entry != "ext:ns/key" {
		t.Fatalf("fieldless cmd = %+v", cmd)
	}
	if cmd.HasField || cmd.Field != "" || cmd.Value != "hello world" {
		t.Fatalf("fieldless field/value = %+v", cmd)
	}
	if cmd.Selector != (RowSelector{}) {
		t.Fatalf("non-turn target got selector: %+v", cmd.Selector)
	}

	// Non-turn entries stay raw even with selector-like text.
	cmd, err = ParseDataCommand([]string{"chat", "ext", "a=b,c=d", "value"})
	if err != nil {
		t.Fatalf("ParseDataCommand raw entry: %v", err)
	}
	if cmd.Entry != "a=b,c=d" || cmd.Selector != (RowSelector{}) {
		t.Fatalf("raw entry cmd = %+v", cmd)
	}

	// Value normalization across tokens and whitespace.
	cmd, err = ParseDataCommand([]string{"chat", "turn", "turn=3", "summary", "hello", "  world\tagain\nnow"})
	if err != nil {
		t.Fatalf("ParseDataCommand multiline: %v", err)
	}
	if cmd.Value != "hello world again now" {
		t.Fatalf("normalized value = %q; want collapsed whitespace", cmd.Value)
	}

	// Fieldless single token normalization/cap via NormalizeCommandText.
	val, err := NormalizeCommandText("  a\t b\n\nc  ")
	if err != nil || val != "a b c" {
		t.Fatalf("NormalizeCommandText = %q err %v; want 'a b c'", val, err)
	}
	if val, err := NormalizeCommandText("  "); err != nil || val != "" {
		t.Fatalf("NormalizeCommandText(empty) = %q err %v", val, err)
	}
	capText := strings.Repeat("a", maxCommandTextRunes)
	if got, err := NormalizeCommandText(capText); err != nil || len(got) != maxCommandTextRunes {
		t.Fatalf("NormalizeCommandText at cap: len=%d err=%v", len(got), err)
	}
	if _, err := NormalizeCommandText(strings.Repeat("é", maxCommandTextRunes+1)); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("NormalizeCommandText over rune cap = %v; want validation", err)
	}
	if _, err := ParseDataCommand([]string{"chat", "turn", "turn=3", "summary", strings.Repeat("b", maxCommandTextRunes+1)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ParseDataCommand over cap = %v; want validation", err)
	}

	// Missing/invalid args.
	for _, args := range [][]string{
		nil,
		{"chat", "turn"},
		{"docs", "turn", "1", "hi"},
		{"chat", "", "1", "hi"},
		{"chat", "turn", "", "hi"},
		{"chat", "turn", "1"},
	} {
		if _, err := ParseDataCommand(args); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("ParseDataCommand(%v) = %v; want validation", args, err)
		}
	}
}

func TestParseRowSelector(t *testing.T) {
	cmd, err := ParseDataCommand([]string{
		"chat", "TURN",
		"turn=42,back=2,role=Assistant,origin=universe,owner=party,lastreply=true",
		"summary", "hi",
	})
	if err != nil {
		t.Fatalf("ParseDataCommand selector: %v", err)
	}
	sel := cmd.Selector
	if cmd.Target != "turn" || sel.TurnID != "42" || sel.Back == nil || *sel.Back != 2 {
		t.Fatalf("selector turn/back = target %q sel %+v", cmd.Target, sel)
	}
	if sel.Role != "assistant" || sel.Origin != "universe" || sel.Owner != "party" || !sel.NewestReply {
		t.Fatalf("selector fields = %+v", sel)
	}

	for _, tc := range []struct {
		entry string
		want  RowSelector
	}{
		{"universe", RowSelector{Owner: "universe"}},
		{"user", RowSelector{Owner: "user"}},
		{"party", RowSelector{Owner: "party"}},
		{"alice", RowSelector{TurnID: "alice"}},
		{"owner=m9,lastreply=false", RowSelector{Owner: "m9"}},
		{"role=user,origin=normal", RowSelector{Role: "user", Origin: "normal"}},
	} {
		cmd, err := ParseDataCommand([]string{"chat", "turn", tc.entry, "summary", "hi"})
		if err != nil {
			t.Fatalf("selector %q: %v", tc.entry, err)
		}
		if cmd.Selector.TurnID != tc.want.TurnID || cmd.Selector.Role != tc.want.Role ||
			cmd.Selector.Origin != tc.want.Origin || cmd.Selector.Owner != tc.want.Owner ||
			cmd.Selector.NewestReply != tc.want.NewestReply ||
			(cmd.Selector.Back == nil) != (tc.want.Back == nil) {
			t.Fatalf("selector %q = %+v; want %+v", tc.entry, cmd.Selector, tc.want)
		}
	}

	for _, entry := range []string{
		"back=-1",
		"back=x",
		"role=moderator",
		"origin=other",
		"lastreply=yes",
		"owner=",
		"turn=",
		"target=user",
		"unknown=1",
		"=x",
		"turn=1,",
		",turn=1",
		"turn=1,turn=2",
	} {
		if _, err := ParseDataCommand([]string{"chat", "turn", entry, "summary", "hi"}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("selector %q = %v; want validation", entry, err)
		}
	}
}

func TestDBCommandExecute(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	data := &fakeDataExecutor{}
	r.SetDataExecutor(data)

	res, err := r.Execute(ctx,
		"/db chat turn turn=12,owner=universe,back=1 summary  hello   world ",
		RequestMeta{ChatID: "chat1", Context: ContextComposer})
	if err != nil {
		t.Fatalf("/db execute: %v", err)
	}
	if res.Kind != ResultToast || res.Message != "ok" {
		t.Fatalf("/db result = %+v", res)
	}
	if len(data.calls) != 1 {
		t.Fatalf("/db calls = %d; want 1", len(data.calls))
	}
	call := data.calls[0]
	if call.cmd.Scope != ScopeChat || call.cmd.Target != "turn" || call.cmd.Entry != "turn=12,owner=universe,back=1" {
		t.Fatalf("/db cmd header = %+v", call.cmd)
	}
	sel := call.cmd.Selector
	if sel.TurnID != "12" || sel.Owner != "universe" || sel.Back == nil || *sel.Back != 1 {
		t.Fatalf("/db selector = %+v", sel)
	}
	if !call.cmd.HasField || call.cmd.Field != "summary" || call.cmd.Value != "hello world" {
		t.Fatalf("/db field/value = %+v", call.cmd)
	}
	if call.inv.Name != "db" || call.inv.Meta.ChatID != "chat1" || call.inv.Meta.Context != ContextComposer {
		t.Fatalf("/db invocation = %+v", call.inv)
	}

	// Generated context shares the same parser.
	if _, err := r.Execute(ctx, "/db user ext ext:ns/key hello", RequestMeta{ChatID: "chat1", Context: ContextGenerated}); err != nil {
		t.Fatalf("/db generated fieldless: %v", err)
	}
	call = data.calls[len(data.calls)-1]
	if call.cmd.Scope != ScopeUser || call.cmd.Target != "ext" || call.cmd.Entry != "ext:ns/key" ||
		call.cmd.HasField || call.cmd.Field != "" || call.cmd.Value != "hello" {
		t.Fatalf("/db generated fieldless cmd = %+v", call.cmd)
	}

	// Rule context.
	if _, err := r.Execute(ctx, "/db app prompt p1 TEXT foo bar", RequestMeta{Context: ContextRule}); err != nil {
		t.Fatalf("/db rule: %v", err)
	}
	call = data.calls[len(data.calls)-1]
	if call.cmd.Scope != ScopeApp || call.cmd.Target != "prompt" || call.cmd.Entry != "p1" ||
		call.cmd.Field != "text" || !call.cmd.HasField || call.cmd.Value != "foo bar" {
		t.Fatalf("/db rule cmd = %+v", call.cmd)
	}

	// Missing value / over cap / malformed selector are validation errors with no call.
	before := len(data.calls)
	for _, text := range []string{
		"/db chat turn 9",
		"/db chat turn turn=bad,x 9 summary hi",
		"/db chat turn 1 summary " + strings.Repeat("z", maxCommandTextRunes+1),
	} {
		if _, err := r.Execute(ctx, text, RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s = %v; want validation", text, err)
		}
	}
	if len(data.calls) != before {
		t.Fatalf("invalid /db hit executor")
	}

	// Missing executor -> NotConfigured.
	bare := NewRegistry()
	if _, err := bare.Execute(ctx, "/db chat turn 1 summary hi", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("/db without executor = %v; want not_configured", err)
	}
}

func TestTurnTextAliases(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	data := &fakeDataExecutor{}
	r.SetDataExecutor(data)

	res, err := r.Execute(ctx, "/compress 12 hello   world", RequestMeta{ChatID: "c1", Context: ContextComposer})
	if err != nil {
		t.Fatalf("/compress: %v", err)
	}
	if res.Kind != ResultToast {
		t.Fatalf("/compress result = %+v", res)
	}
	call := data.calls[len(data.calls)-1]
	want := DataCommand{
		Scope: ScopeChat, Target: "turn", Entry: "12",
		Selector: RowSelector{TurnID: "12"},
		Field:    "compressed_text", HasField: true, Value: "hello world",
	}
	if call.cmd != want {
		t.Fatalf("/compress cmd = %+v; want %+v", call.cmd, want)
	}
	if call.inv.Name != "compress" || call.inv.Meta.ChatID != "c1" {
		t.Fatalf("/compress invocation = %+v", call.inv)
	}

	if _, err := r.Execute(ctx, "/summary 12 a b c", RequestMeta{Context: ContextGenerated}); err != nil {
		t.Fatalf("/summary generated: %v", err)
	}
	call = data.calls[len(data.calls)-1]
	want = DataCommand{
		Scope: ScopeChat, Target: "turn", Entry: "12",
		Selector: RowSelector{TurnID: "12"},
		Field:    "summary", HasField: true, Value: "a b c",
	}
	if call.cmd != want {
		t.Fatalf("/summary cmd = %+v; want %+v", call.cmd, want)
	}
	if call.inv.Meta.Context != ContextGenerated {
		t.Fatalf("/summary meta = %+v", call.inv.Meta)
	}

	if _, err := r.Execute(ctx, "/summary 9 rule text", RequestMeta{Context: ContextRule}); err != nil {
		t.Fatalf("/summary rule: %v", err)
	}

	before := len(data.calls)
	for _, text := range []string{
		"/compress 12",
		"/summary",
		"/compress 12 " + strings.Repeat("x", maxCommandTextRunes+1),
		"/summary 12 " + strings.Repeat("x", maxCommandTextRunes+1),
	} {
		if _, err := r.Execute(ctx, text, RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s = %v; want validation", text, err)
		}
	}
	if len(data.calls) != before {
		t.Fatalf("invalid compress/summary hit executor")
	}

	bare := NewRegistry()
	if _, err := bare.Execute(ctx, "/compress 12 hi", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("/compress without executor = %v; want not_configured", err)
	}
	if _, err := bare.Execute(ctx, "/summary 12 hi", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("/summary without executor = %v; want not_configured", err)
	}
}

func TestLastReplyAlias(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	data := &fakeDataExecutor{}
	r.SetDataExecutor(data)

	// Composer is denied.
	if _, err := r.Execute(ctx, "/lastreply universe hello world", RequestMeta{Context: ContextComposer}); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("/lastreply composer = %v; want forbidden", err)
	}
	if len(data.calls) != 0 {
		t.Fatalf("denied /lastreply hit executor")
	}

	steps := []struct {
		text   string
		meta   RequestMeta
		want   string
		volume string
	}{
		{"/lastreply universe  hello   world ", RequestMeta{ChatID: "c1", Context: ContextGenerated}, "universe", "hello world"},
		{"/lastreply party hi", RequestMeta{ChatID: "c1", Context: ContextRule}, "party", "hi"},
		{"/lastreply m7 member text", RequestMeta{ChatID: "c1", Context: ContextGenerated}, "m7", "member text"},
	}
	for _, step := range steps {
		if _, err := r.Execute(ctx, step.text, step.meta); err != nil {
			t.Fatalf("%s = %v", step.text, err)
		}
		call := data.calls[len(data.calls)-1]
		want := DataCommand{
			Scope: ScopeChat, Target: "turn", Entry: step.want,
			Selector: RowSelector{Owner: step.want, NewestReply: true},
			Field:    "summary", HasField: true, Value: step.volume,
		}
		if call.cmd != want {
			t.Fatalf("%s cmd = %+v; want %+v", step.text, call.cmd, want)
		}
		if call.inv.Name != "lastreply" {
			t.Fatalf("%s invocation name = %q", step.text, call.inv.Name)
		}
	}

	// self/@ address exactly the row the reply committed.
	for _, text := range []string{"/lastreply self mine", "/lastreply @ mine"} {
		meta := RequestMeta{ChatID: "c1", Context: ContextGenerated, Reply: ReplyContext{RowID: "row9", OwnerKind: "party", OwnerMember: "m4"}}
		if _, err := r.Execute(ctx, text, meta); err != nil {
			t.Fatalf("%s = %v", text, err)
		}
		want := DataCommand{
			Scope: ScopeChat, Target: "turn", Entry: "row9",
			Selector: RowSelector{TurnID: "row9"},
			Field:    "summary", HasField: true, Value: "mine",
		}
		if got := data.calls[len(data.calls)-1].cmd; got != want {
			t.Fatalf("%s cmd = %+v; want %+v", text, got, want)
		}
	}

	before := len(data.calls)
	for _, tc := range []struct {
		text string
		meta RequestMeta
	}{
		{"/lastreply user hi", RequestMeta{Context: ContextGenerated}},
		{"/lastreply self hi", RequestMeta{Context: ContextGenerated}},
		{"/lastreply self hi", RequestMeta{Context: ContextGenerated, Reply: ReplyContext{OwnerKind: "universe", TargetKind: "user"}}},
		{"/lastreply @ hi", RequestMeta{Context: ContextRule, Reply: ReplyContext{OwnerKind: "party", OwnerMember: "m4"}}},
		{"/lastreply universe", RequestMeta{Context: ContextGenerated}},
		{"/lastreply universe " + strings.Repeat("x", maxCommandTextRunes+1), RequestMeta{Context: ContextGenerated}},
	} {
		if _, err := r.Execute(ctx, tc.text, tc.meta); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s = %v; want validation", tc.text, err)
		}
	}
	if len(data.calls) != before {
		t.Fatalf("invalid /lastreply hit executor")
	}

	bare := NewRegistry()
	if _, err := bare.Execute(ctx, "/lastreply universe hi", RequestMeta{Context: ContextGenerated}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("/lastreply without executor = %v; want not_configured", err)
	}
}

func TestGeneratedDBRelativeSelectorsNeedReplyRow(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	data := &fakeDataExecutor{}
	r.SetDataExecutor(data)
	suppressed := RequestMeta{ChatID: "c1", Context: ContextGenerated, Reply: ReplyContext{OwnerKind: "universe"}}
	committed := suppressed
	committed.Reply.RowID = "row9"
	composer := RequestMeta{ChatID: "c1", Context: ContextComposer}

	for _, entry := range []string{"lastreply=true,owner=universe", "universe", "back=0", "role=assistant,back=1"} {
		text := "/db chat turn " + entry + " summary hi"
		before := len(data.calls)
		if _, err := r.Execute(ctx, text, suppressed); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("suppressed %s = %v; want validation", text, err)
		}
		if len(data.calls) != before {
			t.Fatalf("suppressed %s hit executor", text)
		}
		for _, meta := range []RequestMeta{committed, composer} {
			if _, err := r.Execute(ctx, text, meta); err != nil {
				t.Fatalf("%s in %+v = %v", text, meta, err)
			}
		}
	}
	for _, entry := range []string{"turn=t1", "user", "role=user,back=1"} {
		if _, err := r.Execute(ctx, "/db chat turn "+entry+" summary hi", suppressed); err != nil {
			t.Fatalf("suppressed selector %s = %v; want accepted", entry, err)
		}
	}
}

func TestValidateShortcut(t *testing.T) {
	r := NewRegistry()
	for _, valid := range []string{"/hi", "/my-cmd", "/a_b1", "/Camel"} {
		if err := r.ValidateShortcut(valid); err != nil {
			t.Fatalf("registry.ValidateShortcut(%q) = %v; want nil", valid, err)
		}
		if err := ValidateShortcut(valid); err != nil {
			t.Fatalf("package ValidateShortcut(%q) = %v; want nil", valid, err)
		}
	}
	for _, invalid := range []string{
		"", "hi", " /hi", "/hi ", "/", "/bad name", "/bad!name", "/bad/name",
		"/db", "/compress", "/summary", "/lastreply", "/image", "/img", "/party", "/search", "/roll", "/store", "/DB",
	} {
		if err := r.ValidateShortcut(invalid); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("registry.ValidateShortcut(%q) = %v; want validation", invalid, err)
		}
		if err := ValidateShortcut(invalid); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("package ValidateShortcut(%q) = %v; want validation", invalid, err)
		}
	}
	if err := r.ValidateShortcut("/custom"); err != nil {
		t.Fatalf("registry ValidateShortcut(/custom) = %v; want nil", err)
	}
	if err := NewRegistry().ValidateShortcut("/custom"); err != nil {
		t.Fatalf("new registry ValidateShortcut(/custom) = %v; want nil", err)
	}
	if err := NewRegistry().ValidateShortcut("/db"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("new registry ValidateShortcut(/db) = %v; want validation", err)
	}
}

func TestActionRegistryRegisterExtract(t *testing.T) {
	ar := NewActionRegistry()
	for _, bad := range []string{"", "  ", "bad tag", "bad.tag", "<x>", "a/b"} {
		if err := ar.Register(ActionTag{Tag: bad}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Register tag %q = %v; want validation", bad, err)
		}
	}
	if err := ar.Register(ActionTag{Tag: " State "}); err != nil {
		t.Fatalf("Register state: %v", err)
	}
	if err := ar.Register(ActionTag{Tag: "STATE"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate tag Register = %v; want validation", err)
	}
	if err := ar.Register(ActionTag{Tag: "expr"}); err != nil {
		t.Fatalf("Register expr: %v", err)
	}
	if err := ar.Register(ActionTag{Tag: "shown", NoStreamHide: true}); err != nil {
		t.Fatalf("Register shown: %v", err)
	}
	if got := strings.Join(ar.Tags(), ","); got != "state,expr,shown" {
		t.Fatalf("Tags = %q; want registration order state,expr,shown", got)
	}

	visible, blocks, spans := ar.Extract("Hello <state> calm </state> world")
	if visible != "Hello  world" || spans != 1 {
		t.Fatalf("Extract simple = %q spans %d", visible, spans)
	}
	if len(blocks) != 1 || blocks[0].Tag != "state" || len(blocks[0].Bodies) != 1 || blocks[0].Bodies[0] != "calm" {
		t.Fatalf("Extract simple blocks = %+v", blocks)
	}

	// Unknown tags stay visible and are not extracted.
	visible, blocks, spans = ar.Extract("Hi <unknown>x</unknown>")
	if visible != "Hi <unknown>x</unknown>" || len(blocks) != 0 || spans != 0 {
		t.Fatalf("unknown tag Extract = %q blocks %+v spans %d", visible, blocks, spans)
	}

	// Blank bodies are dropped but spans still count matched blocks.
	visible, blocks, spans = ar.Extract("A<state>one</state>B<state> </state>C<state>two</state>")
	if visible != "ABC" || spans != 3 {
		t.Fatalf("blank body Extract = %q spans %d", visible, spans)
	}
	if len(blocks) != 1 || len(blocks[0].Bodies) != 2 || blocks[0].Bodies[0] != "one" || blocks[0].Bodies[1] != "two" {
		t.Fatalf("blank body blocks = %+v", blocks)
	}

	// Deterministic registration order regardless of reply order.
	visible, blocks, spans = ar.Extract("x <expr>e</expr> <state>s</state>")
	if visible != "x" || spans != 2 || len(blocks) != 2 {
		t.Fatalf("order Extract = %q blocks %+v spans %d", visible, blocks, spans)
	}
	if blocks[0].Tag != "state" || blocks[1].Tag != "expr" {
		t.Fatalf("block order = %+v; want registration order state,expr", blocks)
	}

	// Case-insensitive across newlines and outer trim.
	visible, blocks, spans = ar.Extract("  <STATE>line1\nline2</state>  ")
	if visible != "" || spans != 1 || len(blocks) != 1 || blocks[0].Bodies[0] != "line1\nline2" {
		t.Fatalf("case/newline Extract = %q blocks %+v spans %d", visible, blocks, spans)
	}

	// NoStreamHide still strips from stored visible text.
	visible, blocks, spans = ar.Extract("A<shown>keep</shown>B")
	if visible != "AB" || spans != 1 || len(blocks) != 1 || blocks[0].Tag != "shown" {
		t.Fatalf("NoStreamHide Extract = %q blocks %+v spans %d", visible, blocks, spans)
	}

	// Case-insensitive canonical matcher.
	re := TagPattern("state")
	match := re.FindStringSubmatch("<STATE>a\nb</State>")
	if len(match) != 2 || match[1] != "a\nb" {
		t.Fatalf("TagPattern match = %#v", match)
	}
	if !(ActionTag{Tag: "state"}).Pattern().MatchString("<state>x</state>") {
		t.Fatalf("ActionTag.Pattern did not match")
	}
}

func TestActionRegistryProcess(t *testing.T) {
	type applied struct {
		tag     string
		payload any
	}
	var order []applied
	ar := NewActionRegistry()
	parseErr := apperr.Validation("parse failure", "parse")
	applyErr := apperr.Validation("apply failure", "apply")
	gateErr := apperr.Forbidden("gate failure")

	must := func(tag ActionTag) {
		if err := ar.Register(tag); err != nil {
			t.Fatalf("Register %q: %v", tag.Tag, err)
		}
	}
	must(ActionTag{Tag: "first", Apply: func(_ context.Context, _ ActionRequest, payload any) error {
		order = append(order, applied{tag: "first", payload: payload})
		return nil
	}})
	must(ActionTag{Tag: "mainonly", MainOnly: true, Apply: func(_ context.Context, _ ActionRequest, payload any) error {
		order = append(order, applied{tag: "mainonly", payload: payload})
		return nil
	}})
	must(ActionTag{Tag: "gated", Gate: func(req ActionRequest) error {
		if req.Member == "deny" {
			return gateErr
		}
		return nil
	}, Apply: func(_ context.Context, _ ActionRequest, payload any) error {
		order = append(order, applied{tag: "gated", payload: payload})
		return nil
	}})
	must(ActionTag{Tag: "parsefail", Parse: func([]string) (any, error) { return nil, parseErr },
		Apply: func(_ context.Context, _ ActionRequest, payload any) error {
			order = append(order, applied{tag: "parsefail", payload: payload})
			return nil
		}})
	must(ActionTag{Tag: "applyfail", Apply: func(_ context.Context, _ ActionRequest, _ any) error {
		order = append(order, applied{tag: "applyfail"})
		return applyErr
	}})
	must(ActionTag{Tag: "strip"})

	text := "hi <first>one</first><mainonly>m</mainonly><gated>g</gated>" +
		"<parsefail>p</parsefail><applyfail>f</applyfail><strip>s</strip>"
	res := ar.Process(context.Background(), text, ActionRequest{ChatID: "c1", Main: false, Member: "deny"})
	if res.Visible != "hi" {
		t.Fatalf("Process visible = %q; want hi", res.Visible)
	}
	if res.Retractions != 6 {
		t.Fatalf("Process retractions = %d; want 6", res.Retractions)
	}
	if len(res.Blocks) != 6 {
		t.Fatalf("Process blocks = %+v; want all 6 recorded", res.Blocks)
	}
	if len(res.Errors) != 3 {
		t.Fatalf("Process errors = %v; want gate/parse/apply (3)", res.Errors)
	}
	if !errors.Is(res.Errors[0], gateErr) || !errors.Is(res.Errors[1], parseErr) || !errors.Is(res.Errors[2], applyErr) {
		t.Fatalf("Process error order = %v", res.Errors)
	}
	if len(order) != 2 || order[0].tag != "first" || order[1].tag != "applyfail" {
		t.Fatalf("Process applied = %+v; want first then applyfail", order)
	}
	bodies, ok := order[0].payload.([]string)
	if !ok || len(bodies) != 1 || bodies[0] != "one" {
		t.Fatalf("Process default payload = %#v; want [one]", order[0].payload)
	}

	// MainOnly and gate pass when Main is true and gate allows.
	order = nil
	res = ar.Process(context.Background(), "<mainonly>m</mainonly><gated>g</gated>",
		ActionRequest{ChatID: "c1", Main: true, Member: "ok"})
	if res.Visible != "" || len(res.Errors) != 0 {
		t.Fatalf("Process main=true = %+v", res)
	}
	if len(order) != 2 || order[0].tag != "mainonly" || order[1].tag != "gated" {
		t.Fatalf("Process main=true applied = %+v", order)
	}

	// Parse payload and multi-body aggregation.
	var gotPayload any
	var stringParser *ActionRegistry = NewActionRegistry()
	if err := stringParser.Register(ActionTag{
		Tag: "parsed",
		Parse: func(bodies []string) (any, error) {
			return strings.ToUpper(strings.Join(bodies, ",")), nil
		},
		Apply: func(_ context.Context, _ ActionRequest, payload any) error {
			gotPayload = payload
			return nil
		},
	}); err != nil {
		t.Fatalf("Register parsed: %v", err)
	}
	res = stringParser.Process(context.Background(), "<parsed>a</parsed><parsed>b</parsed>", ActionRequest{})
	if gotPayload != "A,B" || len(res.Errors) != 0 {
		t.Fatalf("parsed payload = %#v errors %v", gotPayload, res.Errors)
	}

	// Blank body span still retracts but has no block/dispatch.
	if err := ar.Register(ActionTag{Tag: "blank"}); err != nil {
		t.Fatalf("Register blank: %v", err)
	}
	res = ar.Process(context.Background(), "A<blank></blank>B", ActionRequest{})
	if res.Visible != "AB" || res.Retractions != 1 || len(res.Blocks) != 0 || len(res.Errors) != 0 {
		t.Fatalf("blank body Process = %+v; want visible AB retractions 1 no blocks", res)
	}
}

func TestActionRegistryStreamGate(t *testing.T) {
	ar := NewActionRegistry()
	if err := ar.Register(ActionTag{Tag: "state"}); err != nil {
		t.Fatalf("Register state: %v", err)
	}
	if err := ar.Register(ActionTag{Tag: "shown", NoStreamHide: true}); err != nil {
		t.Fatalf("Register shown: %v", err)
	}

	cases := []struct {
		name    string
		partial string
		visible string
		hidden  bool
	}{
		{"plain", "Hello", "Hello", false},
		{"complete span", "Hello <state>calm</state> world", "Hello  world", true},
		{"unclosed trailing", "Hello <state>calm", "Hello ", true},
		{"case insensitive", "Hello <STATE>calm</STATE> world", "Hello  world", true},
		{"multiple spans and unclosed", "<state>a</state> <state>b", " ", true},
		{"unknown complete stays", "Hi <unknown>x</unknown>", "Hi <unknown>x</unknown>", false},
		{"unknown open stays", "Hi <other>open", "Hi <other>open", false},
		{"no stream hide stays", "Hi <shown>body</shown>", "Hi <shown>body</shown>", false},
		{"mixed no-stream-hide and hidden", "<shown>body</shown> <state>hidden</state> tail", "<shown>body</shown>  tail", true},
		{"multiple complete", "before <state>a</state> middle <state>b</state> after", "before  middle  after", true},
		{"prefix name not hidden", "Hi <statex>foo</statex>", "Hi <statex>foo</statex>", false},
		{"close without open stays", "Hi </state> there", "Hi </state> there", false},
	}
	for _, tc := range cases {
		visible, hidden := ar.StreamGate(tc.partial)
		if visible != tc.visible || hidden != tc.hidden {
			t.Fatalf("%s: StreamGate(%q) = %q, %v; want %q, %v",
				tc.name, tc.partial, visible, hidden, tc.visible, tc.hidden)
		}
	}
}

func TestTransformResponse(t *testing.T) {
	ctx := context.Background()

	// Action tags are stripped before response rules run; unknown tags remain.
	ar := NewActionRegistry()
	if err := ar.Register(ActionTag{Tag: "state"}); err != nil {
		t.Fatalf("Register state: %v", err)
	}
	engine := compileResponseEngine(t, regex.Rule{
		Name:    "collapse",
		Targets: []string{regex.TargetToUserResponse},
		Find:    `A\s+B`,
		Replace: "AB",
	})
	out := TransformResponse(ResponseTransform{Regex: engine, Actions: ar}, ResponseInput{
		Text:   "  A <state>x</state> B  ",
		Target: regex.TargetToUserResponse,
		Final:  true,
	})
	if out.Text != "AB" {
		t.Fatalf("strip-before-regex Text = %q; want AB", out.Text)
	}
	if out.Retractions != 1 {
		t.Fatalf("strip-before-regex retractions = %d; want 1", out.Retractions)
	}
	if len(out.Commands) != 0 || len(out.Errors) != 0 {
		t.Fatalf("strip-before-regex commands/errors = %v/%v", out.Commands, out.Errors)
	}

	// Unknown tags stay visible; retraction counts only registered spans and
	// only on the final pass.
	text := "A<state>1</state>B<state>2</state>C<other>k</other>"
	final := TransformResponse(ResponseTransform{Actions: ar}, ResponseInput{Text: text, Final: true})
	if final.Text != "ABC<other>k</other>" || final.Retractions != 2 {
		t.Fatalf("final transform = %+v; want visible ABC<other>k</other> retractions 2", final)
	}
	if len(final.Blocks) != 1 || final.Blocks[0].Tag != "state" ||
		strings.Join(final.Blocks[0].Bodies, ",") != "1,2" {
		t.Fatalf("final blocks = %+v", final.Blocks)
	}
	partial := TransformResponse(ResponseTransform{Actions: ar}, ResponseInput{Text: text, Final: false})
	if partial.Text != "ABC<other>k</other>" || partial.Retractions != 0 {
		t.Fatalf("partial transform = %+v; want retractions 0", partial)
	}

	// Response regex runs once (single pass) and rewrites the visible text.
	onceEngine := compileResponseEngine(t, regex.Rule{
		Name:    "once",
		Targets: []string{regex.TargetToUserResponse},
		Find:    "a",
		Replace: "aa",
	})
	once := TransformResponse(ResponseTransform{Regex: onceEngine, Actions: ar}, ResponseInput{
		Text: "a <state>x</state> a", Target: regex.TargetToUserResponse, Final: true,
	})
	if once.Text != "aa  aa" {
		t.Fatalf("single-pass Text = %q; want 'aa  aa'", once.Text)
	}

	// Partial pass skips boundary rules; final pass applies them.
	boundaryEngine := compileResponseEngine(t, regex.Rule{
		Name:          "span",
		Targets:       []string{regex.TargetToUserResponse},
		BoundaryBegin: `<span>`,
		BoundaryEnd:   `</span>`,
		Find:          "foo",
		Replace:       "bar",
	})
	partialBoundary := TransformResponse(ResponseTransform{Regex: boundaryEngine}, ResponseInput{
		Text: "<span>foo</span>", Target: regex.TargetToUserResponse, Final: false,
	})
	if partialBoundary.Text != "<span>foo</span>" {
		t.Fatalf("partial boundary Text = %q; want unchanged", partialBoundary.Text)
	}
	finalBoundary := TransformResponse(ResponseTransform{Regex: boundaryEngine}, ResponseInput{
		Text: "<span>foo</span>", Target: regex.TargetToUserResponse, Final: true,
	})
	if finalBoundary.Text != "<span>bar</span>" {
		t.Fatalf("final boundary Text = %q; want rewritten", finalBoundary.Text)
	}

	// Regex commands are collected and expanded with $1.
	cmdEngine := compileResponseEngine(t, regex.Rule{
		Name:        "note",
		Targets:     []string{regex.TargetToUserResponse},
		Find:        `NOTE:(.*)`,
		Replace:     "",
		Command:     "/summary 1 $1",
		CaptureOnce: false,
	})
	regexOut := TransformResponse(ResponseTransform{Regex: cmdEngine}, ResponseInput{
		Text: "Hello\nNOTE:secret plan", Target: regex.TargetToUserResponse, Final: true,
	})
	if regexOut.Text != "Hello" {
		t.Fatalf("regex command Text = %q; want Hello", regexOut.Text)
	}
	if len(regexOut.Commands) != 1 || regexOut.Commands[0] != "/summary 1 secret plan" {
		t.Fatalf("regex commands = %v", regexOut.Commands)
	}

	// Regex commands come first, then action block commands in registration
	// order; macro expansion applies exactly once per command.
	ar2 := NewActionRegistry()
	if err := ar2.Register(ActionTag{Tag: "db", Commands: true}); err != nil {
		t.Fatalf("Register db: %v", err)
	}
	if err := ar2.Register(ActionTag{Tag: "state"}); err != nil {
		t.Fatalf("Register state: %v", err)
	}
	ar2Engine := compileResponseEngine(t, regex.Rule{
		Name:    "note",
		Targets: []string{regex.TargetToUserResponse},
		Find:    `NOTE:(.*)`,
		Replace: "",
		Command: "  /cmd $1  ",
	})
	expandCalls := 0
	expand := func(text string) string {
		expandCalls++
		return strings.ReplaceAll(text, "x", "yx")
	}
	combined := TransformResponse(ResponseTransform{Regex: ar2Engine, Actions: ar2}, ResponseInput{
		Text:                "Clean <db>  db x  </db> NOTE:x <state>s</state>",
		Target:              regex.TargetToUserResponse,
		Final:               true,
		ExpandCommandMacros: expand,
	})
	if combined.Text != "Clean" {
		t.Fatalf("combined Text = %q; want Clean", combined.Text)
	}
	if len(combined.Commands) != 2 || combined.Commands[0] != "/cmd yx" || combined.Commands[1] != "db yx" {
		t.Fatalf("combined commands = %v; want [/cmd yx, db yx] one-pass expanded", combined.Commands)
	}
	if expandCalls != 2 {
		t.Fatalf("ExpandCommandMacros calls = %d; want 2 (one per command)", expandCalls)
	}
	if combined.Retractions != 2 {
		t.Fatalf("combined retractions = %d; want 2", combined.Retractions)
	}
	if len(combined.Blocks) != 2 || combined.Blocks[0].Tag != "db" || combined.Blocks[1].Tag != "state" {
		t.Fatalf("combined blocks = %+v", combined.Blocks)
	}
	if len(combined.Errors) != 0 {
		t.Fatalf("combined errors = %v; want none", combined.Errors)
	}

	// Blank macro expansion output is dropped.
	dropOut := TransformResponse(ResponseTransform{Actions: ar2}, ResponseInput{
		Text:                "<db>  body  </db>",
		Final:               true,
		ExpandCommandMacros: func(string) string { return "   " },
	})
	if len(dropOut.Commands) != 0 {
		t.Fatalf("blank expanded commands = %v; want none", dropOut.Commands)
	}

	// TransformResponse never dispatches handlers; Blocks are post-commit input.
	applied := false
	ar3 := NewActionRegistry()
	if err := ar3.Register(ActionTag{Tag: "act", Apply: func(context.Context, ActionRequest, any) error {
		applied = true
		return nil
	}}); err != nil {
		t.Fatalf("Register act: %v", err)
	}
	noDispatch := TransformResponse(ResponseTransform{Actions: ar3}, ResponseInput{
		Text: "Text <act>body</act>", Final: true,
	})
	if applied {
		t.Fatalf("TransformResponse dispatched action handler")
	}
	if len(noDispatch.Blocks) != 1 || len(noDispatch.Errors) != 0 {
		t.Fatalf("noDispatch output = %+v", noDispatch)
	}
	processed := ar3.Process(ctx, "Text <act>body</act>", ActionRequest{ChatID: "c1", Main: true})
	if !applied || processed.Visible != "Text" {
		t.Fatalf("Process after transform applied=%v visible=%q", applied, processed.Visible)
	}
}

// TestTransformResponseAllowBlockCommands pins the block-command filter: a
// suppressed tag body contributes no command, while nil includes it and regex
// commands are never filtered.
func TestTransformResponseAllowBlockCommands(t *testing.T) {
	ar := NewActionRegistry()
	if err := ar.Register(ActionTag{Tag: "db", Commands: true}); err != nil {
		t.Fatalf("Register db: %v", err)
	}
	engine := compileResponseEngine(t, regex.Rule{
		Name:    "note",
		Targets: []string{regex.TargetToUserResponse},
		Find:    `NOTE:(.*)`,
		Replace: "",
		Command: "/summary 1 $1",
	})
	text := "Hello <db>/db chat turn x summary hidden</db> NOTE:keep"

	blocked := TransformResponse(ResponseTransform{Regex: engine, Actions: ar}, ResponseInput{
		Text: text, Target: regex.TargetToUserResponse, Final: true,
		AllowBlockCommands: func(tag string) bool { return tag != "db" },
	})
	if blocked.Text != "Hello  " && blocked.Text != "Hello" {
		t.Fatalf("blocked Text = %q, want Hello with tag stripped", blocked.Text)
	}
	if len(blocked.Commands) != 1 || blocked.Commands[0] != "/summary 1 keep" {
		t.Fatalf("blocked commands = %v, want only regex command", blocked.Commands)
	}
	if len(blocked.Blocks) != 1 || blocked.Blocks[0].Tag != "db" {
		t.Fatalf("blocked blocks = %+v, want db block still reported", blocked.Blocks)
	}

	included := TransformResponse(ResponseTransform{Regex: engine, Actions: ar}, ResponseInput{
		Text: text, Target: regex.TargetToUserResponse, Final: true,
	})
	if len(included.Commands) != 2 ||
		included.Commands[0] != "/summary 1 keep" ||
		included.Commands[1] != "/db chat turn x summary hidden" {
		t.Fatalf("included commands = %v", included.Commands)
	}
}
