package provider

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	vals "chronicles-decree/server/internal/values"
	"chronicles-decree/server/internal/webfetch"
)

// ImageBackend names one closed image generation backend. The backend is
// selected from the connection type and protocol; unsupported types or protocols fail typed
// and never fall back to another backend.
type ImageBackend string

const (
	// ImageBackendOpenAI posts to an OpenAI-style /images/generations endpoint.
	ImageBackendOpenAI ImageBackend = "openai_images"
	// ImageBackendNativeChat posts a native chat-completions request with the
	// image modality enabled and parses images from the response.
	ImageBackendNativeChat ImageBackend = "native_chat"
	// ImageBackendLocal runs a program such as Automatic1111, ComfyUI or SwarmUI
	// through its own API.
	ImageBackendLocal ImageBackend = "local"
)

// GeneratedImage is one decoded image result with its sniffed MIME type.
type GeneratedImage struct {
	Data          []byte
	MIME          string
	RevisedPrompt string
}

// GenerateImageRequest is one image generation request. Width/Height/Steps
// override stored options when > 0; CFG/Seed are explicit pointers so a caller
// can override a stored non-zero option with an explicit 0. Negative/Size/
// Quality/Style/ResponseFormat override when non-empty.
type GenerateImageRequest struct {
	ConnectionID   string
	Prompt         string
	Negative       string
	Width          int
	Height         int
	Steps          int
	CFG            *float64
	Seed           *int64
	Size           string
	Quality        string
	Style          string
	ResponseFormat string
	Tag            CallTag
	// OnProgress hears how far the picture is, from a program that tells.
	OnProgress func(api.ImageProgress)
	// References are pictures to go by, in the order the prompt names them. The
	// caller asks ReferenceLimit first.
	References []ReferenceImage
}

// ReferenceImage is one picture sent along with an image request.
type ReferenceImage struct {
	MIME string
	Data []byte
}

// GenerateImageResult is the decoded result of one image generation request.
// Provider carries the closed protocol name (for example "openai" or
// "openrouter"), not an aggregate-routing provider slug; routing selection is
// protocol-owned on the request.
type GenerateImageResult struct {
	Images     []GeneratedImage
	Provider   string
	Model      string
	ResponseID string
	Usage      *api.Usage
}

// ImageBackendFor classifies the closed image backend set from a connection
// snapshot: image connections use the OpenAI-style images endpoint, chat
// connections use native chat-completions image modality. An optional
// registry selects the protocol set (the provider manager passes its own
// registry; package callers default to api.DefaultRegistry). Unsupported
// connection types or protocols fail with a typed application error.
func ImageBackendFor(snap ConnectionSnapshot, registries ...*api.Registry) (ImageBackend, error) {
	var backend ImageBackend
	switch strings.ToLower(strings.TrimSpace(snap.Type)) {
	case "image":
		backend = ImageBackendOpenAI
	case "chat":
		backend = ImageBackendNativeChat
	default:
		return "", apperr.Validation("invalid connection type",
			fmt.Sprintf("connection type %q cannot generate images", snap.Type))
	}
	reg := api.DefaultRegistry()
	if len(registries) > 0 && registries[0] != nil {
		reg = registries[0]
	}
	protocolName := strings.ToLower(strings.TrimSpace(snap.Protocol))
	protocol, ok := reg.Get(protocolName)
	switch {
	case ok && api.MakesImagesLocally(protocol) && backend == ImageBackendOpenAI:
		return ImageBackendLocal, nil
	case !ok || !api.SupportsImageGeneration(protocol) || api.MakesImagesLocally(protocol):
		return "", apperr.NotConfigured(fmt.Sprintf("protocol %q does not support image generation", snap.Protocol))
	}
	return backend, nil
}

