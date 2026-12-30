package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// maxSpeechBytes bounds one spoken part (minutes of uncompressed audio).
const maxSpeechBytes = 64 << 20

// SpeechProtocol is the optional protocol capability for text to speech: an
// OpenAI-style endpoint that takes {model, input, voice, response_format} and
// answers with the audio bytes.
type SpeechProtocol interface {
	SpeechPath() string
	// VoicesPath is where the voice names are listed: a list of voices, or of
	// speech models that each name theirs.
	VoicesPath() string
}

// Voice is one voice a provider lists. ID is what a request sends.
type Voice struct {
	ID   string
	Name string // empty when the provider only gives an id
}

// SupportsSpeech reports whether p implements the text-to-speech capability.
func SupportsSpeech(p Protocol) bool {
	_, ok := p.(SpeechProtocol)
	return ok
}

// SpeechPath returns the OpenAI-style speech endpoint path.
func (p *openAIProtocol) SpeechPath() string { return p.kind.speechPath }

// VoicesPath returns the kind's voice listing path.
func (p *openAIProtocol) VoicesPath() string {
	return firstNonEmpty(p.kind.voicesPath, p.kind.speechModelsPath)
}

// ListVoices fetches the voices of one speech model. A server without a voice
// list gives none; that is not an error, because the endpoint is an extra.
func (c *Client) ListVoices(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, model string) ([]Voice, error) {
	speech, ok := protocol.(SpeechProtocol)
	if !ok {
		return nil, apperr.NotConfigured("this API's protocol does not support speech")
	}
	body, _, err := c.getList(ctx, protocol, ep, auth, headers, speech.VoicesPath())
	var upstream *UpstreamError
	if errors.As(err, &upstream) && (upstream.Status == http.StatusNotFound || upstream.Status == http.StatusMethodNotAllowed || upstream.Status == http.StatusNotImplemented) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return parseVoices(body, model)
}

