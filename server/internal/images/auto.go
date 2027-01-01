package images

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// AutoImage follows one committed reply. It takes the automatic pictures of
// reply versions that no longer exist out of the story (a background stays for when the story
// returns to its place), then returns the payloads of the image
// actions that are due: the one of the chat's rule and those that waited for
// room. The rule counts turns as the limit does, so a new version of a pictured
// reply asks for a picture of its own.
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
	if err := m.removeStaleImages(ctx, job, s.rows); err != nil {
		return nil, err
	}
	var due []json.RawMessage
	var announced []string
	if every := s.settings.AutoEvery; every > 0 && s.turns[i]%every == 0 {
		payload, err := m.askPicture(ctx, chatID, s, replyRowID, chat.HeldPicture{Mode: "scene", EveryN: true})
		if err != nil {
			return nil, err
		}
		if s, err = m.autoState(ctx, chatID); err != nil {
			return nil, err
		}
		if payload != nil {
			// It is not queued yet, and counts for the pictures that wait.
			s.add(replyRowID, s.now())
			due, announced = append(due, payload), append(announced, replyRowID)
		}
	}
	held, rowIDs, err := m.releaseHeld(ctx, chatID, s)
	for _, id := range append(announced, rowIDs...) {
		err = errors.Join(err, m.announce(ctx, job, id))
	}
	return append(due, held...), err
}

// announce sends a reply again whose commit event went out before it had its
// picture.
func (m *Manager) announce(ctx context.Context, job *generation.JobHandle, rowID string) error {
	row, err := m.deps.Chat.GetRow(ctx, job.ChatID(), rowID)
	if err != nil {
		return err
	}
	job.EmitRow(row)
	return nil
}

// removeStaleImages takes the automatic pictures that no version of any reply
// refers to out of the story. A picture still being made, or one the user made
// variants of, stays. The job's stream names each of them.
func (m *Manager) removeStaleImages(ctx context.Context, job *generation.JobHandle, rows []chat.Row) error {
	chatID := job.ChatID()
	if requireStore(m) != nil {
		return nil
	}
	kept := map[string]bool{}
	for _, row := range rows {
		for _, marks := range row.Marks {
			for _, id := range marks.Pictures {
				kept[id] = true
			}
		}
	}
	var images []Image
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) (err error) {
		images, err = queryImagesTx(ctx, tx, ` WHERE reply_row_id <> '' AND background = 0 AND status NOT IN ('queued', 'generating')
			AND NOT EXISTS (SELECT 1 FROM chat_image v WHERE v.variant_of = chat_image.id)`)
		return err
	})
	if err != nil {
		return err
	}
	for _, img := range images {
		if kept[img.ID] {
			continue
		}
		var now Image
		err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) (err error) {
			if err = m.removeImageTx(ctx, tx, img); err == nil {
				now, err = getImageTx(ctx, tx, img.ID)
			}
			return err
		})
		if apperr.Is(err, apperr.CodeNotFound) {
			job.EmitArtifact("image_deleted", map[string]any{"id": img.ID})
		} else if err != nil {
			return err
		} else {
			job.EmitArtifact("image", now)
		}
	}
	return nil
}

func (m *Manager) dropImage(ctx context.Context, job *generation.JobHandle, img Image) error {
	if err := m.Delete(ctx, job.ChatID(), img.ID, img.Revision); err != nil {
		return err
	}
	job.EmitArtifact("image_deleted", map[string]any{"id": img.ID})
	return nil
}

// pictureHidden reports whether an automatic picture's reply is gone or shows
// another version now.
func (m *Manager) pictureHidden(ctx context.Context, chatID, rowID, imageID string) (hidden bool, err error) {
	err = m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		shown, err := m.deps.Chat.ShowsPictureTx(ctx, tx, rowID, imageID)
		hidden = !shown
		return err
	})
	return hidden, err
}

// rowsThroughTurn ends the history with the turn of the given row, so a message
// sent or a scenario begun while the picture waited is not in it. An empty id
// keeps all.
func rowsThroughTurn(rows []scroll.Row, rowID string) []scroll.Row {
	if rowID == "" {
		return rows
	}
	for i, row := range rows {
		if row.ID != rowID {
			continue
		}
		for i++; i < len(rows) && !strings.EqualFold(rows[i].Role, "user") && rows[i].Origin != "greeting"; i++ {
		}
		return rows[:i]
	}
	return rows
}