// GenerateImage runs one image generation request for a resolved connection.
// Connection, API, protocol, secret, endpoint, and headers resolve through the
// same helpers as OpenChat; stored image options merge under non-zero request
// fields; result bytes decode with sniffed MIME. Errors map through
// the error reporter and the provider never retries.
func (m *Manager) GenerateImage(ctx context.Context, req GenerateImageRequest) (GenerateImageResult, error) {
	base, err := m.resolveConnectionRequestBase(ctx, req.ConnectionID)
	if err != nil {
		return GenerateImageResult{}, err
	}
	conn := base.connection
	snap := ConnectionSnapshot{
		ID:       conn.ID,
		Type:     conn.Type,
		Model:    conn.Model,
		Protocol: base.apiRow.Protocol,
		APIID:    base.apiRow.ID,
		Options:  vals.CloneMap(connectionOptionsMap(conn.Options)),
	}
	backend, err := ImageBackendFor(snap, m.reg)
	if err != nil {
		return GenerateImageResult{}, err
	}
	target, err := m.finishUpstreamTarget(ctx, base)
	if err != nil {
		return GenerateImageResult{}, err
	}
	apiReq, err := buildImageRequest(conn, backend, req)
	if err != nil {
		return GenerateImageResult{}, err
	}
	if backend == ImageBackendOpenAI {
		m.fitImageSize(ctx, conn, base.apiRow.Protocol, apiReq)
	}
	apiReq.OnProgress = req.OnProgress
	allowLocal := upstreamBaseAllowsLocalResult(target.apiRow)
	errs := m.errorReporter(target.auth, target.headers)
	call := m.trackCall(ctx, OpenChatRequest{Tag: req.Tag}, target, apiReq)
	if keep := apiReq.OnBody; keep != nil && len(apiReq.References) > 0 {
		apiReq.OnBody = func(body []byte) { keep(sentPicture.ReplaceAll(body, []byte("$1..."))) }
	}
	result, err := m.client.GenerateImage(ctx, target.protocol, target.endpoint, target.auth, target.headers, apiReq)
	if err == nil && (result == nil || len(result.Images) == 0) {
		err = imageParseError("image: provider returned no images")
	}
	if err != nil {
		err = errs.appError(ctx, err)
		call.finishImages(0, err)
		return GenerateImageResult{}, err
	}
	if call != nil {
		call.report.Reported, call.report.ResponseID = result.Usage, result.ResponseID
	}
	call.finishImages(len(result.Images), nil)
	if err := m.countImages(context.WithoutCancel(ctx), conn.ID, len(result.Images)); err != nil {
		slog.Default().Error("provider: count pictures of the day failed", "connection", conn.ID, "error", err)
	}
	out := GenerateImageResult{
		Images:     make([]GeneratedImage, 0, len(result.Images)),
		Provider:   snap.Protocol,
		Model:      conn.Model,
		ResponseID: result.ResponseID,
		Usage:      result.Usage,
	}
	for _, item := range result.Images {
		decoded, decodeErr := decodeImageData(ctx, item, backend == ImageBackendNativeChat, allowLocal)
		if decodeErr != nil {
			err := errs.appError(ctx, decodeErr)
			// The image was made; retrying the call would make another one.
			if ae, ok := apperr.From(err); ok && ae.Details != nil {
				ae.Details["retryable"] = false
			}
			return GenerateImageResult{}, err
		}
		out.Images = append(out.Images, decoded)
	}
	return out, nil
}