// parseVoices reads {"voices": [...]} (local servers) or {"data": [models]}
// (OpenRouter names them supported_voices, NanoGPT supported_parameters.voices).
func parseVoices(body []byte, model string) ([]Voice, error) {
	var list struct {
		Voices []json.RawMessage `json:"voices"`
		Data   []struct {
			ID         string            `json:"id"`
			Voices     []json.RawMessage `json:"supported_voices"`
			Parameters json.RawMessage   `json:"supported_parameters"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		return nil, &UpstreamError{Message: "provider voice list could not be decoded", Type: "parse"}
	}
	raw := list.Voices
	for _, entry := range list.Data {
		if entry.ID != model {
			continue
		}
		raw = entry.Voices
		var params struct {
			Voices []json.RawMessage `json:"voices"`
		}
		// OpenRouter sends a list of names here, which holds no voices.
		if json.Unmarshal(entry.Parameters, &params) == nil && len(raw) == 0 {
			raw = params.Voices
		}
		break
	}
	out := make([]Voice, 0, len(raw))
	seen := map[string]bool{}
	for _, item := range raw {
		var voice struct{ ID, Name string }
		if json.Unmarshal(item, &voice.ID) != nil && json.Unmarshal(item, &voice) != nil {
			continue
		}
		voice.ID, voice.Name = strings.TrimSpace(voice.ID), strings.TrimSpace(voice.Name)
		if voice.ID == "" {
			voice.ID = voice.Name
		}
		if voice.ID == "" || seen[voice.ID] {
			continue
		}
		if voice.Name == voice.ID {
			voice.Name = ""
		}
		seen[voice.ID] = true
		out = append(out, Voice(voice))
	}
	return out, nil
}

// SpeechResult is one spoken part: the sound, or the public address it is kept
// at, and the provider's id for the call when it names one.
type SpeechResult struct {
	Audio      []byte
	URL        string
	ResponseID string
	// ContentType is what the provider called Audio.
	ContentType string
}

// speechJobProtocol is a protocol that answers some speech models with a ticket
// instead of sound: the job is asked about until the sound is ready.
type speechJobProtocol interface {
	// speechJob reads a ticket; the path asks about its job.
	speechJob(body []byte, model string) (statusPath, runID string)
}

// speechJobPatience bounds the wait for one job (NanoGPT suggests 2-3 minutes).
var speechJobPatience = 3 * time.Minute

// speechJobPause is the time between two questions about a job.
var speechJobPause = 1500 * time.Millisecond

func (p *openAIProtocol) speechJob(body []byte, model string) (string, string) {
	if p.kind.name != ProtocolNanoGPT {
		return "", ""
	}
	var ticket struct {
		Status        string      `json:"status"`
		RunID         string      `json:"runId"`
		Cost          json.Number `json:"cost"`
		PaymentSource string      `json:"paymentSource"`
		IsAPIRequest  *bool       `json:"isApiRequest"`
	}
	if json.Unmarshal(body, &ticket) != nil || ticket.Status != "pending" || ticket.RunID == "" {
		return "", ""
	}
	// The status address gives a failed job its money back when it is told what
	// was charged.
	query := url.Values{"runId": {ticket.RunID}, "model": {model}}
	if ticket.Cost != "" {
		query.Set("cost", ticket.Cost.String())
	}
	if ticket.PaymentSource != "" {
		query.Set("paymentSource", ticket.PaymentSource)
	}
	if ticket.IsAPIRequest != nil {
		query.Set("isApiRequest", strconv.FormatBool(*ticket.IsAPIRequest))
	}
	return "/api/tts/status?" + query.Encode(), ticket.RunID
}

// awaitSpeech asks about a speech job until it has an address for the sound.
func (c *Client) awaitSpeech(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, path string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, speechJobPatience)
	defer cancel()
	for {
		select {
		case <-ctx.Done():
			return "", timeoutError(ctx, ctx.Err())
		case <-time.After(speechJobPause):
		}
		body, _, err := c.getList(ctx, protocol, ep, auth, headers, path)
		if err != nil {
			return "", err
		}
		var state struct {
			Status   string          `json:"status"`
			AudioURL string          `json:"audioUrl"`
			Error    json.RawMessage `json:"error"`
		}
		if err := json.Unmarshal(body, &state); err != nil {
			return "", &UpstreamError{Message: "provider speech job answer could not be decoded", Type: "parse"}
		}
		switch {
		case state.Status == "completed" && state.AudioURL != "":
			return state.AudioURL, nil
		case state.Status == "pending":
		default:
			return "", &UpstreamError{Type: "provider_error", Message: "provider could not make the audio", providerText: providerErrorText(state.Error)}
		}
	}
}

// GenerateSpeech performs one speech request. An answer that says it is text or
// JSON is a provider error, whatever its status, unless it is the ticket of a
// job this protocol knows how to wait for, or names where the sound is.
func (c *Client) GenerateSpeech(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req *Request) (SpeechResult, error) {
	none := SpeechResult{}
	speech, ok := protocol.(SpeechProtocol)
	if !ok {
		return none, apperr.NotConfigured("this API's protocol does not support speech")
	}
	body, err := buildBody(protocol, req)
	if err != nil {
		return none, err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return none, fmt.Errorf("api: encode request: %w", err)
	}
	reqCtx, cancel := c.requestContext(ctx)
	defer cancel()
	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodPost, speech.SpeechPath(), payload, "audio/*, application/octet-stream")
	if err != nil {
		return none, err
	}
	defer func() { _ = res.Body.Close() }()
	reader := newIdleReader(res.Body, c.idleTimeout(res))
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, maxSpeechBytes+1))
	if err != nil {
		return none, timeoutError(reqCtx, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return none, upstreamStatusErrorWithHeader(res.StatusCode, string(data), res.Header)
	}
	kind := strings.ToLower(res.Header.Get("Content-Type"))
	switch {
	case strings.HasPrefix(kind, "text/"), strings.Contains(kind, "json"):
		if jobs, ok := protocol.(speechJobProtocol); ok {
			if path, runID := jobs.speechJob(data, req.Model); path != "" {
				audioURL, err := c.awaitSpeech(ctx, protocol, ep, auth, headers, path)
				if err != nil {
					return none, err
				}
				return SpeechResult{URL: audioURL, ResponseID: runID}, nil
			}
		}
		var named struct {
			AudioURL string `json:"audioUrl"`
		}
		if json.Unmarshal(data, &named) == nil && named.AudioURL != "" {
			return SpeechResult{URL: named.AudioURL}, nil
		}
		return none, &UpstreamError{Message: "provider answered a speech request without audio", Type: "parse", providerText: providerErrorText(data)}
	case len(data) == 0:
		return none, &UpstreamError{Message: "provider returned no audio", Type: "parse"}
	case len(data) > maxSpeechBytes:
		return none, &UpstreamError{Message: "provider returned too much audio for one part", Type: "parse"}
	}
	return SpeechResult{Audio: data, ResponseID: res.Header.Get("X-Generation-Id"), ContentType: kind}, nil
}
