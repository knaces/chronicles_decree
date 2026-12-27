package images

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// AutoImage follows one committed reply. It removes the automatic pictures of
// the replies this one replaced, then returns the payloads of the image actions
// that are due: the one of the chat's rule and those that waited for room. The
// rule counts turns as the limit does, so replacing a pictured reply asks for a
// new picture.
func (m *Manager) AutoImage(ctx context.Context, job *generation.JobHandle, replyRowID string) ([]json.RawMessage, error) {
	chatID := job.ChatID()
	s, err := m.autoState(ctx, chatID)
	if err != nil {
		return nil, err
	}
	i, ok := s.index[replyRowID]
	if !ok {
		return nil, nil
	}
	for _, row := range slices.Backward(s.rows[:i+1]) {
		if !chat.IsBoundary(row) {
			continue
		}
		if err := m.dropStaleImages(ctx, job, &row.ID); err != nil {
			return nil, err
		}
		break
	}
	if every := s.settings.AutoEvery; every > 0 && s.turns[i]%every == 0 {
		payload, err := m.askPicture(ctx, chatID, s, replyRowID, chat.HeldPicture{Mode: "scene", EveryN: true})
		if err != nil {
			return nil, err
		}
		if payload != nil {
			return []json.RawMessage{payload}, nil
		}
		if s, err = m.autoState(ctx, chatID); err != nil {
			return nil, err
		}
	}
	return m.releaseHeld(ctx, chatID, s)
}

// dropStaleImages deletes the turn's automatic pictures whose reply is gone. A
// picture still being made, or one the user made variants of, stays. The job's
// stream names each deleted picture.
func (m *Manager) dropStaleImages(ctx context.Context, job *generation.JobHandle, turnID *string) error {
	chatID := job.ChatID()
	if turnID == nil || requireStore(m) != nil {
		return nil
	}
	const stale = ` WHERE anchor_turn_id = ? AND reply_row_id <> '' AND status NOT IN ('queued', 'generating')
		AND NOT EXISTS (SELECT 1 FROM chat_row WHERE chat_row.id = chat_image.reply_row_id)
		AND NOT EXISTS (SELECT 1 FROM chat_image v WHERE v.variant_of = chat_image.id)`
	var images []Image
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, imageColumns+stale, *turnID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			img, err := scanImage(rows)
			if err != nil {
				return err
			}
			images = append(images, img)
		}
		return rows.Err()
	})
	for _, img := range images {
		if derr := m.Delete(ctx, chatID, img.ID, img.Revision); derr != nil {
			err = errors.Join(err, derr)
			continue
		}
		job.EmitArtifact("image_deleted", map[string]any{"id": img.ID})
	}
	return err
}

func (m *Manager) replyGone(ctx context.Context, chatID, rowID string) (gone bool, err error) {
	err = m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		ok, err := rowExistsTx(ctx, tx, rowID)
		gone = !ok
		return err
	})
	return gone, err
}

func rowExistsTx(ctx context.Context, tx storage.Tx, rowID string) (bool, error) {
	var one int
	err := tx.QueryRow(ctx, `SELECT 1 FROM chat_row WHERE id = ?`, rowID).Scan(&one)
	if errors.Is(err, storage.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// rowsThroughReply ends the history with the turn of the pictured reply, so a
// message sent while the picture waited is not in it. An empty id keeps all.
func rowsThroughReply(rows []scroll.Row, replyRowID string) []scroll.Row {
	if replyRowID == "" {
		return rows
	}
	for i, row := range rows {
		if row.ID != replyRowID {
			continue
		}
		for i++; i < len(rows) && !strings.EqualFold(rows[i].Role, "user"); i++ {
		}
		return rows[:i]
	}
	return rows
}
