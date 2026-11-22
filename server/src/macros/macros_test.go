package macros_test

import (
	"testing"

	"chronicles-decree/server/src/macros"
)

// TestExpandUser pins the global {{user}} replacement and default.
func TestExpandUser(t *testing.T) {
	t.Parallel()
	if got := macros.ExpandUser("hi {{user}}", "Knace"); got != "hi Knace" {
		t.Fatalf("expand = %q", got)
	}
	if got := macros.ExpandUser("hi {{user}}", ""); got != "hi User" {
		t.Fatalf("default = %q", got)
	}
	if got := macros.ExpandUser("none", "Knace"); got != "none" {
		t.Fatalf("unchanged = %q", got)
	}
}

// TestExpandParty pins the party-context replacement.
func TestExpandParty(t *testing.T) {
	t.Parallel()
	if got := macros.ExpandParty("You are {{party}}.", "Mira"); got != "You are Mira." {
		t.Fatalf("expand = %q", got)
	}
	if got := macros.ExpandParty("You are {{party}}.", ""); got != "You are {{party}}." {
		t.Fatalf("empty ctx = %q", got)
	}
}

// TestExpandUniverse pins the active-universe token and the literal
// fallback without context.
func TestExpandUniverse(t *testing.T) {
	t.Parallel()
	if got := macros.ExpandUniverse("in {{universe}}", "Long Interactive Ensemble Simulation"); got !=
		"in Long Interactive Ensemble Simulation" {
		t.Fatalf("expand = %q", got)
	}
	if got := macros.ExpandUniverse("in {{universe}}", ""); got != "in {{universe}}" {
		t.Fatalf("empty = %q", got)
	}
}

// TestExpandSelf pins the per-entity token and literal fallback.
func TestExpandSelf(t *testing.T) {
	t.Parallel()
	if got := macros.ExpandSelf("{{self}} is a scout", "Mira"); got != "Mira is a scout" {
		t.Fatalf("expand = %q", got)
	}
	if got := macros.ExpandSelf("{{self}} is a scout", ""); got != "{{self}} is a scout" {
		t.Fatalf("empty = %q", got)
	}
}

// TestExpandAll pins the roster-wide tokens, user inclusion/exclusion,
// ordering, and the no-roster literal fallback.
func TestExpandAll(t *testing.T) {
	t.Parallel()
	roster := []string{"Knace", "Mira", "Jax"}
	if got := macros.ExpandAll("{{user}} with {{allparty}} / {{allnotuser}} / {{firstnotuser}}", "Knace", roster, true); got !=
		"Knace with Knace, Mira, Jax / Mira, Jax / Mira" {
		t.Fatalf("all = %q", got)
	}
	// The user row is positional, not name-matched: a persona named
	// differently from the profile still occupies roster[0].
	persona := []string{"Mira", "Jax"}
	if got := macros.ExpandAll("{{allparty}}|{{allnotuser}}", "Knace", persona, true); got != "Mira, Jax|Jax" {
		t.Fatalf("persona = %q", got)
	}
	// No user row (deleted): allnotuser must not drop the first NPC.
	noUser := []string{"Mira", "Jax"}
	if got := macros.ExpandAll("{{allparty}}|{{allnotuser}}", "Knace", noUser, false); got !=
		"Mira, Jax|Mira, Jax" {
		t.Fatalf("no user row = %q", got)
	}
	// Only the user row: allparty expands, allnotuser stays literal.
	if got := macros.ExpandAll("{{allparty}}|{{allnotuser}}", "Knace", []string{"Knace"}, true); got !=
		"Knace|{{allnotuser}}" {
		t.Fatalf("solo = %q", got)
	}
	// No roster context: both stay literal.
	if got := macros.ExpandAll("{{allparty}}|{{allnotuser}}", "Knace", nil, false); got !=
		"{{allparty}}|{{allnotuser}}" {
		t.Fatalf("no roster = %q", got)
	}
}
