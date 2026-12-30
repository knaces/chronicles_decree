// Package speech reads committed rows aloud. Audio is derived data: it never
// changes a row, the prompt or a turn, and can always be made again. The package
// is the sole writer of chat_audio.
package speech

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// Settings are the effective speech settings of one chat.
type Settings struct {
	ConnectionID  string
	Read          string // ReadAll | ReadDialogue
	NarratorVoice string // voice for text outside quotes; empty = the speaker's
}

// Audio is one spoken part, as announced by the job's artifact events. Part
// counts from 0 of Parts.
type Audio struct {
	ID    string `json:"id"`
	RowID string `json:"row_id"`
	Part  int    `json:"part"`
	Parts int    `json:"parts"`
	Text  string `json:"text"`
	Voice string `json:"voice"`
	MIME  string `json:"mime"`
}

// Deps are the managers and closures the speech manager works with.
type Deps struct {
	Chat     *chat.Manager
	Store    *media.Store
	Settings func(ctx context.Context, chatID string) (Settings, error)
	// Voice names the speaker's voice for a row (empty = none chosen).
	Voice             func(ctx context.Context, chatID string, row chat.Row) (string, error)
	ResolveConnection func(ctx context.Context, connectionID string) (provider.ConnectionSnapshot, error)
	Generate          func(ctx context.Context, req provider.SpeechRequest) ([]byte, error)
	Clock             func() time.Time
}

// Manager owns chat_audio and runs speech jobs.
type Manager struct {
	deps     Deps
	mu       sync.Mutex
	previews []preview // newest last
	// saving is held while a file and its line are saved, and alone while audio
	// is deleted, so no line stays whose file went.
	saving sync.RWMutex
}

// NewManager builds a speech manager.
func NewManager(deps Deps) *Manager { return &Manager{deps: deps} }

// jobConnection resolves the connection an action speaks with: a preview names
// its own, a chat has settings.
func (m *Manager) jobConnection(ctx context.Context, owner generation.Owner, payload map[string]any) (Settings, provider.ConnectionSnapshot, error) {
	if owner.Kind == generation.OwnerChat {
		return m.connection(ctx, owner.ID)
	}
	id, _ := payload["connection_id"].(string)
	conn, err := m.deps.ResolveConnection(ctx, strings.TrimSpace(id))
	if err == nil {
		err = provider.CheckSpeechConnection(conn)
	}
	return Settings{}, conn, err
}

// connection resolves the connection a chat speaks with.
func (m *Manager) connection(ctx context.Context, chatID string) (Settings, provider.ConnectionSnapshot, error) {
	settings, err := m.deps.Settings(ctx, chatID)
	if err != nil {
		return settings, provider.ConnectionSnapshot{}, err
	}
	if settings.ConnectionID == "" {
		return settings, provider.ConnectionSnapshot{}, apperr.NotConfigured("speech connection is not configured")
	}
	conn, err := m.deps.ResolveConnection(ctx, settings.ConnectionID)
	if err != nil {
		return settings, conn, err
	}
	return settings, conn, provider.CheckSpeechConnection(conn)
}

// ConnectionHint gives the scheduler the connection a speech job will use.
func (m *Manager) ConnectionHint(ctx context.Context, owner generation.Owner, payload map[string]any) (generation.AdmissionHint, error) {
	_, conn, err := m.jobConnection(ctx, owner, payload)
	if err != nil {
		return generation.AdmissionHint{}, err
	}
	return generation.SnapshotHint(conn), nil
}

// ValidateAction rejects a speech action for a missing row or without a usable
// connection before it is queued.
func (m *Manager) ValidateAction(ctx context.Context, owner generation.Owner, payload map[string]any) error {
	if _, _, err := m.jobConnection(ctx, owner, payload); err != nil || owner.Kind != generation.OwnerChat {
		return err
	}
	rowID, _ := payload["row_id"].(string)
	_, err := m.deps.Chat.GetRow(ctx, owner.ID, rowID)
	return err
}

// Run implements generation.Executor: it speaks the row's selected text part by
// part, announcing each as it is ready. A part already spoken the same way is
// announced without a provider call.
func (m *Manager) Run(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	if job.Owner().Kind != generation.OwnerChat {
		return m.runPreview(ctx, job)
	}
	chatID := job.Owner().ID
	rowID, _ := job.Payload()["row_id"].(string)
	settings, conn, err := m.connection(ctx, chatID)
	if err != nil {
		return nil, err
	}
	row, err := m.deps.Chat.GetRow(ctx, chatID, rowID)
	if err != nil {
		return nil, err
	}
	voice, err := m.deps.Voice(ctx, chatID, row)
	if err != nil {
		return nil, err
	}
	split := func(text string) []Part { return Split(text, settings.Read, voice, settings.NarratorVoice) }
	parts := split(row.Text)
	for i, part := range parts {
		audio, err := m.speak(ctx, job, chatID, row.ID, conn, part)
		if err != nil {
			return nil, err
		}
		audio.Part, audio.Parts = i, len(parts)
		job.EmitArtifact("audio", audio)
	}
	// Alternatives of the reply keep their audio: swiping back costs nothing.
	keep := map[string]bool{}
	for _, text := range append([]string{row.Text}, row.Variants...) {
		for _, part := range split(text) {
			keep[partKey(conn, part)] = true
		}
	}
	return map[string]any{"row_id": row.ID, "parts": len(parts)}, m.dropStale(ctx, chatID, row.ID, keep)
}