// buildImageRequest merges stored connection options under request overrides
// and maps them to the canonical api.Request for the selected backend.
func buildImageRequest(conn Connection, backend ImageBackend, req GenerateImageRequest) (*api.Request, error) {
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return nil, apperr.Validation("invalid image generation request", "prompt is required")
	}
	opts, err := imageOptionsForConnection(conn)
	if err != nil {
		return nil, err
	}
	var params map[string]any
	if len(opts.ExtraParams) > 0 {
		params = vals.CloneMap(opts.ExtraParams)
	}
	var references []api.ImageReference
	for _, ref := range req.References {
		references = append(references, api.ImageReference{MIME: ref.MIME, Data: base64.StdEncoding.EncodeToString(ref.Data)})
	}
	negative := imageStringOverride(req.Negative, opts.NegativePrompt)
	n := 1
	if opts.N != nil {
		n = *opts.N
	}
	switch backend {
	case ImageBackendOpenAI:
		width := imageIntOverride(req.Width, opts.Width)
		height := imageIntOverride(req.Height, opts.Height)
		steps := imageIntOverride(req.Steps, opts.Steps)
		cfg, cfgSet := imageFloatOverride(req.CFG, opts.CFG)
		seed, seedSet := imageInt64Override(req.Seed, opts.Seed)
		size := imageStringOverride(req.Size, opts.Size)
		quality := imageStringOverride(req.Quality, opts.Quality)
		style := imageStringOverride(req.Style, opts.Style)
		responseFormat := imageStringOverride(req.ResponseFormat, opts.ResponseFormat)
		typed := map[string]any{"prompt": prompt, "n": n}
		if strings.HasPrefix(conn.Model, "gpt-image") || strings.HasPrefix(conn.Model, "chatgpt-image") {
			// They always answer with the bytes and refuse a request that says
			// so. Nor do they have a field for a style, so the prompt says it.
			if style != "" && !strings.Contains(prompt, style) {
				typed["prompt"] = prompt + "\n" + style
			}
			style = ""
		} else if responseFormat == "" {
			responseFormat = "b64_json"
		}
		if responseFormat != "" {
			typed["response_format"] = responseFormat
		}
		if negative != "" {
			typed["negative_prompt"] = negative
		}
		if width > 0 && height > 0 {
			typed["size"] = fmt.Sprintf("%dx%d", width, height)
		} else if size != "" {
			typed["size"] = size
		}
		if steps > 0 {
			typed["steps"] = steps
		}
		if cfgSet {
			typed["cfg_scale"] = cfg
		}
		if seedSet {
			typed["seed"] = seed
		}
		if quality != "" {
			typed["quality"] = quality
		}
		if style != "" {
			typed["style"] = style
		}
		return &api.Request{
			Kind:       "images",
			Model:      conn.Model,
			Typed:      typed,
			Params:     params,
			References: references,
		}, nil
	case ImageBackendLocal:
		typed := map[string]any{"prompt": prompt}
		for key, text := range map[string]string{
			"negative_prompt": negative,
			"style":           imageStringOverride(req.Style, opts.Style),
			"sampler":         imageStringOverride("", opts.Sampler),
			"scheduler":       imageStringOverride("", opts.Scheduler),
		} {
			if text != "" {
				typed[key] = text
			}
		}
		for key, n := range map[string]int{
			"width":  imageIntOverride(req.Width, opts.Width),
			"height": imageIntOverride(req.Height, opts.Height),
			"steps":  imageIntOverride(req.Steps, opts.Steps),
		} {
			if n > 0 {
				typed[key] = n
			}
		}
		if cfg, ok := imageFloatOverride(req.CFG, opts.CFG); ok && cfg > 0 {
			typed["cfg_scale"] = cfg
		}
		if seed, ok := imageInt64Override(req.Seed, opts.Seed); ok {
			typed["seed"] = seed
		}
		if len(opts.Workflow) > 0 {
			typed["workflow"] = opts.Workflow
		}
		return &api.Request{Kind: "images", Model: conn.Model, Typed: typed, Params: params, References: references}, nil
	case ImageBackendNativeChat:
		messages := []api.Message{{Role: "user", Content: prompt}}
		if negative != "" {
			messages = append(messages, api.Message{Role: "system", Content: "Avoid depicting: " + negative})
		}
		typed := map[string]any{
			"modalities": []string{"image", "text"},
			"n":          n,
		}
		return &api.Request{
			Kind:     "chat",
			Model:    conn.Model,
			Messages: messages,
			Typed:    typed,
			Params:   params,
		}, nil
	default:
		return nil, apperr.Validation("unsupported image backend", string(backend))
	}
}

