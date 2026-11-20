// Native multimodal image generation: one chat-completions request that
// returns image data directly (OpenAI-compatible image modality).
package image

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
)

// NativeChat generates images through an OpenAI-compatible chat-completions
// endpoint with the image modality enabled. The connection's model must
// support image output (for example an image-capable GPT or Gemini model on
// a compatible gateway); provider-specific knobs ride in
// params.image.request_json and merge last.
type NativeChat struct {
	HTTP *http.Client
}

// nativeDefaultPath is the chat-completions endpoint used when the image
// options do not override it.
const nativeDefaultPath = "/chat/completions"

// GenerateNative sends the scene messages to the provider and extracts the
// returned image (data URL, inline base64, or URL). Positive width/height,
// steps, CFG, and seed have no provider-neutral chat-completions spelling, so
// they are left to request_json; the negative prompt is appended as an
// instruction instead.
func (p *NativeChat) GenerateNative(ctx context.Context, rc api.ResolvedConnection, secret string, req Request, opts api.ImageOptions, messages []api.Message) (Result, error) {
	path := strings.TrimSpace(opts.Path)
	if path == "" {
		path = strings.TrimSpace(rc.ChatPath)
	}
	if path == "" {
		path = nativeDefaultPath
	}
	msgs := make([]api.Message, 0, len(messages)+2)
	msgs = append(msgs, messages...)
	if len(msgs) == 0 {
		if prompt := strings.TrimSpace(req.Prompt); prompt != "" {
			msgs = append(msgs, api.Message{Role: "user", Content: prompt})
		}
	}
	if negative := strings.TrimSpace(req.Negative); negative != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: "Avoid depicting: " + negative})
	}
	if len(msgs) == 0 {
		return Result{}, fmt.Errorf("image: native generation requires a prompt or messages")
	}

	body := map[string]any{
		"model":      rc.Model,
		"messages":   msgs,
		"modalities": []string{"image", "text"},
		"n":          1,
	}
	if len(opts.RequestJSON) > 0 {
		var extra map[string]any
		if json.Unmarshal(opts.RequestJSON, &extra) == nil {
			for k, v := range extra {
				body[k] = v
			}
		}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return Result{}, fmt.Errorf("image: encode request: %w", err)
	}
	timeout := 180 * time.Second
	if opts.TimeoutSecs > 0 {
		timeout = time.Duration(opts.TimeoutSecs) * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	raw, err := api.DoJSON(ctx, p.HTTP, rc, secret, api.OutboundRequest{
		Method: http.MethodPost, Path: path, Body: payload,
	}, 64<<20)
	if err != nil {
		return Result{}, err
	}

	source, err := nativeImageSource(raw)
	if err != nil {
		return Result{}, err
	}
	data, mime, err := decodeImageSource(ctx, p.HTTP, source)
	if err != nil {
		return Result{}, err
	}
	return Result{Bytes: data, MIME: mime, Width: req.Width, Height: req.Height, Seed: req.Seed}, nil
}

// nativeImageSource finds the image reference in a chat-completions response.
// Providers disagree on where it lives, so the adapter accepts the common
// shapes: message.images[], content image parts, and the images-API data[]
// array (some gateways reuse it).
func nativeImageSource(raw []byte) (string, error) {
	var decoded struct {
		Choices []struct {
			Message struct {
				Content json.RawMessage `json:"content"`
				Images  []struct {
					ImageURL struct {
						URL string `json:"url"`
					} `json:"image_url"`
					URL string `json:"url"`
				} `json:"images"`
			} `json:"message"`
		} `json:"choices"`
		Data []struct {
			B64 string `json:"b64_json"`
			URL string `json:"url"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return "", fmt.Errorf("image: decode response: %w", err)
	}
	if len(decoded.Choices) > 0 {
		message := decoded.Choices[0].Message
		for _, img := range message.Images {
			if url := strings.TrimSpace(firstNonEmpty(img.ImageURL.URL, img.URL)); url != "" {
				return url, nil
			}
		}
		if source := imageSourceFromContent(message.Content); source != "" {
			return source, nil
		}
	}
	for _, item := range decoded.Data {
		if b64 := strings.TrimSpace(item.B64); b64 != "" {
			return "data:image/png;base64," + b64, nil
		}
		if url := strings.TrimSpace(item.URL); url != "" {
			return url, nil
		}
	}
	return "", fmt.Errorf("image: provider returned no image")
}

// nativePart is one content array part in a chat message.
type nativePart struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	ImageURL struct {
		URL string `json:"url"`
	} `json:"image_url"`
	InlineData struct {
		MIMEType string `json:"mime_type"`
		Data     string `json:"data"`
	} `json:"inline_data"`
}

// imageSourceFromContent reads a content-array image part (string content is
// text, never an image).
func imageSourceFromContent(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		// A bare data URL in string content is unambiguous image data; plain
		// text stays text.
		if strings.HasPrefix(strings.TrimSpace(text), "data:image/") {
			return strings.TrimSpace(text)
		}
		return ""
	}
	var parts []nativePart
	if json.Unmarshal(raw, &parts) != nil {
		return ""
	}
	for _, part := range parts {
		if url := strings.TrimSpace(part.ImageURL.URL); url != "" {
			return url
		}
		if data := strings.TrimSpace(part.InlineData.Data); data != "" {
			mime := strings.TrimSpace(part.InlineData.MIMEType)
			if mime == "" {
				mime = "image/png"
			}
			return "data:" + mime + ";base64," + data
		}
	}
	return ""
}

// decodeImageSource turns a data URL, HTTP(S) URL, or bare base64 payload
// into bytes plus a MIME type.
func decodeImageSource(ctx context.Context, client *http.Client, source string) ([]byte, string, error) {
	source = strings.TrimSpace(source)
	if rest, ok := strings.CutPrefix(source, "data:"); ok {
		meta, payload, ok := strings.Cut(rest, ",")
		if !ok {
			return nil, "", fmt.Errorf("image: malformed data URL")
		}
		if !strings.Contains(strings.ToLower(meta), ";base64") {
			return nil, "", fmt.Errorf("image: unsupported data URL encoding")
		}
		mime := strings.TrimSpace(strings.Split(meta, ";")[0])
		if mime == "" {
			mime = "image/png"
		}
		data, err := base64.StdEncoding.DecodeString(payload)
		if err != nil {
			return nil, "", fmt.Errorf("image: decode data URL: %w", err)
		}
		return data, mime, nil
	}
	if strings.HasPrefix(source, "http://") || strings.HasPrefix(source, "https://") {
		if client == nil {
			client = http.DefaultClient
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
		if err != nil {
			return nil, "", fmt.Errorf("image: build fetch request: %w", err)
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, "", fmt.Errorf("image: fetch result: %w", err)
		}
		defer func() { _ = res.Body.Close() }()
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return nil, "", fmt.Errorf("image: fetch result status %d", res.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
		if err != nil {
			return nil, "", fmt.Errorf("image: read result: %w", err)
		}
		mime := strings.TrimSpace(res.Header.Get("Content-Type"))
		if mime == "" {
			mime = "image/png"
		}
		return data, mime, nil
	}
	data, err := base64.StdEncoding.DecodeString(source)
	if err != nil {
		return nil, "", fmt.Errorf("image: decode image data: %w", err)
	}
	return data, "image/png", nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
