package provider

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	vals "chronicles-decree/server/internal/values"
)

// ImageBackend names one closed image generation backend. The backend is
// selected from the connection type; unsupported types or protocols fail typed
// and never fall back to another backend.
type ImageBackend string

const (
	// ImageBackendOpenAI posts to an OpenAI-style /images/generations endpoint.
	ImageBackendOpenAI ImageBackend = "openai_images"
	// ImageBackendNativeChat posts a native chat-completions request with the
	// image modality enabled and parses images from the response.
	ImageBackendNativeChat ImageBackend = "native_chat"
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
	if !ok || !api.SupportsImageGeneration(protocol) {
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
	allowLocal := upstreamBaseAllowsLocalResult(target.apiRow)
	errs := m.errorReporter(target.auth, target.headers)
	call := m.trackCall(ctx, OpenChatRequest{Tag: req.Tag}, target, apiReq)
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
		if responseFormat == "" {
			responseFormat = "b64_json"
		}
		typed := map[string]any{
			"prompt":          prompt,
			"n":               n,
			"response_format": responseFormat,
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
			Kind:   "images",
			Model:  conn.Model,
			Typed:  typed,
			Params: params,
		}, nil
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
		raw, err := fetchImageURL(ctx, source, maxImageResultBytes, allowLocal)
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
	maxImageResultRedirects = 5
)

var cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

// fetchImageURL downloads one provider-returned image URL with a bounded
// timeout and size. Non-http(s) schemes, redirect overflow, and local targets
// (unless the upstream API base is itself local) are rejected.
func fetchImageURL(ctx context.Context, rawURL string, maxBytes int64, allowLocal bool) ([]byte, error) {
	trimmed := strings.TrimSpace(rawURL)
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return nil, imageParseError("image: unsupported result URL")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, imageParseError("image: unsupported result URL")
	}
	fetchCtx, cancel := context.WithTimeout(ctx, imageResultFetchTimeout)
	defer cancel()
	if !allowLocal {
		if err := rejectLocalImageHost(fetchCtx, u.Hostname()); err != nil {
			return nil, err
		}
	}
	client := newImageResultClient(allowLocal)
	req, err := http.NewRequestWithContext(fetchCtx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, imageParseError("image: build result request: %v", err)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, imageFetchError(fetchCtx, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, &api.UpstreamError{
			Status:  res.StatusCode,
			Type:    "fetch",
			Message: fmt.Sprintf("image: result fetch status %d", res.StatusCode),
		}
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil {
		return nil, imageFetchError(fetchCtx, err)
	}
	if int64(len(data)) > maxBytes {
		return nil, imageParseError("image: result exceeds %d bytes", maxBytes)
	}
	if len(data) == 0 {
		return nil, imageParseError("image: result is empty")
	}
	return data, nil
}

// newImageResultClient builds a client for provider result URLs. Proxies are
// bypassed so every target is vetted; when local results are not allowed the
// dialer resolves once and dials only a vetted address, and redirects are
// re-checked per hop.
func newImageResultClient(allowLocal bool) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	if !allowLocal {
		dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
		transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ip, err := allowedImageIP(ctx, host)
			if err != nil {
				return nil, err
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ip, port))
		}
	}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxImageResultRedirects {
				return fmt.Errorf("image: too many result redirects")
			}
			scheme := strings.ToLower(req.URL.Scheme)
			if scheme != "http" && scheme != "https" {
				return fmt.Errorf("image: unsupported redirect scheme")
			}
			if !allowLocal {
				if err := rejectLocalImageHost(req.Context(), req.URL.Hostname()); err != nil {
					return err
				}
			}
			return nil
		},
	}
}

func rejectLocalImageHost(ctx context.Context, host string) error {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" {
		return imageParseError("image: result URL host is required")
	}
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return imageParseError("image: refusing local result address")
	}
	if _, err := allowedImageIP(ctx, host); err != nil {
		return imageParseError("%s", err.Error())
	}
	return nil
}

// allowedImageIP resolves host once and returns a non-local address, refusing
// any resolution that includes a local/private/link-local target.
func allowedImageIP(ctx context.Context, host string) (string, error) {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if addr, err := netip.ParseAddr(host); err == nil {
		if isForbiddenImageAddr(addr) {
			return "", fmt.Errorf("image: refusing local result address")
		}
		return addr.Unmap().String(), nil
	}
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return "", fmt.Errorf("image: resolve result host: %w", err)
	}
	chosen := ""
	for _, addr := range addrs {
		ip, ok := netip.AddrFromSlice(addr.IP)
		if !ok {
			continue
		}
		if isForbiddenImageAddr(ip) {
			return "", fmt.Errorf("image: refusing local result address")
		}
		if chosen == "" {
			chosen = ip.Unmap().String()
		}
	}
	if chosen == "" {
		return "", fmt.Errorf("image: refusing local result address")
	}
	return chosen, nil
}

func isForbiddenImageAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() || addr.IsUnspecified() || addr.IsMulticast() {
		return true
	}
	return cgnatPrefix.Contains(addr)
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
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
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
