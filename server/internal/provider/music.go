package provider

import (
	"context"
	"encoding/json"
	"fmt"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/modelinfo"
	vals "chronicles-decree/server/internal/values"
)

// MusicOptions is the strict typed option schema for music connections.
type MusicOptions struct {
	// Seconds is the length asked for; absent leaves it to the model.
	Seconds *int `json:"seconds,omitempty"`
	// DailyMax stops tracks nobody asked for by hand once this many were made in
	// a day (0 = no limit). It is never sent.
	DailyMax *int `json:"daily_max,omitempty"`
	// DuringChat lets tracks the story asks for be made while a chat is open.
	// Absent, it is off where the same program writes the chat. Never sent.
	DuringChat  *bool          `json:"during_chat,omitempty"`
	ExtraParams map[string]any `json:"extra_params,omitempty"`
}

// maxTrackSeconds is the longest track a connection may ask for.
const maxTrackSeconds = 600

// MusicRequest asks a music connection for one track.
type MusicRequest struct {
	ConnectionID string
	Prompt       string
	Seconds      int // 0 = the connection's own
	Tag          CallTag
}

// CheckMusicConnection reports whether a connection can make music.
func CheckMusicConnection(snap ConnectionSnapshot) error {
	if snap.Type != "music" {
		return apperr.Validation("invalid connection type", fmt.Sprintf("connection type %q cannot make music", snap.Type))
	}
	protocol, ok := api.DefaultRegistry().Get(snap.Protocol)
	if !ok || !api.SupportsMusic(protocol) {
		return apperr.NotConfigured(fmt.Sprintf("protocol %q does not support music", snap.Protocol))
	}
	return nil
}

// GenerateMusic makes one track and counts it for the day.
func (m *Manager) GenerateMusic(ctx context.Context, req MusicRequest) ([]byte, error) {
	conn, err := m.GetConnection(ctx, req.ConnectionID)
	if err != nil {
		return nil, err
	}
	base, err := m.connectionBase(ctx, conn)
	if err != nil {
		return nil, err
	}
	if err := CheckMusicConnection(ConnectionSnapshot{Type: conn.Type, Protocol: base.apiRow.Protocol}); err != nil {
		return nil, err
	}
	target, err := m.finishUpstreamTarget(ctx, base)
	if err != nil {
		return nil, err
	}
	opts, err := musicOptions(conn)
	if err != nil {
		return nil, err
	}
	if req.Seconds == 0 && opts.Seconds != nil {
		req.Seconds = *opts.Seconds
	}
	m.refreshListed(target.apiRow.ID, target.apiRow.Protocol)
	errs := m.errorReporter(target.auth, target.headers)
	call := m.trackCall(ctx, OpenChatRequest{Tag: req.Tag}, target, &api.Request{Kind: "speech", Model: conn.Model})
	made, err := m.client.GenerateMusic(ctx, target.protocol, target.endpoint, target.auth, target.headers, api.MusicRequest{
		Model: conn.Model, Prompt: req.Prompt, Seconds: req.Seconds, Params: vals.CloneMap(opts.ExtraParams),
	})
	data := made.Audio
	if err == nil && made.URL != "" {
		data, err = fetchResultURL(ctx, "music", made.URL, maxSpeechResultBytes, upstreamBaseAllowsLocalResult(target.apiRow))
	}
	if err != nil {
		err = errs.appError(ctx, err)
	}
	call.finishMusic(data, made.ResponseID, err)
	if err != nil {
		return nil, err
	}
	if err := m.countMade(context.WithoutCancel(ctx), conn.ID, 1); err != nil {
		return nil, apperr.Internal(err)
	}
	return data, nil
}

// finishMusic reports one track, priced by what the provider's own list asks
// for one, else by the catalog's price of a second of sound.
func (t *callTracker) finishMusic(track []byte, responseID string, err error) {
	if t == nil {
		return
	}
	t.report.Request = nil
	t.report.AudioSeconds = audioSeconds(track)
	t.report.ResponseID = responseID
	if t.m.models != nil {
		t.track = t.m.models.Listed(t.apiID, t.report.Model).Track
	}
	t.finishMedia(err, len(track) > 0, func(entry modelinfo.Entry) (float64, bool) {
		if t.track != nil {
			return t.track.Cost(t.report.AudioSeconds), true
		}
		return entry.SpeechCost(0, 0, t.report.AudioSeconds)
	})
}

func musicOptions(conn Connection) (MusicOptions, error) {
	var opts MusicOptions
	raw, err := json.Marshal(connectionOptionsMap(conn.Options))
	if err == nil {
		err = json.Unmarshal(raw, &opts)
	}
	if err != nil {
		return opts, apperr.Internal(fmt.Errorf("provider: decode music options: %w", err))
	}
	return opts, nil
}

func normalizeMusicOptions(opts MusicOptions) (map[string]any, error) {
	if err := validateExtraParams(opts.ExtraParams); err != nil {
		return nil, err
	}
	out := map[string]any{}
	if v := opts.Seconds; v != nil {
		if *v < 1 || *v > maxTrackSeconds {
			return nil, apperr.Validation("invalid options", fmt.Sprintf("seconds must be from 1 to %d", maxTrackSeconds))
		}
		out["seconds"] = *v
	}
	if v := opts.DailyMax; v != nil {
		if *v < 0 {
			return nil, apperr.Validation("invalid options", "daily_max must be >= 0")
		}
		if *v > 0 {
			out["daily_max"] = *v
		}
	}
	if opts.DuringChat != nil {
		out["during_chat"] = *opts.DuringChat
	}
	if len(opts.ExtraParams) > 0 {
		out["extra_params"] = opts.ExtraParams
	}
	return out, nil
}

// OwnMusicProgram reports whether a connection's music is made by a program on
// the user's side, which may be the one that writes the chat, and not by an
// online service with room for both.
func OwnMusicProgram(conn ConnectionSnapshot) bool { return conn.Protocol != api.ProtocolNanoGPT }
