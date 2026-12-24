package macros_test

import (
	"testing"

	"chronicles-decree/server/internal/macros"
)

func TestOnePassNonRecursive(t *testing.T) {
	t.Parallel()

	// A replacement value containing token syntax is emitted verbatim.
	if got := macros.ExpandUser("hi {{user}}", "{{universe}}"); got != "hi {{universe}}" {
		t.Fatalf("ExpandUser recursive = %q", got)
	}
	if got := macros.ExpandParty("with {{party}}", "{{user}}"); got != "with {{user}}" {
		t.Fatalf("ExpandParty recursive = %q", got)
	}
	if got := macros.ExpandUniverse("in {{universe}}", "{{self}}"); got != "in {{self}}" {
		t.Fatalf("ExpandUniverse recursive = %q", got)
	}
	if got := macros.ExpandSelf("{{self}}", "{{party}}"); got != "{{party}}" {
		t.Fatalf("ExpandSelf recursive = %q", got)
	}
	if got := macros.ExpandImageModel("{{image_model}}", "{{user}}"); got != "{{user}}" {
		t.Fatalf("ExpandImageModel recursive = %q", got)
	}

	// The user replacement introduces {{allparty}} after that token was seen
	// in the original text; only the original token expands.
	roster := []string{"Knace", "Mira"}
	got := macros.ExpandAll("{{user}}|{{allparty}}", "{{allparty}}", roster, true)
	if want := "{{allparty}}|Knace, Mira"; got != want {
		t.Fatalf("ExpandAll non-recursive = %q, want %q", got, want)
	}

	// A roster name containing a token is not expanded.
	got = macros.ExpandAll("{{allparty}}|{{user}}", "{{firstnotuser}}", []string{"Knace", "{{user}}"}, true)
	if want := "Knace, {{user}}|{{firstnotuser}}"; got != want {
		t.Fatalf("roster recursive = %q, want %q", got, want)
	}

	ctx := macros.Context{
		User:       "{{universe}}",
		Universe:   "{{self}}",
		Self:       "{{party}}",
		Party:      "{{user}}",
		ImageModel: "{{allparty}}",
		Roster:     []string{"Knace", "Mira"},
		HasUser:    true,
	}
	got = macros.Expand("{{user}}/{{universe}}/{{self}}/{{party}}/{{image_model}}/{{allparty}}", ctx)
	want := "{{universe}}/{{self}}/{{party}}/{{user}}/{{allparty}}/Knace, Mira"
	if got != want {
		t.Fatalf("Expand non-recursive = %q, want %q", got, want)
	}

	// Command macros are one-pass as well.
	got = macros.ExpandCommand("{{a}} {{b}}", map[string]string{
		"a": "{{b}}",
		"b": "final",
	})
	if want := "{{b}} final"; got != want {
		t.Fatalf("ExpandCommand non-recursive = %q, want %q", got, want)
	}
}