// imageOptionsForConnection decodes the stored connection options map through
// the typed ImageOptions schema. Chat connections carry chat options; image
// keys absent from that schema stay zero and only shared extra_params applies.
func imageOptionsForConnection(conn Connection) (ImageOptions, error) {
	options := connectionOptionsMap(conn.Options)
	if len(options) == 0 {
		return ImageOptions{}, nil
	}
	raw, err := json.Marshal(options)
	if err != nil {
		return ImageOptions{}, apperr.Internal(err)
	}
	var opts ImageOptions
	if err := json.Unmarshal(raw, &opts); err != nil {
		return ImageOptions{}, apperr.Internal(fmt.Errorf("provider: decode image options: %w", err))
	}
	if len(opts.ExtraParams) == 0 {
		opts.ExtraParams = nil
	}
	return opts, nil
}

func imageStringOverride(value string, fallback *string) string {
	if trimmed := strings.TrimSpace(value); trimmed != "" {
		return trimmed
	}
	if fallback != nil {
		return strings.TrimSpace(*fallback)
	}
	return ""
}

func imageIntOverride(value int, fallback *int) int {
	if value > 0 {
		return value
	}
	if fallback != nil {
		return *fallback
	}
	return 0
}

func imageFloatOverride(value *float64, fallback *float64) (float64, bool) {
	if value != nil {
		return *value, true
	}
	if fallback != nil {
		return *fallback, true
	}
	return 0, false
}

func imageInt64Override(value *int64, fallback *int64) (int64, bool) {
	if value != nil {
		return *value, true
	}
	if fallback != nil {
		return *fallback, true
	}
	return 0, false
}

// decodeImageData converts one provider ImageData payload into decoded bytes
// with a sniffed MIME type. Bare base64 strings are accepted only when the
// native chat source indicates them.
func decodeImageData(ctx context.Context, data api.ImageData, allowBareB64, allowLocal bool) (GeneratedImage, error) {
	revised := strings.TrimSpace(data.RevisedPrompt)
	if b64 := strings.TrimSpace(data.B64JSON); b64 != "" {
		if strings.HasPrefix(strings.ToLower(b64), "data:") {
			raw, err := decodeImageDataURL(b64)
			if err != nil {
				return GeneratedImage{}, err
			}
			return validateImagePayload(raw, revised)
		}
		raw, err := decodeBase64Image(b64)
		if err != nil {
			return GeneratedImage{}, imageParseError("image: decode b64_json: %v", err)
		}
		return validateImagePayload(raw, revised)
	}
	source := strings.TrimSpace(data.URL)
	if source == "" {
		return GeneratedImage{}, imageParseError("image: provider returned no image data")
	}
	if strings.HasPrefix(strings.ToLower(source), "data:") {
		raw, err := decodeImageDataURL(source)
		if err != nil {
			return GeneratedImage{}, err
		}
		return validateImagePayload(raw, revised)
	}
	if parsed, err := url.Parse(source); err == nil &&
		(strings.EqualFold(parsed.Scheme, "http") || strings.EqualFold(parsed.Scheme, "https")) &&
		parsed.Host != "" {
		raw, err := fetchResultURL(ctx, "image", source, maxImageResultBytes, allowLocal)
		if err != nil {
			return GeneratedImage{}, err
		}
		return validateImagePayload(raw, revised)
	}
	if allowBareB64 {
		raw, err := decodeBase64Image(source)
		if err != nil {
			return GeneratedImage{}, imageParseError("image: decode image data: %v", err)
		}
		return validateImagePayload(raw, revised)
	}
	return GeneratedImage{}, imageParseError("image: unsupported image source")
}

func decodeImageDataURL(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) < 5 || !strings.EqualFold(trimmed[:5], "data:") {
		return nil, imageParseError("image: malformed data URL")
	}
	meta, payload, ok := strings.Cut(trimmed[5:], ",")
	if !ok {
		return nil, imageParseError("image: malformed data URL")
	}
	if !strings.Contains(strings.ToLower(meta), ";base64") {
		return nil, imageParseError("image: unsupported data URL encoding")
	}
	data, err := decodeBase64Image(payload)
	if err != nil {
		return nil, imageParseError("image: decode data URL: %v", err)
	}
	return data, nil
}

