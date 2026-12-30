package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	vals "chronicles-decree/server/internal/values"
)

// SpeechFormats are the audio formats a speech connection may ask for. Raw PCM
// is left out: browsers cannot play it.
var SpeechFormats = []string{"mp3", "opus", "aac", "flac", "wav"}

// SpeechRequest asks a tts connection to read Text. An empty Voice uses the
// connection's own. Connection is what the caller resolved: a text is read in
// several calls, and all of them must sound alike.
type SpeechRequest struct {
	Connection ConnectionSnapshot
	Text       string
	Voice      string
	Tag        CallTag
}

// CheckSpeechConnection reports whether a connection can generate speech.
func CheckSpeechConnection(snap ConnectionSnapshot) error {
	if snap.Type != "tts" {
		return apperr.Validation("invalid connection type", fmt.Sprintf("connection type %q cannot generate speech", snap.Type))
	}
	protocol, ok := api.DefaultRegistry().Get(snap.Protocol)
	if !ok || !api.SupportsSpeech(protocol) {
		return apperr.NotConfigured(fmt.Sprintf("protocol %q does not support speech", snap.Protocol))
	}
	return nil
}

// maxSpeechResultBytes bounds a spoken part downloaded from its own address.
const maxSpeechResultBytes = 64 << 20

// GenerateSpeech reads one text aloud and returns the audio bytes. The API and
// its key are read for each call, so a new key counts at once.
func (m *Manager) GenerateSpeech(ctx context.Context, req SpeechRequest) ([]byte, error) {
	conn, err := m.GetConnection(ctx, req.Connection.ID)
	if err != nil {
		return nil, err
	}
	conn.Type, conn.APIID, conn.Model = req.Connection.Type, req.Connection.APIID, req.Connection.Model
	conn.Options, conn.ExtraHeaders = req.Connection.Options, req.Connection.ExtraHeaders
	base, err := m.connectionBase(ctx, conn)
	if err != nil {
		return nil, err
	}
	if err := CheckSpeechConnection(ConnectionSnapshot{Type: conn.Type, Protocol: base.apiRow.Protocol}); err != nil {
		return nil, err
	}
	target, err := m.finishUpstreamTarget(ctx, base)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(connectionOptionsMap(conn.Options))
	if err != nil {
		return nil, apperr.Internal(err)
	}
	var opts SpeechOptions
	if err := json.Unmarshal(raw, &opts); err != nil {
		return nil, apperr.Internal(fmt.Errorf("provider: decode speech options: %w", err))
	}
	// Gemini's voices at NanoGPT give WAV and refuse any other format.
	format := "mp3"
	if target.apiRow.Protocol == api.ProtocolNanoGPT && strings.Contains(strings.ToLower(conn.Model), "gemini") {
		format = "wav"
	}
	typed := map[string]any{"input": req.Text, "response_format": format}
	if voice := imageStringOverride(req.Voice, opts.Voice); voice != "" {
		typed["voice"] = voice
	}
	if opts.ResponseFormat != nil {
		typed["response_format"] = *opts.ResponseFormat
	}
	if opts.Speed != nil {
		typed["speed"] = *opts.Speed
	}
	if opts.Instructions != nil {
		typed["instructions"] = *opts.Instructions
	}
	errs := m.errorReporter(target.auth, target.headers)
	apiReq := &api.Request{Kind: "speech", Model: conn.Model, Typed: typed, Params: vals.CloneMap(opts.ExtraParams)}
	call := m.trackCall(ctx, OpenChatRequest{Tag: req.Tag}, target, apiReq)
	spoken, err := m.client.GenerateSpeech(ctx, target.protocol, target.endpoint, target.auth, target.headers, apiReq)
	data, id := spoken.Audio, spoken.ResponseID
	if err == nil && spoken.URL != "" {
		data, err = fetchResultURL(ctx, "speech", spoken.URL, maxSpeechResultBytes, upstreamBaseAllowsLocalResult(target.apiRow))
	}
	if err != nil {
		err = errs.appError(ctx, err)
	}
	call.finishSpeech(req.Text, data, id, err)
	return data, err
}

func normalizeSpeechOptions(opts SpeechOptions) (map[string]any, error) {
	if opts.Speed != nil && *opts.Speed <= 0 {
		return nil, apperr.Validation("invalid options", "speed must be > 0")
	}
	if err := validateExtraParams(opts.ExtraParams); err != nil {
		return nil, err
	}
	out := map[string]any{}
	for key, value := range map[string]*string{
		"voice": opts.Voice, "instructions": opts.Instructions, "response_format": opts.ResponseFormat,
	} {
		if value != nil && strings.TrimSpace(*value) != "" {
			out[key] = strings.TrimSpace(*value)
		}
	}
	if format, ok := out["response_format"].(string); ok && !slices.Contains(SpeechFormats, format) {
		return nil, apperr.Validation("invalid options", "response_format must be one of "+strings.Join(SpeechFormats, ", "))
	}
	if opts.Speed != nil {
		out["speed"] = *opts.Speed
	}
	if len(opts.ExtraParams) > 0 {
		out["extra_params"] = opts.ExtraParams
	}
	return out, nil
}
