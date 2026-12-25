package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// maxSpeechBytes bounds one spoken part (minutes of uncompressed audio).
const maxSpeechBytes = 64 << 20

// SpeechProtocol is the optional protocol capability for text to speech: an
// OpenAI-style endpoint that takes {model, input, voice, response_format} and
// answers with the audio bytes.
type SpeechProtocol interface {
	SpeechPath() string
}

// SupportsSpeech reports whether p implements the text-to-speech capability.
func SupportsSpeech(p Protocol) bool {
	_, ok := p.(SpeechProtocol)
	return ok
}

// SpeechPath returns the OpenAI-style speech endpoint path.
func (p *openAIProtocol) SpeechPath() string { return p.kind.speechPath }

// GenerateSpeech performs one speech request and returns the audio bytes and the
// provider's id for the call when a header names one. An
// answer that says it is text or JSON is a provider error, whatever its status.
func (c *Client) GenerateSpeech(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req *Request) (audio []byte, responseID string, err error) {
	speech, ok := protocol.(SpeechProtocol)
	if !ok {
		return nil, "", apperr.NotConfigured("this API's protocol does not support speech")
	}
	body, err := buildBody(protocol, req)
	if err != nil {
		return nil, "", err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, "", fmt.Errorf("api: encode request: %w", err)
	}
	reqCtx, cancel := c.requestContext(ctx)
	defer cancel()
	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodPost, speech.SpeechPath(), payload, "audio/*, application/octet-stream")
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = res.Body.Close() }()
	reader := newIdleReader(res.Body, c.idleTimeout(res))
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, maxSpeechBytes+1))
	if err != nil {
		return nil, "", timeoutError(reqCtx, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, "", upstreamStatusErrorWithHeader(res.StatusCode, string(data), res.Header)
	}
	kind := strings.ToLower(res.Header.Get("Content-Type"))
	switch {
	case strings.HasPrefix(kind, "text/"), strings.Contains(kind, "json"):
		return nil, "", &UpstreamError{Message: "provider answered a speech request without audio", Type: "parse"}
	case len(data) == 0:
		return nil, "", &UpstreamError{Message: "provider returned no audio", Type: "parse"}
	case len(data) > maxSpeechBytes:
		return nil, "", &UpstreamError{Message: "provider returned too much audio for one part", Type: "parse"}
	}
	return data, res.Header.Get("X-Generation-Id"), nil
}
