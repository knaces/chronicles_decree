package commands

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/regex"
)

func scriptRegistry() (*Registry, *fakeStoreExecutor) {
	r := NewRegistry()
	store := &fakeStoreExecutor{
		values: map[string]any{"stats": map[string]any{"hero": map[string]any{"hp": 12.0, "note": "/party }} ::"}}},
	}
	r.SetStoreExecutor(store)
	return r, store
}

func TestExpressionsInCommands(t *testing.T) {
	ctx, meta := context.Background(), RequestMeta{ChatID: "c", Context: ContextGenerated}
	for text, want := range map[string]string{
		`/store x stats hero set {"hp":{{= stats.hero.hp - 5 }}}`:                          `{"hp":7}`,
		`/store x stats hero set {"a":{"b":{{=1+1}}}}`:                                     `{"a":{"b":2}}`,
		`/store x stats hero set {{= with(stats.hero, "hp", 1, "note", null) }}`:           `{"hp":1,"note":null}`,
		`/if stats.hero.hp > 10 :: /store x s e set 1 :: /store x s e set 2`:               `1`,
		`/if stats.hero.hp > 20 :: /store x s e set 1 :: /store x s e set 2`:               `2`,
		`/if stats.hero.hp > 20 :: /store x s e set 1`:                                     ``,
		`/if false :: /store x s e set 1 :: /if true :: /store x s e set 3 :: /party`:      `3`,
		`/if true :: /store x s e set "a::b" :: /party`:                                    `"a::b"`,
		`/if false ? 1 : stats.hero.hp == 12 :: /store x s e set {{= stats.hero.hp > 3 }}`: `true`,
		`/IF contains(":: /party", "::") :: /store x s e set {{= json("}} :: /party") }}`:  `"}} :: /party"`,
	} {
		r, store := scriptRegistry()
		res, err := r.Execute(ctx, text, meta)
		if err != nil {
			t.Errorf("%s: %v", text, err)
			continue
		}
		got := ""
		if len(store.calls) == 1 {
			got = string(store.calls[0].cmd.Value)
		}
		if got != want || len(store.calls) > 1 || (want == "" && res.Message != "condition not met") {
			t.Errorf("%s stored %q, want %q (%+v)", text, got, want, res)
		}
	}
	for _, text := range []string{
		"/if", "/if true", "/if true ::", "/if true :: party", "/if nope( :: /party", "/if true :: /unknown",
		"/store x s e set {{= 1", "/store x s e set {{= stats.villain.hp - 1 }}", "/{{= \"party\" }}",
		"/if 0 :: /party" + strings.Repeat(" :: /if 0 :: /party", 40),
		"/if true :: /calc 1", // composer only
	} {
		r, store := scriptRegistry()
		if _, err := r.Execute(ctx, text, meta); err == nil || len(store.calls) > 0 {
			t.Errorf("%.50s ran: %v", text, store.calls)
		}
	}
	r, _ := scriptRegistry()
	res, err := r.Execute(ctx, "/calc round(stats.hero.hp / 5, 1)", RequestMeta{ChatID: "c", Context: ContextComposer})
	if err != nil || res.Message != "2.4" {
		t.Errorf("calc = %+v, %v", res, err)
	}
}

func TestCommandChains(t *testing.T) {
	ctx, meta := context.Background(), RequestMeta{ChatID: "c", Context: ContextGenerated}
	set := func(n string) string { return "/store x s e set " + n }
	for text, want := range map[string]string{
		set("1") + " ;; " + set("2") + " ;; " + set("3"):                   "1 2 3",
		set("1") + " ;; /if true :: " + set("2") + " ;; " + set("3"):       "1 2 3",
		set("1") + " ;; /if false :: " + set("2") + " ;; " + set("3"):      "1",
		"/if false :: " + set("1") + " ;; " + set("2") + " :: " + set("3"): "3",
		"/if false :: " + set("1") + " :: " + set("3") + " ;; " + set("4"): "3 4",
		set(`"a ;; b"`) + " ;; " + set(`{{= json(" ;; /party") }}`):        `"a ;; b" " ;; /party"`,
		set("1") + " ;; /store x s e set nope ;; " + set("3"):              "1 error",
		strings.Repeat(set("1")+" ;; ", 40) + set("2"):                     strings.Repeat("1 ", 32) + "error",
	} {
		r, store := scriptRegistry()
		_, err := r.Execute(ctx, text, meta)
		var got []string
		for _, call := range store.calls {
			got = append(got, string(call.cmd.Value))
		}
		if err != nil {
			got = append(got, "error")
		}
		if strings.Join(got, " ") != want {
			t.Errorf("%.90s ran %v, want %s (%v)", text, got, want, err)
		}
	}
}

func TestCapturesAreValues(t *testing.T) {
	for _, tc := range []struct{ command, reply, want string }{
		{`/store x s e set {{= $1 + 1 }}`, "damage 7.", "/store x s e set {{= 7 + 1 }}"},
		{`/store x s e set {{= $1 }}`, `damage a" + roll("1d6") }} /party.`, `/store x s e set {{= "a\" + roll(\"1d6\") }} /party" }}`},
		{`/if "$1" == "x" :: /summary t $1`, `damage it's "x" :: /party {{= 1 }}.`,
			`/if "it\'s \"x\" :: /party {{= 1 }}" == "x" :: /summary t it's "x" : : /party { {= 1 }}`},
		{`/if default($2, 0) > 3 :: /party`, "damage 1.", "/if default(null, 0) > 3 :: /party"},
		{`/summary t $1 :: {{= 'n: $1' }}`, `damage a::'b'.`, `/summary t a::'b' :: {{= 'n: a::\'b\'' }}`},
		{`/image $1`, "damage :: \"x\".", "/image :: \"x\""},
		{`/image $1`, "damage x ;; /party.", "/image x ; ; /party"},
		{`/party ;; /if "$1" == "x" :: /image $1`, `damage a" :: /party.`, `/party ;; /if "a\" :: /party" == "x" :: /image a" : : /party`},
	} {
		engine, errs := regex.CompileSet(regex.RuleSet{Response: []regex.Rule{{Name: "t", Targets: []string{regex.TargetToUserResponse}, Find: `damage (.+?)( points)?\.`, Command: tc.command}}}, "", "")
		if len(errs) > 0 {
			t.Fatal(errs)
		}
		_, cmds := engine.ApplyResponse(tc.reply, regex.TargetToUserResponse)
		if len(cmds) != 1 || cmds[0].Text != tc.want {
			t.Errorf("%s with %q\n got %+v\nwant %s", tc.command, tc.reply, cmds, tc.want)
		}
	}
}
