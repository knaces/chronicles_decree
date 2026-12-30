package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// ModeMusic is the mode of a model that makes music.
const ModeMusic = "audio_music"

// MusicRequest asks for one instrumental track.
type MusicRequest struct {
	Model  string
	Prompt string
	// Seconds is the length asked for; 0 leaves it to the model.
	Seconds int
	Params  map[string]any
}

// MusicProtocol is the optional protocol capability to make music.
type MusicProtocol interface {
	generateMusic(ctx context.Context, call musicCall, req MusicRequest) (SpeechResult, error)
	// musicModels lists the models that make music.
	musicModels(ctx context.Context, call musicCall) ([]Model, error)
}

// musicCall is one provider as a music protocol calls it.
type musicCall struct {
	c        *Client
	protocol Protocol
	ep       Endpoint
	auth     Auth
	headers  map[string]string
}

// musicPatience bounds one track: a computer of the user's own may need as long
// as the track plays, and longer while it is busy.
const musicPatience = 30 * time.Minute

// SupportsMusic reports whether p can make music.
func SupportsMusic(p Protocol) bool {
	if kind, ok := p.(*openAIProtocol); ok {
		return kind.kind.name == ProtocolNanoGPT
	}
	_, ok := p.(MusicProtocol)
	return ok
}

func (c *Client) musicProtocol(protocol Protocol) (MusicProtocol, error) {
	if music, ok := protocol.(MusicProtocol); ok && SupportsMusic(protocol) {
		return music, nil
	}
	return nil, apperr.NotConfigured("this API's protocol does not support music")
}

// GenerateMusic makes one track.
func (c *Client) GenerateMusic(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req MusicRequest) (SpeechResult, error) {
	music, err := c.musicProtocol(protocol)
	if err != nil {
		return SpeechResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, musicPatience)
	defer cancel()
	return music.generateMusic(ctx, musicCall{c, protocol, ep, auth, headers}, req)
}

// generateMusic uses the speech address, which NanoGPT's music models share.
func (p *openAIProtocol) generateMusic(ctx context.Context, call musicCall, req MusicRequest) (SpeechResult, error) {
	typed := map[string]any{"input": req.Prompt, "response_format": "mp3"}
	if req.Seconds > 0 {
		typed["duration"] = req.Seconds
	}
	return call.c.GenerateSpeech(ctx, call.protocol, call.ep, call.auth, call.headers,
		&Request{Kind: "speech", Model: req.Model, Typed: typed, Params: req.Params})
}

func (p *openAIProtocol) musicModels(ctx context.Context, call musicCall) ([]Model, error) {
	body, _, err := call.c.getList(ctx, call.protocol, call.ep, call.auth, call.headers, "/api/v1/audio-models")
	if err != nil {
		return nil, err
	}
	all, err := p.ParseModels(body)
	if err != nil {
		return nil, &UpstreamError{Message: "provider model list could not be decoded", Type: "parse"}
	}
	models := []Model{}
	for _, model := range all {
		if model.Mode == ModeMusic {
			models = append(models, model)
		}
	}
	return models, nil
}

// generateMusic lets KoboldCpp plan the track, then make it. One lock guards the
// whole program: a chat waits meanwhile, but may go between the two steps.
func (p *koboldProtocol) generateMusic(ctx context.Context, call musicCall, req MusicRequest) (SpeechResult, error) {
	ask := map[string]any{"caption": req.Prompt, "lyrics": "[Instrumental]", "instrumental": true}
	if req.Seconds > 0 {
		ask["duration"] = req.Seconds
	}
	for key, value := range req.Params {
		ask[key] = value
	}
	planned, _, err := call.post(ctx, "/api/extra/music/prepare", ask, 4<<20)
	if err != nil {
		return SpeechResult{}, err
	}
	var plan map[string]any
	if err := json.Unmarshal(planned, &plan); err != nil || len(plan) == 0 {
		return SpeechResult{}, &UpstreamError{Message: "KoboldCpp could not plan the track. Is a music model loaded?", Type: "parse", providerText: providerErrorText(planned)}
	}
	plan["use_mp3"] = true
	track, kind, err := call.post(ctx, "/api/extra/music/generate", plan, maxSpeechBytes)
	if err == nil && len(track) == 0 {
		err = &UpstreamError{Message: "KoboldCpp returned no music", Type: "parse"}
	}
	return SpeechResult{Audio: track, ContentType: kind}, err
}

func (p *koboldProtocol) musicModels(ctx context.Context, call musicCall) ([]Model, error) {
	body, _, err := call.c.getList(ctx, call.protocol, call.ep, call.auth, call.headers, "/api/extra/version")
	if err != nil {
		return nil, err
	}
	var has struct {
		Music  bool   `json:"music"`
		Family string `json:"musicfamily"`
	}
	if err := json.Unmarshal(body, &has); err != nil {
		return nil, &UpstreamError{Message: "provider model list could not be decoded", Type: "parse"}
	}
	if !has.Music {
		return []Model{}, nil
	}
	// It names the family of the loaded model only.
	return []Model{{ID: firstNonEmpty(has.Family, "loaded"), Mode: ModeMusic, MetadataSource: "provider"}}, nil
}

func (call musicCall) post(ctx context.Context, path string, body map[string]any, limit int64) ([]byte, string, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, "", fmt.Errorf("api: encode request: %w", err)
	}
	res, err := call.c.do(ctx, call.protocol, call.ep, call.auth, call.headers, http.MethodPost, path, payload, "*/*")
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = res.Body.Close() }()
	reader := newIdleReader(res.Body, call.c.idleTimeout(res))
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	switch {
	case err != nil:
		return nil, "", timeoutError(ctx, err)
	case res.StatusCode < 200 || res.StatusCode >= 300:
		return nil, "", upstreamStatusErrorWithHeader(res.StatusCode, string(data), res.Header)
	case int64(len(data)) > limit:
		return nil, "", &UpstreamError{Message: "provider returned too much data", Type: "parse"}
	}
	return data, res.Header.Get("Content-Type"), nil
}
