package chat

import "time"

// CaptureSelectionTimersForTest replaces the debounce scheduler with one that
// records the callback instead of firing it. The external test package uses it
// to prove the coalesced swipe write runs once. Restore must be called before
// the test ends.
func CaptureSelectionTimersForTest(m *Manager) (next func() func(), restore func()) {
	m.selMu.Lock()
	previous := m.selAfter
	var captured func()
	m.selAfter = func(_ time.Duration, f func()) func() {
		captured = f
		return func() {}
	}
	m.selMu.Unlock()
	next = func() func() {
		m.selMu.Lock()
		defer m.selMu.Unlock()
		return captured
	}
	restore = func() {
		m.selMu.Lock()
		m.selAfter = previous
		m.selMu.Unlock()
	}
	return next, restore
}
