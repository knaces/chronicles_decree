package chat

import "fmt"

// SeedSwipeCandidatesForTest appends committed swipe candidates to one live
// slot and returns their ids. R1 selection and the debounce stay implemented
// and tested, but S3 production mints no second candidate on a new row (a
// destructive regenerate starts at 1/1), so those tests seed the buffer
// directly instead of faking a production path. The helper lives in a test
// file; no production seam is added.
func SeedSwipeCandidatesForTest(m *Manager, chatID int64, slotKey string, texts ...string) []string {
	_, _, turn := m.turns.state(chatID)
	if turn == nil {
		return nil
	}
	var target *Slot
	for _, slot := range turn.Slots {
		if slot.Key == slotKey {
			target = slot
			break
		}
	}
	if target == nil || target.Committed == 0 {
		return nil
	}
	rowID := target.Committed
	meta := target.Meta
	ids := make([]string, 0, len(texts))
	for _, text := range texts {
		_, total := m.turns.AppendCommittedCandidate(chatID, slotKey, rowID, text, "", meta, nil)
		if total == 0 {
			return ids
		}
		ids = append(ids, fmt.Sprintf("%s:%d:%d", slotKey, total, rowID))
	}
	return ids
}
