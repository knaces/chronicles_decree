package scroll

import (
	"strings"
	"testing"
)

func TestBudgetHintsNameTheCause(t *testing.T) {
	report := func(instructions, loreTokens, room int) BudgetReport {
		return BudgetReport{MCW: 1000, Available: room, Hard: BudgetHard{Instructions: instructions, Lore: loreTokens}}
	}
	for _, tc := range []struct {
		name   string
		report BudgetReport
		round  int
		cause  string // empty: no hint
	}{
		{"room for a round", report(100, 100, 500), 400, ""},
		{"instructions", report(600, 100, 200), 300, CauseInstructions},
		{"lore", report(100, 700, 100), 300, CauseLore},
		{"small window", report(100, 100, 200), 300, CauseContext},
		{"empty chat, no room", report(950, 0, 50), 0, CauseInstructions},
	} {
		hint, tight := appendHint(tc.report, tc.round)
		if tight != (tc.cause != "") || hint.Cause != tc.cause {
			t.Errorf("%s: hint = %+v tight=%v", tc.name, hint, tight)
		}
		if tight && (hint.Kind != HintAppend || !strings.HasPrefix(hint.Message, "tight context")) {
			t.Errorf("%s: hint = %+v", tc.name, hint)
		}
	}

	conn := ConnectionSnapshot{ContextSize: 1200, OutputReserve: 300}
	if hint, tight := replyHint(report(100, 100, 0), conn, 900, 250); tight {
		t.Errorf("reserve is free: %+v", hint)
	}
	if hint, tight := replyHint(report(100, 100, 0), conn, 900, 400); !tight || hint.Kind != HintReply || hint.Cause != CauseContext {
		t.Errorf("recent replies are longer than the room: %+v %v", hint, tight)
	}
	conn.OutputReserve = 900
	if _, tight := replyHint(report(100, 100, 0), conn, 700, 0); !tight {
		t.Error("the set reply size does not fit and no hint came")
	}
}
