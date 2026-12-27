package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"slices"
	"strings"
	"time"

	"golang.org/x/net/websocket"

	"chronicles-decree/server/internal/apperr"
)

// local_images.go is what the picture programs people run themselves have in
// common. Making a picture there takes several calls (queue, progress, result,
// cancel), so such a protocol runs the whole exchange instead of framing one
// request.

// ImageProgress is how far a picture is, from 0 to 1, or how many others are
// made before it.
type ImageProgress struct {
	Done  float64
	Ahead int
}

// ImageChoice is one value a program offers for a setting.
type ImageChoice struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// ImageChoices are the values a program offers beside its models. Width and
// Height are the size it states for the asked model (0 = not stated).
type ImageChoices struct {
	Samplers   []ImageChoice `json:"samplers"`
	Schedulers []ImageChoice `json:"schedulers"`
	Width      int           `json:"width,omitempty"`
	Height     int           `json:"height,omitempty"`
}

// LocalImageProtocol is a protocol whose pictures come from a program such as
// Automatic1111, ComfyUI or SwarmUI. Typed request keys are the canonical ones:
// prompt, negative_prompt, width, height, steps, cfg_scale, seed, sampler,
// scheduler, style and workflow.
type LocalImageProtocol interface {
	Protocol
	makeImage(ctx context.Context, call *imageCall, req *Request) (*ImageResult, error)
	imageModels(ctx context.Context, call *imageCall) ([]Model, error)
	imageChoices(ctx context.Context, call *imageCall, model string) (ImageChoices, error)
	// checkImages looks for what would make a picture fail and says how the
	// request will be used, without making one.
	checkImages(ctx context.Context, call *imageCall, req *Request) (note string, err error)
}

// MakesImagesLocally reports whether p is a program that makes pictures.
func MakesImagesLocally(p Protocol) bool {
	_, ok := p.(LocalImageProtocol)
	return ok
}

// OnlyImages reports whether p makes pictures and nothing else.
func OnlyImages(p Protocol) bool {
	_, ok := p.(interface{ onlyImages() })
	return ok
}

// imageOnly answers the text half of Protocol for a program without one.
type imageOnly struct{}

func (imageOnly) onlyImages() {}

func (imageOnly) ChatPath(*Request) (string, error) {
	return "", apperr.NotConfigured("this program makes pictures only; it has no chat")
}

func (imageOnly) Frame(*Request) (map[string]any, error)           { return map[string]any{}, nil }
func (imageOnly) MapTyped(typed map[string]any) map[string]any     { return typed }
func (imageOnly) MapRouting(map[string]any, string) map[string]any { return nil }
func (imageOnly) ParseChat(bool, io.Reader, func(StreamEvent) error) error {
	return apperr.NotConfigured("this program makes pictures only; it has no chat")
}
func (imageOnly) ModelsPath() string                                  { return "" }
func (imageOnly) ParseModels([]byte) ([]Model, error)                 { return nil, nil }
func (imageOnly) UpstreamProvidersPath(string, string) (string, bool) { return "", false }
func (imageOnly) ParseProviders([]byte) ([]ProviderInfo, error)       { return nil, nil }

// imageCall reaches one program with its address and login.
type imageCall struct {
	c        *Client
	protocol Protocol
	ep       Endpoint
	auth     Auth
	headers  map[string]string
}

func (c *Client) imageCall(protocol Protocol, ep Endpoint, auth Auth, headers map[string]string) *imageCall {
	// These programs know a user name and password, saved as "name:password".
	if mode := strings.ToLower(strings.TrimSpace(auth.Mode)); (mode == "" || mode == "bearer") && strings.Contains(auth.Value, ":") {
		auth = Auth{Mode: "header", Header: "Authorization", Value: "Basic " + base64.StdEncoding.EncodeToString([]byte(auth.Value))}
	} else if own, ok := protocol.(interface{ tokenAuth(token string) Auth }); ok && auth.Value != "" && (mode == "" || mode == "bearer") {
		auth = own.tokenAuth(auth.Value)
	}
	return &imageCall{c: c, protocol: protocol, ep: ep, auth: auth, headers: headers}
}

