package scroll

import (
	"testing"

	"chronicles-decree/server/src/notify"
)

// TestLorebookChangeMapping pins the bus → scroll mapping table.
func TestLorebookChangeMapping(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		change  notify.Change
		wantOK  bool
		wantID  int64
		wantAct ChangeAction
	}{
		{
			name:    "chat added",
			change:  notify.Change{Kind: notify.KindLorebook, Scope: notify.ScopeChat, ChatID: 5, RefID: 7, Action: notify.ActionAdded},
			wantOK:  true,
			wantID:  5,
			wantAct: LorebookAdded,
		},
		{
			name:    "chat updated",
			change:  notify.Change{Kind: notify.KindLorebook, Scope: notify.ScopeChat, ChatID: 5, Action: notify.ActionUpdated},
			wantOK:  true,
			wantID:  5,
			wantAct: LorebookUpdated,
		},
		{
			name:    "chat deleted",
			change:  notify.Change{Kind: notify.KindLorebook, Scope: notify.ScopeChat, ChatID: 5, Action: notify.ActionDeleted},
			wantOK:  true,
			wantID:  5,
			wantAct: LorebookDeleted,
		},
		{
			name:   "chat whole-book replace invalidates all",
			change: notify.Change{Kind: notify.KindLorebook, Scope: notify.ScopeChat, ChatID: 5, Action: notify.ActionReplaced},
		},
		{
			name:   "universe scope invalidates all",
			change: notify.Change{Kind: notify.KindLorebook, Scope: notify.ScopeUniverse, Action: notify.ActionUpdated},
		},
		{
			name:   "other data family invalidates all",
			change: notify.Change{Kind: notify.KindCharacters},
		},
		{
			name:   "missing chat id invalidates all",
			change: notify.Change{Kind: notify.KindLorebook, Scope: notify.ScopeChat, Action: notify.ActionUpdated},
		},
	}
	for _, tc := range cases {
		id, change, ok := lorebookChange(tc.change)
		if ok != tc.wantOK {
			t.Errorf("%s: ok = %v, want %v", tc.name, ok, tc.wantOK)
			continue
		}
		if !ok {
			continue
		}
		if id != tc.wantID || change.Kind != ChangeLorebook || change.Action != tc.wantAct {
			t.Errorf("%s: id=%d change=%+v", tc.name, id, change)
		}
	}
}