func TestMissingContextStaysLiteral(t *testing.T) {
	t.Parallel()

	// {{user}} has no default: blank profile stays literal.
	if got := macros.ExpandUser("hi {{user}}", ""); got != "hi {{user}}" {
		t.Fatalf("ExpandUser empty = %q", got)
	}
	if got := macros.ExpandUser("hi {{user}}", "   "); got != "hi {{user}}" {
		t.Fatalf("ExpandUser blank = %q", got)
	}
	if got := macros.ExpandUser("hi {{user}}", "  Knace  "); got != "hi Knace" {
		t.Fatalf("ExpandUser trim = %q", got)
	}

	if got := macros.ExpandParty("you are {{party}}", ""); got != "you are {{party}}" {
		t.Fatalf("ExpandParty empty = %q", got)
	}
	if got := macros.ExpandParty("you are {{party}}", "  Mira  "); got != "you are Mira" {
		t.Fatalf("ExpandParty trim = %q", got)
	}

	if got := macros.ExpandUniverse("in {{universe}}", ""); got != "in {{universe}}" {
		t.Fatalf("ExpandUniverse empty = %q", got)
	}
	if got := macros.ExpandSelf("{{self}}", ""); got != "{{self}}" {
		t.Fatalf("ExpandSelf empty = %q", got)
	}
	if got := macros.ExpandUniverse("in {{universe}} and {{self}}", "Eldoria"); got !=
		"in Eldoria and {{self}}" {
		t.Fatalf("other tokens untouched = %q", got)
	}

	// Image model has no placeholder fallback.
	if got := macros.ExpandImageModel("draw {{image_model}}", ""); got != "draw {{image_model}}" {
		t.Fatalf("ExpandImageModel empty = %q", got)
	}
	if got := macros.ExpandImageModel("draw {{image_model}}", "  "); got != "draw {{image_model}}" {
		t.Fatalf("ExpandImageModel blank = %q", got)
	}
	if got := macros.ExpandImageModel("draw {{image_model}}", "flux-dev"); got != "draw flux-dev" {
		t.Fatalf("ExpandImageModel = %q", got)
	}

	// Literal preservation around malformed and unknown tokens.
	if got := macros.ExpandUser("{{unknown}} {{user}} {{open", "Knace"); got != "{{unknown}} Knace {{open" {
		t.Fatalf("preserve literal = %q", got)
	}

	// Expand leaves blank context tokens literal in mixed text.
	ctx := macros.Context{Roster: []string{"Knace", "Mira"}, HasUser: true}
	got := macros.Expand("{{user}}|{{universe}}|{{self}}|{{party}}|{{image_model}}", ctx)
	want := "{{user}}|{{universe}}|{{self}}|{{party}}|{{image_model}}"
	if got != want {
		t.Fatalf("Expand missing = %q, want %q", got, want)
	}
}

func TestRosterExpansion(t *testing.T) {
	t.Parallel()

	roster := []string{"Knace", "Mira", "Jax"}
	got := macros.ExpandAll("{{user}} with {{allparty}} / {{allnotuser}} / {{firstnotuser}}", "Knace", roster, true)
	want := "Knace with Knace, Mira, Jax / Mira, Jax / Mira"
	if got != want {
		t.Fatalf("all = %q, want %q", got, want)
	}

	// The user row is positional, not name-matched.
	persona := []string{"Mira", "Jax"}
	got = macros.ExpandAll("{{allparty}}|{{allnotuser}}|{{firstnotuser}}", "Knace", persona, true)
	if want := "Mira, Jax|Jax|Jax"; got != want {
		t.Fatalf("persona = %q, want %q", got, want)
	}

	// No user row: allnotuser and firstnotuser include the first NPC.
	noUser := []string{"Mira", "Jax"}
	got = macros.ExpandAll("{{allparty}}|{{allnotuser}}|{{firstnotuser}}", "Knace", noUser, false)
	if want := "Mira, Jax|Mira, Jax|Mira"; got != want {
		t.Fatalf("no user row = %q, want %q", got, want)
	}

	// Only the user row: allparty expands, allnotuser reads as a
	// companion, firstnotuser stays literal.
	got = macros.ExpandAll("{{allparty}}|{{allnotuser}}|{{firstnotuser}}", "Knace", []string{"Knace"}, true)
	if want := "Knace|a companion|{{firstnotuser}}"; got != want {
		t.Fatalf("solo = %q, want %q", got, want)
	}

	// Empty roster: all roster tokens stay literal.
	got = macros.ExpandAll("{{user}}|{{allparty}}|{{allnotuser}}|{{firstnotuser}}", "Knace", nil, false)
	if want := "Knace|{{allparty}}|{{allnotuser}}|{{firstnotuser}}"; got != want {
		t.Fatalf("no roster = %q, want %q", got, want)
	}
	got = macros.ExpandAll("{{allparty}}|{{allnotuser}}|{{firstnotuser}}", "Knace", []string{}, true)
	if want := "{{allparty}}|{{allnotuser}}|{{firstnotuser}}"; got != want {
		t.Fatalf("empty roster with user = %q, want %q", got, want)
	}

	// Expand applies the same roster rules in its single pass.
	ctx := macros.Context{
		User:    "Knace",
		Roster:  []string{"Knace", "Mira", "Jax"},
		HasUser: true,
	}
	got = macros.Expand("{{user}}: {{allparty}} / {{allnotuser}} / {{firstnotuser}}", ctx)
	if want := "Knace: Knace, Mira, Jax / Mira, Jax / Mira"; got != want {
		t.Fatalf("Expand roster = %q, want %q", got, want)
	}
	ctx.HasUser = false
	ctx.Roster = []string{"Mira", "Jax"}
	got = macros.Expand("{{allnotuser}} / {{firstnotuser}}", ctx)
	if want := "Mira, Jax / Mira"; got != want {
		t.Fatalf("Expand no-user roster = %q, want %q", got, want)
	}
	ctx.Roster = []string{"Knace"}
	ctx.HasUser = true
	got = macros.Expand("{{allparty}} / {{allnotuser}} / {{firstnotuser}}", ctx)
	if want := "Knace / a companion / {{firstnotuser}}"; got != want {
		t.Fatalf("Expand solo roster = %q, want %q", got, want)
	}
	ctx.Roster = nil
	ctx.HasUser = false
	got = macros.Expand("{{allparty}} / {{allnotuser}} / {{firstnotuser}}", ctx)
	if want := "{{allparty}} / {{allnotuser}} / {{firstnotuser}}"; got != want {
		t.Fatalf("Expand empty roster = %q, want %q", got, want)
	}
}