// send makes one call and returns the body of a 2xx answer.
func (k *imageCall) send(ctx context.Context, method, path string, body any) ([]byte, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return nil, fmt.Errorf("api: encode request: %w", err)
		}
	}
	return k.sendRaw(ctx, method, path, payload, k.headers)
}

// upload sends one file with the fields of a form.
func (k *imageCall) upload(ctx context.Context, path, field, name string, data []byte, fields map[string]string) ([]byte, error) {
	var payload bytes.Buffer
	form := multipart.NewWriter(&payload)
	part, err := form.CreateFormFile(field, name)
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(data); err != nil {
		return nil, err
	}
	for name, value := range fields {
		if err := form.WriteField(name, value); err != nil {
			return nil, err
		}
	}
	if err := form.Close(); err != nil {
		return nil, err
	}
	headers := map[string]string{}
	for name, value := range k.headers {
		if !strings.EqualFold(name, "Content-Type") {
			headers[name] = value
		}
	}
	headers["Content-Type"] = form.FormDataContentType()
	return k.sendRaw(ctx, http.MethodPost, path, payload.Bytes(), headers)
}

func (k *imageCall) sendRaw(ctx context.Context, method, path string, payload []byte, headers map[string]string) ([]byte, error) {
	res, err := k.c.do(ctx, k.protocol, k.ep, k.auth, headers, method, path, payload, "application/json, image/*")
	if err != nil {
		return nil, err
	}
	reader := newIdleReader(res.Body, k.c.idleTimeout(res))
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, imageAnswerLimit+1))
	if err != nil {
		return nil, timeoutError(ctx, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, &imageStatusError{
			UpstreamError: upstreamStatusErrorWithHeader(res.StatusCode, string(data), res.Header),
			body:          data,
		}
	}
	if len(data) > imageAnswerLimit {
		return nil, listError("The answer is larger than expected")
	}
	return data, nil
}

const imageAnswerLimit = 96 << 20

// imageStatusError keeps the body of a refusal for the protocol to explain.
type imageStatusError struct {
	*UpstreamError
	body []byte
}

func (e *imageStatusError) Unwrap() error { return e.UpstreamError }

func (k *imageCall) json(ctx context.Context, method, path string, body, into any) error {
	data, err := k.send(ctx, method, path, body)
	if err != nil {
		return err
	}
	if into == nil {
		return nil
	}
	if err := json.Unmarshal(data, into); err != nil {
		return listError("The answer is not what this program sends. Check the address and the kind of program")
	}
	return nil
}

// watch opens the program's WebSocket.
func (k *imageCall) watch(ctx context.Context, path string) (*websocket.Conn, error) {
	base, err := endpointBase(k.protocol, k.ep)
	if err != nil {
		return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
	}
	target, err := joinURL(base, path)
	if err != nil {
		return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
	}
	if err := ValidateHeaders(k.headers); err != nil {
		return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
	}
	// The origin names the program itself: ComfyUI refuses any other.
	config, err := websocket.NewConfig("ws"+strings.TrimPrefix(target, "http"), target)
	if err != nil {
		return nil, &UpstreamError{Message: "the address cannot be used", Type: "validation"}
	}
	probe, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, &UpstreamError{Message: "the address cannot be used", Type: "validation"}
	}
	probe.Header.Set("User-Agent", userAgent)
	for name, value := range k.headers {
		probe.Header.Set(name, value)
	}
	if err := applyAuth(probe, k.auth); err != nil {
		return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
	}
	config.Header = probe.Header
	ws, err := config.DialContext(ctx)
	if err != nil {
		return nil, timeoutError(ctx, err)
	}
	ws.MaxPayloadBytes = imageAnswerLimit
	return ws, nil
}

// textFrame receives one frame and leaves pictures and other binary ones empty.
var textFrame = websocket.Codec{Unmarshal: func(data []byte, kind byte, v any) error {
	out := v.(*[]byte)
	*out = nil
	if kind == websocket.TextFrame {
		*out = data
	}
	return nil
}}

