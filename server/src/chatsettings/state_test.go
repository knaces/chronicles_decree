package chatsettings

import (
	"strings"
	"testing"
)

func TestWritableNamesAndInstruction(t *testing.T) {
	t.Parallel()
	off := false
	entries := []StateEntry{
		{Name: "Scene", Writable: true, Order: 1},
		{Name: "Locked", Text: "keep"},
		{Name: "Hidden", Writable: true, Order: 2, Enabled: &off},
		{Name: "Inventory", Writable: true, Order: 0},
	}
	names := WritableNames(entries)
	if strings.Join(names, ",") != "Inventory,Scene" {
		t.Fatalf("writable names = %v", names)
	}
	instr := StateWriteInstruction(entries)
	if !strings.Contains(instr, "<state>") || !strings.Contains(instr, "## Note name") {
		t.Fatalf("instruction missing format:\n%s", instr)
	}
	if !strings.Contains(instr, "Inventory, Scene") || strings.Contains(instr, "Locked") ||
		strings.Contains(instr, "Hidden") {
		t.Fatalf("instruction names wrong:\n%s", instr)
	}
	if StateWriteInstruction([]StateEntry{{Name: "locked"}}) != "" {
		t.Fatal("instruction should be empty without writable notes")
	}
}

func TestParseStateBlock(t *testing.T) {
	t.Parallel()
	text := `Visible first.

<state>
## Scene
Rain over the harbor.
## Inventory
Torch, rope.
</state>

Visible last.`
	updates, stripped := ParseStateBlock(text)
	if updates["Scene"] != "Rain over the harbor." {
		t.Fatalf("scene = %q", updates["Scene"])
	}
	if updates["Inventory"] != "Torch, rope." {
		t.Fatalf("inventory = %q", updates["Inventory"])
	}
	if strings.Contains(stripped, "<state>") || strings.Contains(stripped, "Rain over") {
		t.Fatalf("block not stripped: %q", stripped)
	}
	if !strings.Contains(stripped, "Visible first.") || !strings.Contains(stripped, "Visible last.") {
		t.Fatalf("visible text lost: %q", stripped)
	}

	// Multiple blocks merge; later values win.
	updates, _ = ParseStateBlock("<STATE>\n## Scene\none\n</state>\n<state>\n## Scene\ntwo\n</state>")
	if updates["Scene"] != "two" {
		t.Fatalf("later block should win: %q", updates["Scene"])
	}

	// No block / empty block.
	if updates, stripped := ParseStateBlock("plain reply"); updates != nil || stripped != "plain reply" {
		t.Fatalf("plain reply = %v %q", updates, stripped)
	}
	if updates, stripped := ParseStateBlock("reply <state>no notes</state>"); updates != nil ||
		strings.Contains(stripped, "no notes") {
		t.Fatalf("empty block = %v %q", updates, stripped)
	}
}

// TestParseStateSections is the reply-action entry point: it parses already
// extracted block bodies, merging them in reply order (later wins).
func TestParseStateSections(t *testing.T) {
	t.Parallel()
	if updates := ParseStateSections(nil); updates != nil {
		t.Fatalf("no bodies = %v", updates)
	}
	if updates := ParseStateSections([]string{"no sections here"}); updates != nil {
		t.Fatalf("bodies without sections = %v", updates)
	}
	updates := ParseStateSections([]string{
		"## Scene\none\n## Mood\ncalm",
		"## Scene\ntwo",
	})
	if updates["Scene"] != "two" || updates["Mood"] != "calm" {
		t.Fatalf("merged sections = %v", updates)
	}
}