func decodeBase64Image(value string) ([]byte, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, fmt.Errorf("empty base64 data")
	}
	data, err := base64.StdEncoding.DecodeString(value)
	if err == nil {
		return data, nil
	}
	if raw, rawErr := base64.RawStdEncoding.DecodeString(value); rawErr == nil {
		return raw, nil
	}
	return nil, err
}

// validateImagePayload returns the decoded bytes with a sniffed MIME type. The
// media package owns the closed supported image MIME set; the provider layer
// performs no parallel allowlist check (unsupported formats reject at the
// image executor boundary as a typed upstream error).
func validateImagePayload(data []byte, revisedPrompt string) (GeneratedImage, error) {
	if len(data) == 0 {
		return GeneratedImage{}, imageParseError("image: provider returned empty image data")
	}
	return GeneratedImage{
		Data:          data,
		MIME:          strings.ToLower(strings.TrimSpace(http.DetectContentType(data))),
		RevisedPrompt: strings.TrimSpace(revisedPrompt),
	}, nil
}

const (
	maxImageResultBytes     = 32 << 20
	imageResultFetchTimeout = 30 * time.Second
)

// fetchResultURL downloads one provider-returned result with a bounded
// timeout and size. Local targets are refused unless the upstream API base is
// itself local.
func fetchResultURL(ctx context.Context, what, rawURL string, maxBytes int64, allowLocal bool) ([]byte, error) {
	u, err := webfetch.ParseURL(rawURL)
	if err != nil {
		return nil, imageParseError("%s: unsupported result URL", what)
	}
	fetchCtx, cancel := context.WithTimeout(ctx, imageResultFetchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(fetchCtx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, imageParseError("%s: build result request: %v", what, err)
	}
	res, err := webfetch.NewClient(allowLocal).Do(req)
	if err != nil {
		if errors.Is(err, webfetch.ErrNotPublic) {
			return nil, imageParseError("%s: refusing local result address", what)
		}
		return nil, imageFetchError(fetchCtx, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, &api.UpstreamError{
			Status:  res.StatusCode,
			Type:    "fetch",
			Message: fmt.Sprintf("%s: result fetch status %d", what, res.StatusCode),
		}
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil {
		return nil, imageFetchError(fetchCtx, err)
	}
	if int64(len(data)) > maxBytes {
		return nil, imageParseError("%s: result exceeds %d bytes", what, maxBytes)
	}
	if len(data) == 0 {
		return nil, imageParseError("%s: result is empty", what)
	}
	return data, nil
}

func isLocalImageAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	return addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast()
}

// upstreamBaseAllowsLocalResult reports whether the API row's own endpoint
// host is loopback/local, which allows self-hosted providers to return local
// result URLs.
func upstreamBaseAllowsLocalResult(apiRow API) bool {
	host := ""
	switch strings.ToLower(strings.TrimSpace(apiRow.EndpointMode)) {
	case "fixed":
		host = strings.TrimSpace(apiRow.FixedHost)
	default:
		u, err := url.Parse(strings.TrimSpace(apiRow.BaseURL))
		if err != nil {
			return false
		}
		host = u.Hostname()
	}
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" {
		return false
	}
	if strings.EqualFold(host, ClientHost) || strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return true
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		return isLocalImageAddr(addr)
	}
	return false
}

func imageFetchError(ctx context.Context, err error) *api.UpstreamError {
	typ := "network"
	msg := err.Error()
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		typ = "timeout"
	} else if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
		typ = "canceled"
	}
	return &api.UpstreamError{Type: typ, Message: "image: fetch result: " + msg}
}

func imageParseError(format string, args ...any) *api.UpstreamError {
	return &api.UpstreamError{
		Status:  http.StatusOK,
		Type:    "parse",
		Message: fmt.Sprintf(format, args...),
	}
}
