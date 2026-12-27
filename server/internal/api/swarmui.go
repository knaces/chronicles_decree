package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/net/websocket"
)

// swarmui.go makes pictures with SwarmUI's own API. Every call belongs to a
// session; each picture has one of its own, so cancelling it stops no other.

type swarmProtocol struct{ imageOnly }

func (*swarmProtocol) Name() string { return ProtocolSwarmUI }

// tokenAuth sends a SwarmUI token, which it takes as a cookie.
func (*swarmProtocol) tokenAuth(token string) Auth {
	return Auth{Mode: "header", Header: "Cookie", Value: "swarm_token=" + url.QueryEscape(token)}
}

// swarmFailure is how SwarmUI reports an error, with status 200.
type swarmFailure struct {
	Error string `json:"error"`
	ID    string `json:"error_id"`
}

func (f swarmFailure) err() error {
	if f.Error == "" && f.ID == "" {
		return nil
	}
	return &UpstreamError{Status: http.StatusOK, Code: SanitizeToken(f.ID), Type: "provider_error", Message: "SwarmUI reported an error", providerText: cmp.Or(f.Error, f.ID)}
}

func (p *swarmProtocol) call(ctx context.Context, call *imageCall, route string, body map[string]any, into any) error {
	var raw json.RawMessage
	if err := call.json(ctx, http.MethodPost, "/API/"+route, body, &raw); err != nil {
		var status *imageStatusError
		if errors.As(err, &status) && status.Status == http.StatusUnauthorized {
			status.Message = "SwarmUI wants a login. Create a token there (User, Swarm Auth Tokens), save it as a secret and choose it on the API"
		}
		return plainImageError(err)
	}
	var failure swarmFailure
	if json.Unmarshal(raw, &failure) == nil {
		if err := failure.err(); err != nil {
			return err
		}
	}
	if into == nil {
		return nil
	}
	if json.Unmarshal(raw, into) != nil {
		return listError("The answer is not what SwarmUI sends. Check the address and the kind of program")
	}
	return nil
}

func (p *swarmProtocol) session(ctx context.Context, call *imageCall) (string, error) {
	var answer struct {
		ID string `json:"session_id"`
	}
	if err := p.call(ctx, call, "GetNewSession", map[string]any{}, &answer); err != nil {
		return "", err
	}
	if answer.ID == "" {
		return "", listError("The answer is not what SwarmUI sends. Check the address and the kind of program")
	}
	return answer.ID, nil
}

