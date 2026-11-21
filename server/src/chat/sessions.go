// Session summaries for the chat explorer / landing page.
package chat

import (
	"context"
	"sort"
)

// ChatSummary is one row in the chat explorer.
type ChatSummary struct {
	ID           int64  `json:"id"`
	Name         string `json:"name,omitempty"`
	Universe     string `json:"universe,omitempty"`
	Scenario     string `json:"scenario,omitempty"`
	CreatedAt    int64  `json:"created_at,omitempty"`
	LastActivity int64  `json:"last_activity,omitempty"`
	Turns        int    `json:"turns"`
	BranchOf     int64  `json:"branch_of,omitempty"`
}

// ListSessions returns every chat on disk with metadata, newest activity
// first. Unreadable/foreign chat files are skipped.
func (m *Manager) ListSessions(ctx context.Context) ([]ChatSummary, error) {
	ids, err := m.store.ChatIDs(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ChatSummary, 0, len(ids))
	for _, id := range ids {
		info, err := m.SessionInfo(ctx, id)
		if err != nil {
			continue // deleted/corrupt/foreign file
		}
		turns, err := m.store.CountChatTurns(ctx, id)
		if err != nil {
			continue
		}
		out = append(out, ChatSummary{
			ID: id, Name: info.Name, Universe: info.UniverseName, Scenario: info.ScenarioName,
			CreatedAt: info.CreatedAt, LastActivity: info.LastActivity, Turns: turns,
			BranchOf: info.BranchOf,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].LastActivity != out[j].LastActivity {
			return out[i].LastActivity > out[j].LastActivity
		}
		return out[i].ID > out[j].ID
	})
	return out, nil
}
