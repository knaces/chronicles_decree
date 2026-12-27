package commands

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/pictures"
)

type storeCall struct {
	cmd StoreCommand
	inv Invocation
}

type fakeStoreExecutor struct {
	calls  []storeCall
	result Result
	err    error
	// declared maps a card command name to its namespace.
	declared map[string]StoreBinding
	values   map[string]any
}

func (f *fakeStoreExecutor) ResolveDeclared(_ context.Context, _, _, name string) (StoreBinding, bool, error) {
	binding, ok := f.declared[strings.ToLower(name)]
	return binding, ok, nil
}

func (f *fakeStoreExecutor) Galleries(context.Context, string, string) ([]pictures.Gallery, error) {
	return nil, nil
}

func (f *fakeStoreExecutor) StoreValues(context.Context, string, string) (map[string]any, error) {
	return f.values, f.err
}

func (f *fakeStoreExecutor) ExecuteStore(_ context.Context, cmd StoreCommand, inv Invocation) (Result, error) {
	f.calls = append(f.calls, storeCall{cmd: cmd, inv: inv})
	if f.err != nil {
		return Result{}, f.err
	}
	if f.result.Kind == "" {
		return Result{Kind: ResultToast, Message: "ok"}, nil
	}
	return f.result, nil
}

func TestStoreReservedAndRegistrySeam(t *testing.T) {
	r := NewRegistry()
	found := false
	for _, name := range r.ReservedNames() {
		if name == "store" {
			found = true
		}
	}
	if !found {
		t.Fatal("ReservedNames missing store")
	}
	if err := r.ValidateShortcut("/store"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("registry.ValidateShortcut(/store) = %v; want validation", err)
	}
	if err := r.ValidateShortcut("/STORE"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("registry.ValidateShortcut(/STORE) = %v; want validation", err)
	}
	if err := ValidateShortcut("/store"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("package ValidateShortcut(/store) = %v; want validation", err)
	}
	if err := r.ValidateShortcut("/storex"); err != nil {
		t.Fatalf("registry.ValidateShortcut(/storex) = %v; want nil", err)
	}
	ctx := context.Background()
	for _, c := range []Context{ContextComposer, ContextGenerated, ContextRule} {
		if _, err := r.Execute(ctx, "/store demo stats hero get", RequestMeta{ChatID: "c1", Context: c}); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("/store %s without executor = %v; want not_configured", c, err)
		}
	}

	fake := &fakeStoreExecutor{}
	r.SetStoreExecutor(fake)
	before := len(fake.calls)
	if _, err := r.Execute(ctx, "/store demo stats hero bogus 1", RequestMeta{ChatID: "c1", Context: ContextComposer}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid /store = %v; want validation", err)
	}
	if len(fake.calls) != before {
		t.Fatal("invalid /store reached executor")
	}
	res, err := r.Execute(ctx, "  /store demo stats hero set --rev 0 {\"hp\": 10}  ",
		RequestMeta{ChatID: "c9", Context: ContextGenerated})
	if err != nil || res.Kind != ResultToast || res.Message != "ok" {
		t.Fatalf("/store set = %+v, %v", res, err)
	}
	if len(fake.calls) != before+1 {
		t.Fatalf("executor calls = %d, want %d", len(fake.calls), before+1)
	}
	call := fake.calls[len(fake.calls)-1]
	if call.cmd.ExtUID != "demo" || call.cmd.Namespace != "stats" || call.cmd.Entry != "hero" ||
		call.cmd.Action != StoreActionSet || call.cmd.ExpectedRevision != 0 ||
		string(call.cmd.Value) != `{"hp": 10}` {
		t.Fatalf("executor cmd = %+v value=%s", call.cmd, string(call.cmd.Value))
	}
	if call.inv.Name != "store" || call.inv.Meta.ChatID != "c9" || call.inv.Meta.Context != ContextGenerated {
		t.Fatalf("executor inv = %+v", call.inv)
	}

	// A large JSON value passes through the registry unmodified; the parser
	// caps metadata tokens only.
	bigValue := `{"hp": 10, "note": "` + strings.Repeat("x", 70*1024) + `"}`
	before = len(fake.calls)
	if _, err := r.Execute(ctx, "/store demo stats hero set "+bigValue,
		RequestMeta{ChatID: "c9", Context: ContextGenerated}); err != nil {
		t.Fatalf("/store large set = %v", err)
	}
	if len(fake.calls) != before+1 {
		t.Fatalf("large set calls = %d, want %d", len(fake.calls), before+1)
	}
	call = fake.calls[len(fake.calls)-1]
	if string(call.cmd.Value) != bigValue {
		t.Fatalf("large value truncated: len=%d want %d", len(call.cmd.Value), len(bigValue))
	}
}