// afterwards runs a short call that must happen although ctx has ended.
func (k *imageCall) afterwards(ctx context.Context, run func(ctx context.Context)) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	run(ctx)
}

// generateLocalImage is GenerateImage for a local program.
func (c *Client) generateLocalImage(ctx context.Context, protocol LocalImageProtocol, ep Endpoint, auth Auth, headers map[string]string, req *Request) (*ImageResult, error) {
	ctx, cancel := c.requestContext(ctx)
	defer cancel()
	result, err := protocol.makeImage(ctx, c.imageCall(protocol, ep, auth, headers), req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, timeoutError(ctx, ctx.Err())
		}
		return nil, plainImageError(err)
	}
	if result == nil || len(result.Images) == 0 {
		return nil, emptyImagesError()
	}
	return result, nil
}

func plainImageError(err error) error {
	var status *imageStatusError
	if errors.As(err, &status) {
		return status.UpstreamError
	}
	return err
}

// ListImageChoices reads the samplers, schedulers and size a program offers. It
// is empty for a service that has no such list.
func (c *Client) ListImageChoices(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, model string) (ImageChoices, error) {
	out := ImageChoices{}
	if local, ok := protocol.(LocalImageProtocol); ok {
		var err error
		if out, err = local.imageChoices(ctx, c.imageCall(protocol, ep, auth, headers), model); err != nil {
			return ImageChoices{}, plainImageError(err)
		}
	}
	if out.Samplers == nil {
		out.Samplers = []ImageChoice{}
	}
	if out.Schedulers == nil {
		out.Schedulers = []ImageChoice{}
	}
	return out, nil
}

// CheckImages tests a local program with a connection's own settings, without
// making a picture. The note says how a workflow will be filled in.
func (c *Client) CheckImages(ctx context.Context, protocol LocalImageProtocol, ep Endpoint, auth Auth, headers map[string]string, req *Request) (note string, err error) {
	note, err = protocol.checkImages(ctx, c.imageCall(protocol, ep, auth, headers), req)
	return note, plainImageError(err)
}

// --- Values of a request ------------------------------------------------------

func typedText(req *Request, key string) string {
	text, _ := req.Typed[key].(string)
	return strings.TrimSpace(text)
}

func typedNumber(req *Request, key string) (float64, bool) {
	switch n := req.Typed[key].(type) {
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case float64:
		return n, true
	}
	return 0, false
}

// localPrompt is the prompt with the picture style, which these programs have no
// field for. A prompt that already states it stays as it is.
func localPrompt(req *Request) string {
	prompt, style := typedText(req, "prompt"), typedText(req, "style")
	if style == "" || strings.Contains(strings.ToLower(prompt), strings.ToLower(style)) {
		return prompt
	}
	return strings.TrimRight(prompt, " .,\n") + ", " + style
}

// missingModel says which model is not there; list is what the program has.
func missingModel(program, model string, list []Model) error {
	if len(list) == 0 {
		return &UpstreamError{Status: http.StatusBadRequest, Type: "validation", Message: program + " has no picture model yet. Add one there first"}
	}
	if slices.ContainsFunc(list, func(m Model) bool { return sameModel(m.ID, model) }) {
		return nil
	}
	return &UpstreamError{Status: http.StatusBadRequest, Type: "validation", Message: fmt.Sprintf("%s has no model %q. Choose one from the list", program, model)}
}

// sameModel compares names the way the programs do: some add a checksum in
// brackets once they have read the file.
func sameModel(a, b string) bool {
	bare := func(name string) string {
		if at := strings.LastIndex(name, " ["); at > 0 && strings.HasSuffix(name, "]") {
			name = name[:at]
		}
		return strings.ReplaceAll(strings.TrimSpace(name), `\`, "/")
	}
	return strings.EqualFold(bare(a), bare(b))
}

// imageBytes is a picture that was fetched as a file.
func imageBytes(data []byte) *ImageResult {
	return &ImageResult{Images: []ImageData{{B64JSON: base64.StdEncoding.EncodeToString(data)}}}
}
