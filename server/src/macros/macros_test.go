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