// partKey identifies what is spoken and how.
func partKey(conn provider.ConnectionSnapshot, part Part) string {
	raw, _ := json.Marshal([]any{conn.ID, conn.Model, conn.Options, part.Voice, part.Text})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (m *Manager) speak(ctx context.Context, job *generation.JobHandle, chatID, rowID string, conn provider.ConnectionSnapshot, part Part) (Audio, error) {
	out := Audio{RowID: rowID, Text: part.Text, Voice: part.Voice}
	key := partKey(conn, part)
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT id, mime FROM chat_audio WHERE row_id = ? AND key = ?`, rowID, key).Scan(&out.ID, &out.MIME)
	})
	if err == nil || !errors.Is(err, storage.ErrNoRows) {
		return out, err
	}
	if err := m.deps.Store.Room(ctx); err != nil {
		return out, err
	}
	data, mime, ext, err := m.generate(ctx, job, conn, part)
	if err != nil {
		return out, err
	}
	out.ID, out.MIME = uuid.NewString(), mime
	path, err := media.ChatAudioRelPath(chatID, out.ID, ext)
	if err != nil {
		return out, err
	}
	m.saving.RLock()
	defer m.saving.RUnlock()
	if err := m.deps.Store.WriteAdmitted(ctx, path, data); err != nil {
		return out, err
	}
	err = m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		res, err := tx.Exec(ctx, `INSERT INTO chat_audio (id, row_id, key, mime, storage_path, created_at)
			SELECT ?, id, ?, ?, ?, ? FROM chat_row WHERE id = ?`,
			out.ID, key, mime, path, m.deps.Clock().UnixMilli(), rowID)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n == 0 {
			return errors.Join(err, context.Canceled) // the row was deleted meanwhile
		}
		return nil
	})
	if err != nil {
		return out, errors.Join(err, m.deps.Store.Delete(context.WithoutCancel(ctx), path))
	}
	return out, nil
}

// generate makes one speech call under the job's shared provider limits.
func (m *Manager) generate(ctx context.Context, job *generation.JobHandle, conn provider.ConnectionSnapshot, part Part) (data []byte, mime, ext string, err error) {
	err = job.ProviderCall(ctx, conn.ProviderIdentityKey, func(ctx context.Context) error {
		var err error
		data, err = m.deps.Generate(ctx, provider.SpeechRequest{
			Connection: conn, Text: part.Text, Voice: part.Voice,
			Tag: provider.CallTag{ChatID: job.ChatID(), JobID: job.ID(), Purpose: "speech"},
		})
		return err
	})
	if err != nil {
		return nil, "", "", err
	}
	mime, ext, ok := media.DetectAudioMIME(data)
	if !ok {
		return nil, "", "", apperr.New(apperr.CodeUpstream, "speech provider returned an unsupported audio type", nil)
	}
	return data, mime, ext, nil
}

// dropStale removes this row's audio that no longer matches any of its texts,
// and the audio of rows that are gone from the chat. Rows a running regenerate
// may still put back (replaced_row) keep theirs.
func (m *Manager) dropStale(ctx context.Context, chatID, rowID string, keep map[string]bool) error {
	var paths []string
	err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		paths = nil
		rows, err := tx.Query(ctx, `SELECT id, row_id, key, storage_path FROM chat_audio
			WHERE row_id = ? OR row_id NOT IN (SELECT id FROM chat_row UNION ALL SELECT id FROM replaced_row)`, rowID)
		if err != nil {
			return err
		}
		var ids []string
		for rows.Next() {
			var id, owner, key, path string
			if err := rows.Scan(&id, &owner, &key, &path); err != nil {
				_ = rows.Close()
				return err
			}
			if owner != rowID || !keep[key] {
				ids, paths = append(ids, id), append(paths, path)
			}
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, id := range ids {
			if _, err := tx.Exec(ctx, `DELETE FROM chat_audio WHERE id = ?`, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, path := range paths {
		err = errors.Join(err, m.deps.Store.Delete(ctx, path))
	}
	return err
}

// OpenBytes opens one spoken part. Audio of a row that is gone is not found.
func (m *Manager) OpenBytes(ctx context.Context, chatID, audioID string) (*os.File, string, error) {
	var path, mime string
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT storage_path, mime FROM chat_audio
			WHERE id = ? AND row_id IN (SELECT id FROM chat_row)`, strings.TrimSpace(audioID)).Scan(&path, &mime)
	})
	if errors.Is(err, storage.ErrNoRows) {
		return nil, "", apperr.NotFound("audio not found")
	}
	if err != nil {
		return nil, "", err
	}
	file, _, err := m.deps.Store.Open(ctx, path)
	return file, mime, err
}

var _ generation.Executor = (*Manager)(nil)
