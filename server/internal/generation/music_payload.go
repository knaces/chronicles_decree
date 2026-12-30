package generation

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/storage"
)

// MusicPayload asks for one track. It is stored where its action belongs: with
// the universe, the user's own music (a guided owner), or the chat.
type MusicPayload struct {
	// Prompt is what the model is sent; empty makes one from the first mood,
	// Words and the user's style.
	Prompt       string   `json:"prompt,omitempty"`
	Words        string   `json:"words,omitempty"`
	Name         string   `json:"name,omitempty"`
	Moods        []string `json:"moods,omitempty"`
	Categories   []string `json:"categories,omitempty"`
	Seconds      int      `json:"seconds,omitempty"`
	ConnectionID string   `json:"connection_id,omitempty"`
	// ReplyRowID is the reply that asked; empty is the user.
	ReplyRowID string `json:"reply_row_id,omitempty"`
}

const (
	maxMusicPrompt  = 3000
	maxMusicSeconds = 600
)

// DecodeMusicPayload decodes and validates a music payload.
func DecodeMusicPayload(payload map[string]any) (MusicPayload, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return MusicPayload{}, apperr.Validation("invalid action payload", err.Error())
	}
	return decodeMusicPayload(raw)
}

func decodeMusicPayload(raw []byte) (MusicPayload, error) {
	var p MusicPayload
	if err := decodeStrict(raw, &p); err != nil {
		return p, err
	}
	blank := func(text string) bool { return strings.TrimSpace(text) == "" }
	switch {
	case blank(p.Prompt) && len(p.Moods) == 0:
		return p, apperr.Validation("invalid action payload", "prompt or moods is required")
	case utf8.RuneCountInString(p.Prompt) > maxMusicPrompt || utf8.RuneCountInString(p.Words) > maxMusicPrompt:
		return p, apperr.Validation("invalid action payload", fmt.Sprintf("the prompt must be at most %d characters", maxMusicPrompt))
	case p.Seconds < 0 || p.Seconds > maxMusicSeconds:
		return p, apperr.Validation("invalid action payload", fmt.Sprintf("seconds must be from 0 to %d", maxMusicSeconds))
	case slices.ContainsFunc(p.Moods, blank) || slices.ContainsFunc(p.Categories, blank):
		return p, apperr.Validation("invalid action payload", "a mood or category is blank")
	}
	return p, nil
}

// analyzeMusic is the track action of every owner. Tracks have a side lane:
// neither the owner's other work nor a chat's replies wait for them.
func analyzeMusic(canonical []byte) (actionSpecInfo, error) {
	if _, err := decodeMusicPayload(canonical); err != nil {
		return actionSpecInfo{}, err
	}
	return actionSpecInfo{Kind: KindMusic, Priority: priorityForKind(KindMusic)}, nil
}

// QueuedMusic returns the tracks of a chat that wait or are being made.
func (m *Manager) QueuedMusic(ctx context.Context, chatID string) ([]MusicPayload, error) {
	var out []MusicPayload
	err := m.chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		actions, err := listNonTerminalActionsTx(ctx, tx, Owner{Kind: OwnerChat, ID: chatID})
		for _, act := range actions {
			if act.Type != "music" {
				continue
			}
			p, derr := DecodeMusicPayload(act.Payload)
			if derr != nil {
				return derr
			}
			out = append(out, p)
		}
		return err
	})
	return out, err
}

// SubmitMusic queues a track for a chat; an empty key is a new request.
func (m *Manager) SubmitMusic(ctx context.Context, chatID string, payload MusicPayload, key string) (commands.Result, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return commands.Result{}, apperr.Internal(err)
	}
	if key == "" {
		key = newCommandKey()
	}
	res, err := m.SubmitFollowUp(ctx, SubmitRequest{Owner: Owner{Kind: OwnerChat, ID: chatID}, Type: "music", Payload: raw, IdempotencyKey: key})
	if err != nil {
		return commands.Result{}, err
	}
	return commands.Result{Kind: commands.ResultJobStart, Message: "The track is being made", Data: map[string]any{
		"action_id": res.Action.ID, "job_id": res.JobID, "type": "music", "state": string(res.Action.State),
	}}, nil
}
