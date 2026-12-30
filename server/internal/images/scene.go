package images

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/storage"
)

// SceneRequest asks for a background picture of the place a reply is in.
type SceneRequest struct {
	ChatID string
	RowID  string
	// Tags name the place first, then what else is known of it, such as the time
	// of day. They may be empty when the user asked.
	Tags []string
	// ByHand is set when the user asked: no setting or limit applies.
	ByHand bool
	// Have is how many pictures of the place there are already. A rule gets
	// another while the limit has room for this name; it does not wait for it.
	Have int
	// Making is the picture of the place that SceneInTheMaking found; the reply
	// waits for that one. Whoever asks looks for it before looking for finished
	// ones: a picture may finish in between, and then one of the two looks sees it.
	Making string
}

// Outcomes of AskScene.
const (
	SceneQueue  = "queue"  // the payload is to be queued
	SceneMaking = "making" // a picture of the place is already being made
	SceneWaits  = "waits"  // the limit has no room yet
	SceneOff    = "off"    // backgrounds are not made by themselves here
)

// AskScene decides on a background for a place that has no picture yet. From
// here on the reply names the picture, so it shows as soon as it is there.
func (m *Manager) AskScene(ctx context.Context, req SceneRequest) (payload json.RawMessage, outcome string, err error) {
	s, err := m.autoState(ctx, req.ChatID)
	if err != nil {
		return nil, "", err
	}
	i, ok := s.index[req.RowID]
	if !ok || !req.ByHand && !s.settings.SceneBackgrounds {
		return nil, SceneOff, nil
	}
	if req.Have > 0 && !req.ByHand && !(s.settings.AutoLimit.AllowsName(req.Have) && s.room(i)) {
		return nil, SceneOff, nil
	}
	if req.Making != "" {
		return nil, SceneMaking, m.deps.Chat.AwaitRowBackground(ctx, req.ChatID, req.RowID, req.Making)
	}
	ask := chat.HeldPicture{Mode: "scene", Background: true, Tags: req.Tags}
	if req.ByHand {
		payload, err = m.scenePayload(ctx, req.ChatID, s, i, ask)
	} else {
		payload, err = m.askPicture(ctx, req.ChatID, s, req.RowID, ask)
	}
	if err != nil || payload != nil {
		return payload, SceneQueue, err
	}
	return nil, SceneWaits, nil
}

// scenePayload is the image action for a background the user asked for: a new
// picture each time, which belongs to no version of the reply.
func (m *Manager) scenePayload(ctx context.Context, chatID string, s *autoState, i int, ask chat.HeldPicture) (json.RawMessage, error) {
	out := map[string]any{"mode": ask.Mode, "id": library.NewID(), "background": true}
	if turnID := turnOf(s.rows[:i+1]); turnID != "" {
		out["anchor_turn_id"] = turnID
	}
	if len(ask.Tags) > 0 {
		out["tags"] = ask.Tags
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	return raw, m.deps.Chat.AwaitRowBackground(ctx, chatID, s.rows[i].ID, out["id"].(string))
}

// SceneInTheMaking finds a background of the place that is queued or being made,
// or "". It looks in the order a picture goes, so one that starts meanwhile is
// still found.
func (m *Manager) SceneInTheMaking(ctx context.Context, chatID, place string) (string, error) {
	if m.deps.QueuedImages != nil {
		queued, err := m.deps.QueuedImages(ctx, chatID)
		if err != nil {
			return "", err
		}
		for _, p := range queued {
			if p.Background && len(p.Tags) > 0 && pictures.SamePlace(p.Tags[0], place) {
				return p.ID, nil
			}
		}
	}
	var running []Image
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) (err error) {
		running, err = queryImagesTx(ctx, tx, ` WHERE background = 1 AND status IN ('queued', 'generating')`)
		return err
	})
	if err != nil {
		return "", err
	}
	for _, img := range running {
		if len(img.Tags) > 0 && pictures.SamePlace(img.Tags[0], place) {
			return img.ID, nil
		}
	}
	return "", nil
}

func turnOf(rows []chat.Row) string {
	turnID := ""
	for _, r := range rows {
		if chat.IsBoundary(r) {
			turnID = r.ID
		}
	}
	return turnID
}
