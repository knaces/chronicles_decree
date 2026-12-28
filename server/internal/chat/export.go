package chat

import (
	"context"

	"chronicles-decree/server/internal/storage"
)

// TranscriptRow is one committed row with the fields the row API leaves out.
type TranscriptRow struct {
	Row
	Stage           string `json:"stage,omitempty"`
	Summary         string `json:"summary,omitempty"`
	CompressedText  string `json:"compressed_text,omitempty"`
	CompressedAt    int64  `json:"compressed_at,omitempty"`
	CompressedModel string `json:"compressed_model,omitempty"`

	Marks map[string]TextMarks `json:"marks,omitempty"`
}

// Transcript is the portable view of the chat-owned data for export.
type Transcript struct {
	Chat     Chat                `json:"chat"`
	Settings map[string]any      `json:"settings"`
	Rows     []TranscriptRow     `json:"rows"`
	Lorebook []ChatLorebookEntry `json:"lorebook"`
	Starred  []StarredEntry      `json:"starred"`
}

// Export reads one chat's committed data in a single read transaction.
// Connection reference settings are dropped unless connections is set. extra,
// when set, reads other chat-database owners inside the same transaction.
func (m *Manager) Export(ctx context.Context, chatID string, connections bool, extra func(tx storage.Tx) error) (Transcript, error) {
	out := Transcript{Starred: []StarredEntry{}}
	found, err := m.Get(ctx, chatID)
	if err != nil {
		return Transcript{}, err
	}
	out.Chat = found
	err = m.ReadTx(ctx, found.ID, func(tx storage.Tx) error {
		var err error
		if out.Settings, err = SettingsValuesTx(ctx, tx); err != nil {
			return err
		}
		if !connections {
			for _, key := range m.ConnectionRefKeys() {
				delete(out.Settings, key)
			}
		}
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(rows)
		out.Rows = make([]TranscriptRow, len(rows))
		for i, r := range rows {
			out.Rows[i] = TranscriptRow{Row: r, Stage: r.Stage, Summary: r.Summary,
				CompressedText: r.CompressedText, CompressedAt: r.CompressedAt, CompressedModel: r.CompressedModel, Marks: r.Marks}
		}
		if out.Lorebook, err = m.listEntriesTx(ctx, tx); err != nil {
			return err
		}
		notes, err := m.listNotesTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, note := range notes {
			derived, err := m.deriveNoteTx(ctx, tx, note)
			if err != nil {
				return err
			}
			out.Starred = append(out.Starred, derived)
		}
		if extra != nil {
			return extra(tx)
		}
		return nil
	})
	if err != nil {
		return Transcript{}, err
	}
	return out, nil
}