func TestParseStoreCommand(t *testing.T) {
	cmd, err := ParseStoreCommand("demo stats hero get")
	if err != nil {
		t.Fatalf("parse get: %v", err)
	}
	if cmd.ExtUID != "demo" || cmd.Namespace != "stats" || cmd.Entry != "hero" ||
		cmd.Action != StoreActionGet || cmd.ExpectedRevision != -1 || len(cmd.Value) != 0 {
		t.Fatalf("get cmd = %+v", cmd)
	}

	cmd, err = ParseStoreCommand("demo stats hero delete")
	if err != nil {
		t.Fatalf("parse delete: %v", err)
	}
	if cmd.Action != StoreActionDelete || cmd.ExpectedRevision != -1 {
		t.Fatalf("delete cmd = %+v", cmd)
	}
	cmd, err = ParseStoreCommand("demo stats hero DELETE --rev 3")
	if err != nil || cmd.Action != StoreActionDelete || cmd.ExpectedRevision != 3 {
		t.Fatalf("delete --rev = %+v, %v", cmd, err)
	}

	cmd, err = ParseStoreCommand(`demo stats hero set {"hp": 10, "mood": "a  b"}`)
	if err != nil {
		t.Fatalf("parse set: %v", err)
	}
	if cmd.Action != StoreActionSet || cmd.ExpectedRevision != -1 ||
		string(cmd.Value) != `{"hp": 10, "mood": "a  b"}` {
		t.Fatalf("set cmd = %+v value=%s", cmd, string(cmd.Value))
	}
	cmd, err = ParseStoreCommand(`demo stats hero set --rev 0 {"hp":10}`)
	if err != nil || cmd.ExpectedRevision != 0 || string(cmd.Value) != `{"hp":10}` {
		t.Fatalf("set --rev 0 = %+v, %v", cmd, err)
	}
	cmd, err = ParseStoreCommand(`demo stats hero set --rev 7 [1, 2]`)
	if err != nil || cmd.ExpectedRevision != 7 || string(cmd.Value) != `[1, 2]` {
		t.Fatalf("set --rev 7 array = %+v, %v", cmd, err)
	}

	// Large set values are not bounded by the command text cap; the store caps
	// and HTTP request body cap bound them.
	bigValue := `{"hp": 10, "note": "` + strings.Repeat("x", 68*1024) + `"}`
	cmd, err = ParseStoreCommand("demo stats hero set --rev 2 " + bigValue)
	if err != nil {
		t.Fatalf("parse large set: %v", err)
	}
	if cmd.ExpectedRevision != 2 || string(cmd.Value) != bigValue {
		t.Fatalf("large set cmd rev=%d len=%d; want rev 2 len %d", cmd.ExpectedRevision, len(cmd.Value), len(bigValue))
	}

	invalid := []string{
		"",
		"demo",
		"demo stats",
		"demo stats hero",
		"demo stats hero get extra",
		"demo stats hero delete extra",
		"demo stats hero delete --rev",
		"demo stats hero delete --rev nope",
		"demo stats hero delete --rev 1 extra",
		"demo stats hero set",
		"demo stats hero set --rev",
		"demo stats hero set --rev nope {}",
		`demo stats hero set {"hp": 1} trailing`,
		`demo stats hero set {"hp": }`,
		"demo stats hero nope",
		"demo stats hero set " + strings.Repeat("x", 100),
		// Metadata tokens are individually capped by the command text cap.
		strings.Repeat("a", maxCommandTextRunes+1) + " stats hero get",
		"demo " + strings.Repeat("a", maxCommandTextRunes+1) + " hero get",
		"demo stats " + strings.Repeat("a", maxCommandTextRunes+1) + " get",
		"demo stats hero " + strings.Repeat("a", maxCommandTextRunes+1),
		"demo stats hero delete --rev " + strings.Repeat("9", maxCommandTextRunes+1),
	}
	for _, text := range invalid {
		if _, err := ParseStoreCommand(text); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("ParseStoreCommand(%q) = %v; want validation", text, err)
		}
	}
}

