package scroll

import "chronicles-decree/server/src/notify"

// Subscribe wires a change bus to the engine. Chat-scoped lorebook entry
// edits keep the append/update path (`ChangeLorebook`); everything else
// (character/promptbook/universe/profile writes, whole-book replaces) marks
// every open engine dirty.
func (m *Manager) Subscribe(bus *notify.Bus) func() {
	return bus.Subscribe(func(c notify.Change) {
		if chatID, change, ok := lorebookChange(c); ok {
			m.Notify(chatID, change)
			return
		}
		m.NotifyAll(Change{Kind: ChangeSettings})
	})
}

// lorebookChange maps a bus change to the chat-scoped append/update path.
// Whole-book writes and other data families report ok=false (invalidate all).
func lorebookChange(c notify.Change) (int64, Change, bool) {
	if c.Kind != notify.KindLorebook || c.Scope != notify.ScopeChat || c.ChatID <= 0 {
		return 0, Change{}, false
	}
	switch c.Action {
	case notify.ActionAdded, notify.ActionUpdated, notify.ActionDeleted, notify.ActionCompressed:
		return c.ChatID, Change{
			Kind: ChangeLorebook, RefID: c.RefID, Action: changeAction(c.Action),
		}, true
	}
	return 0, Change{}, false
}

func changeAction(a notify.Action) ChangeAction {
	switch a {
	case notify.ActionAdded:
		return LorebookAdded
	case notify.ActionDeleted:
		return LorebookDeleted
	case notify.ActionCompressed:
		return LorebookCompressed
	default:
		return LorebookUpdated
	}
}