func TestUnnamedUserRowGoesByUserName(t *testing.T) {
	got := macros.Expand("{{allparty}} / {{allnotuser}}", macros.Context{
		User: macros.DefaultUserName, Roster: []string{"", "Mira"}, HasUser: true,
	})
	if got != "User, Mira / Mira" {
		t.Fatalf("unnamed user = %q", got)
	}
}

func TestStagedExpansionBoundaries(t *testing.T) {
	t.Parallel()

	// ExpandAll handles only user and roster tokens.
	full := "{{user}}|{{allparty}}|{{allnotuser}}|{{firstnotuser}}|{{universe}}|{{self}}|{{party}}|{{image_model}}"
	got := macros.ExpandAll(full, "Knace", []string{"Knace", "Mira"}, true)
	want := "Knace|Knace, Mira|Mira|Mira|{{universe}}|{{self}}|{{party}}|{{image_model}}"
	if got != want {
		t.Fatalf("ExpandAll stage = %q, want %q", got, want)
	}

	// Single-token helpers touch only their own token.
	got = macros.ExpandSelf("{{self}} {{user}} {{universe}}", "Mira")
	if want := "Mira {{user}} {{universe}}"; got != want {
		t.Fatalf("ExpandSelf stage = %q, want %q", got, want)
	}

	// Expand covers every runtime context token in one pass.
	ctx := macros.Context{
		User:       "Knace",
		Universe:   "Eldoria",
		Self:       "Mira",
		Party:      "Jax",
		ImageModel: "flux-dev",
		Roster:     []string{"Knace", "Mira"},
		HasUser:    true,
	}
	got = macros.Expand(full, ctx)
	want = "Knace|Knace, Mira|Mira|Mira|Eldoria|Mira|Jax|flux-dev"
	if got != want {
		t.Fatalf("Expand stage = %q, want %q", got, want)
	}

	// ExpandCommand replaces only supplied command values; context and
	// unknown tokens stay literal.
	got = macros.ExpandCommand("{{arg}} {{user}} {{missing}} {{blank}}", map[string]string{
		"arg":   "  value  ",
		"blank": "   ",
	})
	if want := "value {{user}} {{missing}} {{blank}}"; got != want {
		t.Fatalf("ExpandCommand stage = %q, want %q", got, want)
	}
	if got := macros.ExpandCommand("{{a}}", nil); got != "{{a}}" {
		t.Fatalf("ExpandCommand nil map = %q", got)
	}
}