func TestStoreGrammarThroughDBExtAndDeclaredCommands(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	store := &fakeStoreExecutor{declared: map[string]StoreBinding{
		"hp":  {ExtUID: "demo.stats", Namespace: "stats"},
		"img": {ExtUID: "demo.stats", Namespace: "stats"},
	}}
	r.SetStoreExecutor(store)
	meta := RequestMeta{ChatID: "c1", Context: ContextGenerated}

	for _, tc := range []struct{ text, declared string }{
		{`/db ext demo.stats stats hero set --rev 2 {"note": "a  b"}`, ""},
		{`/HP hero set --rev 2 {"note": "a  b"}`, "hp"},
		{`/hp "hero" set --rev 2 {"note": "a  b"}`, "hp"},
	} {
		if _, err := r.Execute(ctx, tc.text, meta); err != nil {
			t.Fatalf("%s: %v", tc.text, err)
		}
		cmd := store.calls[len(store.calls)-1].cmd
		if cmd.ExtUID != "demo.stats" || cmd.Namespace != "stats" || cmd.Entry != "hero" ||
			cmd.Action != StoreActionSet || cmd.ExpectedRevision != 2 ||
			string(cmd.Value) != `{"note": "a  b"}` || cmd.Declared != tc.declared {
			t.Fatalf("%s parsed as %+v", tc.text, cmd)
		}
	}

	// A registered name wins, an undeclared one stays unknown, and a declared
	// command needs a chat.
	calls := len(store.calls)
	if _, err := r.Execute(ctx, "/img hero get", meta); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("/img = %v; want the built-in image command", err)
	}
	for _, m := range []struct {
		text string
		meta RequestMeta
	}{{"/mood hero get", meta}, {"/hp hero get", RequestMeta{Context: ContextComposer}}} {
		if _, err := r.Execute(ctx, m.text, m.meta); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s = %v; want validation", m.text, err)
		}
	}
	if len(store.calls) != calls {
		t.Fatal("rejected command reached the store")
	}
}

func TestStoreQuotedEntryNames(t *testing.T) {
	ctx := context.Background()
	r := NewRegistry()
	store := &fakeStoreExecutor{declared: map[string]StoreBinding{"item": {ExtUID: "demo.bag", Namespace: "items"}}}
	r.SetStoreExecutor(store)
	meta := RequestMeta{ChatID: "c1", Context: ContextGenerated}
	for _, prefix := range []string{"/store demo.bag items ", "/db ext demo.bag items ", "/item "} {
		for text, want := range map[string]string{
			`"healing potion" set {"qty": 2}`:         "healing potion",
			`"6\" nail" set {"qty": 2}`:               `6" nail`,
			`{{= json("Bram's \"old\" key") }} set 1`: `Bram's "old" key`,
			`/if true :: PREFIX"red key" set 1`:       "red key",
			"rope set 1":                              "rope",
			`"half set 1`:                             `"half`,
			`"a"b set 1`:                              `"a"b`,
			`"C:\x" set 1`:                            `"C:\x"`,
			"\"long  gap\"\n\tdelete --rev 3":         "long  gap",
			"  \"healing potion\" get":                "healing potion",
		} {
			command := prefix + text
			if strings.HasPrefix(text, "/if") {
				command = strings.Replace(text, "PREFIX", prefix, 1)
			}
			if _, err := r.Execute(ctx, command, meta); err != nil {
				t.Errorf("%s: %v", command, err)
				continue
			}
			if got := store.calls[len(store.calls)-1].cmd.Entry; got != want {
				t.Errorf("%s: entry %q, want %q", command, got, want)
			}
		}
	}
	for _, text := range []string{`demo.bag items healing potion get`, `demo.bag items "healing potion"`,
		`demo.bag items "` + strings.Repeat("a", maxCommandTextRunes+1) + `" get`} {
		if _, err := ParseStoreCommand(text); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%.60s = %v; want validation", text, err)
		}
	}
}
