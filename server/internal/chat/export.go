package chat

import (
	"context"

	"chronicles-decree/server/internal/storage"
)

// TranscriptBook is one chat lorebook with its entries.
type TranscriptBook struct {
	ChatLorebook
	Entries []ChatLorebookEntry `json:"entries"`
}

// Transcript is the portable view of the chat-owned data for export.
type Transcript struct {
	Chat      Chat             `json:"chat"`
	Settings  map[string]any   `json:"settings"`
	Rows      []Row            `json:"rows"`
	Lorebooks []TranscriptBook `json:"lorebooks"`
	Starred   []StarredNote    `json:"starred"`
}

// Export reads one chat's committed data in a single read transaction.
// Connection reference settings are dropped. extra, when set, reads other
// chat-database owners inside the same transaction.
func (m *Manager) Export(ctx context.Context, chatID string, extra func(tx storage.Tx) error) (Transcript, error) {
	out := Transcript{Lorebooks: []TranscriptBook{}, Starred: []StarredNote{}}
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
		for _, key := range m.ConnectionRefKeys() {
			delete(out.Settings, key)
		}
		if out.Rows, err = m.listAllRowsTx(ctx, tx); err != nil {
			return err
		}
		deriveRows(out.Rows)
		books, err := m.listBooksTx(ctx, tx)
		if err != nil {
			return err
		}
		for _, book := range books {
			entries, err := m.listEntriesTx(ctx, tx, book.ID)
			if err != nil {
				return err
			}
			out.Lorebooks = append(out.Lorebooks, TranscriptBook{ChatLorebook: book, Entries: entries})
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
