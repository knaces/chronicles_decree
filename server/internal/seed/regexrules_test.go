package seed_test

import (
	"path/filepath"
	"slices"
	"testing"

	"chronicles-decree/server/internal/config"
)

const responseRules = "prompting.regex.response"

func TestRegexRulesAreRestoredOneByOne(t *testing.T) {
	e := setupEnvFrom(t, filepath.Join("..", "..", "defaults"))
	if _, err := e.m.ApplyMissing(e.ctx); err != nil {
		t.Fatal(err)
	}
	const reword, image = responseRules + ".reword_replies", responseRules + ".image_tag"
	expect := func(path, want string) {
		t.Helper()
		if got := provMap(t, e.m, e.ctx)[path].Status; got != want {
			t.Fatalf("%s = %q, want %q", path, got, want)
		}
	}
	expect(reword, "seeded")

	// An older profile: no rewording rule, a changed shipped rule, own rules in
	// two lists, one of them without an id.
	mine := map[string]any{"id": "mine", "name": "Mine", "find": "a", "replace": "b", "targets": []any{"to_user_response"}}
	shown := map[string]any{"name": "Shown", "find": "c", "replace": "d", "targets": []any{"shown_reply"}}
	snap, err := e.pc.Get(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := config.GetPath(snap.Values, responseRules)
	old := []any{mine}
	for _, entry := range raw.([]any) {
		rule := entry.(map[string]any)
		switch rule["id"] {
		case "reword_replies":
			continue
		case "image_tag":
			rule["enabled"] = false
		case "preplan_summary":
			delete(rule, "enabled") // the same as true
		}
		old = append(old, rule)
	}
	values, err := config.SetPath(snap.Values, responseRules, old)
	if err != nil {
		t.Fatal(err)
	}
	if values, err = config.SetPath(values, "prompting.regex.display", []any{shown}); err != nil {
		t.Fatal(err)
	}
	if _, err := saveProfile(e, snap.Revision, values); err != nil {
		t.Fatal(err)
	}
	if applied, err := e.m.ApplyMissing(e.ctx); err != nil || len(applied) != 0 {
		t.Fatalf("a rule came by itself: %v, %v", applied, err)
	}
	all := provMap(t, e.m, e.ctx)
	for _, list := range []string{"request", "response", "display"} {
		if _, ok := all["prompting.regex."+list]; ok {
			t.Fatalf("the whole %s list is offered", list)
		}
	}
	expect(reword, "missing")
	expect(image, "edited")
	expect(responseRules+".preplan_summary", "seeded")

	names := func(path string) (out []string) {
		t.Helper()
		snap, err := e.pc.Get(e.ctx)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := config.GetPath(snap.Values, path)
		for _, rule := range raw.([]any) {
			out = append(out, rule.(map[string]any)["name"].(string))
		}
		return out
	}
	want := []string{"Mine", "image_tag", "music_tag", "preplan_summary", "Reword every reply"}
	if _, err := e.m.Reimport(e.ctx, nil, []string{reword}); err != nil {
		t.Fatal(err)
	}
	if got := names(responseRules); !slices.Equal(got, want) {
		t.Fatalf("rules = %v", got)
	}
	expect(reword, "seeded")
	expect(image, "edited")
	if _, err := e.m.Reimport(e.ctx, nil, []string{responseRules}); err == nil {
		t.Fatal("the whole list can still be replaced")
	}

	if _, err := e.m.Reimport(e.ctx, []string{"prompting"}, nil); err != nil {
		t.Fatal(err)
	}
	expect(image, "seeded")
	if got := names(responseRules); !slices.Equal(got, want) {
		t.Fatalf("after the whole unit = %v", got)
	}
	if got := names("prompting.regex.display"); !slices.Equal(got, []string{"Shown"}) {
		t.Fatalf("shown rules = %v", got)
	}
}