func (p *swarmProtocol) makeImage(ctx context.Context, call *imageCall, req *Request) (*ImageResult, error) {
	session, err := p.session(ctx, call)
	if err != nil {
		return nil, err
	}
	body := map[string]any{
		"images": 1, "model": req.Model, "prompt": localPrompt(req),
		// The app stores the picture; SwarmUI then sends it instead of a path.
		"donotsave": true,
	}
	if negative := typedText(req, "negative_prompt"); negative != "" {
		body["negativeprompt"] = negative
	}
	for ours, theirs := range map[string]string{"width": "width", "height": "height", "steps": "steps", "seed": "seed"} {
		if n, ok := typedNumber(req, ours); ok && (n > 0 || ours == "seed") {
			body[theirs] = int64(n)
		}
	}
	if cfg, ok := typedNumber(req, "cfg_scale"); ok && cfg > 0 {
		body["cfgscale"] = cfg
	}
	for _, key := range []string{"sampler", "scheduler"} {
		if text := typedText(req, key); text != "" {
			body[key] = text
		}
	}
	if len(req.References) > 0 {
		images := make([]string, 0, len(req.References))
		for _, ref := range req.References {
			images = append(images, ref.DataURL())
		}
		body["promptimages"] = strings.Join(images, "|")
	}
	for key, value := range req.Params {
		body[key] = value
	}
	if req.OnBody != nil {
		if payload, err := json.Marshal(body); err == nil {
			req.OnBody(payload)
		}
	}
	body["session_id"] = session
	source, err := p.follow(ctx, call, body, req.OnProgress)
	if err != nil {
		if ctx.Err() != nil {
			call.afterwards(ctx, func(ctx context.Context) {
				_ = p.call(ctx, call, "InterruptAll", map[string]any{"session_id": session, "other_sessions": false}, nil)
			})
		}
		return nil, err
	}
	if strings.HasPrefix(source, "data:") {
		return &ImageResult{Images: []ImageData{{B64JSON: source}}}, nil
	}
	path := (&url.URL{Path: "/" + strings.TrimPrefix(source, "/")}).EscapedPath()
	data, err := call.send(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	return imageBytes(data), nil
}

// follow asks for the picture over the WebSocket SwarmUI's own page uses, and
// returns the picture or its path.
func (p *swarmProtocol) follow(ctx context.Context, call *imageCall, body map[string]any, report func(ImageProgress)) (string, error) {
	ws, err := call.watch(ctx, "/API/GenerateText2ImageWS")
	if err != nil {
		return "", err
	}
	defer context.AfterFunc(ctx, func() { _ = ws.Close() })()
	defer func() { _ = ws.Close() }()
	if err := websocket.JSON.Send(ws, body); err != nil {
		return "", timeoutError(ctx, err)
	}
	for {
		var frame []byte
		if err := textFrame.Receive(ws, &frame); err != nil {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			return "", &UpstreamError{Type: "read", Message: "SwarmUI ended the call without a picture", cause: err}
		}
		var message struct {
			swarmFailure
			Image    json.RawMessage `json:"image"`
			Progress *struct {
				// The step the model is at. overall_percent counts parts of the
				// work and jumps back and forth.
				Current float64 `json:"current_percent"`
			} `json:"gen_progress"`
		}
		if json.Unmarshal(frame, &message) != nil {
			continue
		}
		if err := message.err(); err != nil {
			return "", err
		}
		if message.Progress != nil && message.Progress.Current > 0 && report != nil {
			report(ImageProgress{Done: min(message.Progress.Current, 1)})
		}
		if len(message.Image) == 0 || string(message.Image) == "null" {
			continue
		}
		var source string
		if json.Unmarshal(message.Image, &source) != nil {
			var row struct {
				Image string `json:"image"`
			}
			_ = json.Unmarshal(message.Image, &row)
			source = row.Image
		}
		if source != "" {
			return source, nil
		}
	}
}

type swarmModel struct {
	Name         string `json:"name"`
	Architecture string `json:"architecture"`
	Width        int    `json:"standard_width"`
	Height       int    `json:"standard_height"`
}

// swarmReferences are the architectures that paint from reference pictures, and
// how many SwarmUI's model page gives them. For other models SwarmUI uses a
// prompt picture as a loose hint, which does not keep a face.
var swarmReferences = map[string]int{
	"flux.1-dev/kontext": 1, "flux.2-dev": 6, "flux.2-klein-4b": 6, "flux.2-klein-9b": 6, "flux-3-image-klein": 10,
	"qwen-image-edit": 1, "qwen-image-edit-plus": 3, "qwen-image-2.1": 10, "minimax-h3-image": 16,
}

// MaxReferences implements ReferenceProtocol: a model SwarmUI does not list
// takes none.
func (*swarmProtocol) MaxReferences() int { return 0 }

func (p *swarmProtocol) files(ctx context.Context, call *imageCall, session string) ([]swarmModel, error) {
	var answer struct {
		Files []swarmModel `json:"files"`
	}
	err := p.call(ctx, call, "ListModels", map[string]any{
		"session_id": session, "path": "", "depth": 10, "subtype": "Stable-Diffusion", "allowRemote": true,
	}, &answer)
	return answer.Files, err
}

func (p *swarmProtocol) imageModels(ctx context.Context, call *imageCall) ([]Model, error) {
	session, err := p.session(ctx, call)
	if err != nil {
		return nil, err
	}
	files, err := p.files(ctx, call, session)
	if err != nil {
		return nil, err
	}
	out := []Model{}
	for _, file := range files {
		if file.Name != "" {
			references := swarmReferences[strings.ToLower(file.Architecture)]
			out = append(out, Model{ID: file.Name, Mode: "image_generation", MetadataSource: "provider", ReferenceImages: &references})
		}
	}
	return out, nil
}

func (p *swarmProtocol) imageChoices(ctx context.Context, call *imageCall, model string) (ImageChoices, error) {
	var out ImageChoices
	session, err := p.session(ctx, call)
	if err != nil {
		return out, err
	}
	var answer struct {
		List []struct {
			ID     string   `json:"id"`
			Values []string `json:"values"`
			Names  []string `json:"value_names"`
		} `json:"list"`
	}
	if err := p.call(ctx, call, "ListT2IParams", map[string]any{"session_id": session}, &answer); err != nil {
		return out, err
	}
	for _, param := range answer.List {
		choices := make([]ImageChoice, 0, len(param.Values))
		for i, value := range param.Values {
			// Some versions keep the name in the value itself.
			id, name, _ := strings.Cut(value, "///")
			if i < len(param.Names) {
				name = param.Names[i]
			}
			choices = append(choices, ImageChoice{ID: id, Name: name})
		}
		switch param.ID {
		case "sampler":
			out.Samplers = choices
		case "scheduler":
			out.Schedulers = choices
		}
	}
	if model != "" {
		if files, err := p.files(ctx, call, session); err == nil {
			for _, file := range files {
				if sameModel(file.Name, model) {
					out.Width, out.Height = file.Width, file.Height
				}
			}
		}
	}
	return out, nil
}

func (p *swarmProtocol) checkImages(ctx context.Context, call *imageCall, req *Request) (string, error) {
	models, err := p.imageModels(ctx, call)
	if err != nil {
		return "", err
	}
	return "", missingModel("SwarmUI", req.Model, models)
}
