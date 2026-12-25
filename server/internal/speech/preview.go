package speech

import (
	"context"
	"strings"

	"github.com/google/uuid"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
)

const (
	previewText = "Hello. This is how I sound when I read your story aloud."
	// keptPreviews is how many previews stay in memory for the page to fetch.
	keptPreviews = 8
)

// Preview is one spoken sample, as announced by its job's artifact event. It is
// kept in memory only.
type Preview struct {
	ID           string `json:"id"`
	ConnectionID string `json:"connection_id"`
	Text         string `json:"text"`
	Voice        string `json:"voice"` // empty = the connection's own
	MIME         string `json:"mime"`
}

type preview struct {
	Preview
	data []byte
}

// runPreview lets a connection say one short text. It always calls the
// provider, so it also proves that the connection works.
func (m *Manager) runPreview(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	payload := job.Payload()
	_, conn, err := m.jobConnection(ctx, job.Owner(), payload)
	if err != nil {
		return nil, err
	}
	text, _ := payload["text"].(string)
	voice, _ := payload["voice"].(string)
	part := Part{Text: strings.TrimSpace(text), Voice: strings.TrimSpace(voice)}
	if part.Text == "" {
		part.Text = previewText
	}
	data, mime, _, err := m.generate(ctx, job, conn, part)
	if err != nil {
		return nil, err
	}
	out := preview{Preview{ID: uuid.NewString(), ConnectionID: conn.ID, Text: part.Text, Voice: part.Voice, MIME: mime}, data}
	m.mu.Lock()
	m.previews = append(m.previews, out)
	if extra := len(m.previews) - keptPreviews; extra > 0 {
		m.previews = append([]preview(nil), m.previews[extra:]...)
	}
	m.mu.Unlock()
	job.EmitArtifact("audio_preview", out.Preview)
	return map[string]any{"audio_id": out.ID}, nil
}

// PreviewBytes returns the sound of a recent preview.
func (m *Manager) PreviewBytes(id string) ([]byte, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.previews {
		if p.ID == id {
			return p.data, p.MIME, nil
		}
	}
	return nil, "", apperr.NotFound("voice preview not found")
}
