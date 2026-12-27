package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// sdapi.go speaks the API of the Automatic1111 web UI (/sdapi/v1). Forge, Forge
// Neo and SD.Next kept it, and KoboldCpp answers to it for its picture model.

type sdProtocol struct {
	imageOnly
	sdImages
}

func (*sdProtocol) Name() string { return ProtocolA1111 }

// sdImages is the picture half, shared with KoboldCpp.
type sdImages struct{ kobold bool }

func (p sdImages) program() string {
	if p.kobold {
		return "KoboldCpp"
	}
	return "The program"
}

// sdLine holds this app's pictures back until it is their turn, per address.
// The web UI makes one at a time in any case, but does not tell which one, and
// its interrupt call stops whatever it is making. Sent one by one, the progress
// and the interrupt are those of the right picture, and one that is cancelled
// while it waits is never made.
type sdLine struct {
	mu sync.Mutex
	at map[string][]*sdTurn
}

type sdTurn struct{ moved chan struct{} }

var sdWaiting = sdLine{at: map[string][]*sdTurn{}}

// wait returns when the picture is the first at base; leave lets the next go.
func (l *sdLine) wait(ctx context.Context, base string, report func(ImageProgress)) (leave func(), err error) {
	turn := &sdTurn{moved: make(chan struct{}, 1)}
	l.mu.Lock()
	l.at[base] = append(l.at[base], turn)
	l.mu.Unlock()
	leave = func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.at[base] = slices.DeleteFunc(l.at[base], func(one *sdTurn) bool { return one == turn })
		if len(l.at[base]) == 0 {
			delete(l.at, base)
		}
		for _, one := range l.at[base] {
			select {
			case one.moved <- struct{}{}:
			default:
			}
		}
	}
	for waited := false; ; waited = true {
		l.mu.Lock()
		ahead := slices.Index(l.at[base], turn)
		l.mu.Unlock()
		if report != nil && (ahead > 0 || waited) {
			report(ImageProgress{Ahead: ahead})
		}
		if ahead == 0 {
			return leave, nil
		}
		select {
		case <-ctx.Done():
			leave()
			return nil, ctx.Err()
		case <-turn.moved:
		}
	}
}

func (p sdImages) makeImage(ctx context.Context, call *imageCall, req *Request) (*ImageResult, error) {
	body := map[string]any{
		"prompt": localPrompt(req), "negative_prompt": typedText(req, "negative_prompt"),
		"batch_size": 1, "n_iter": 1,
	}
	for _, key := range []string{"width", "height", "steps", "seed"} {
		if n, ok := typedNumber(req, key); ok && (n > 0 || key == "seed") {
			body[key] = int64(n)
		}
	}
	if cfg, ok := typedNumber(req, "cfg_scale"); ok && cfg > 0 {
		body["cfg_scale"] = cfg
	}
	if sampler := typedText(req, "sampler"); sampler != "" {
		body["sampler_name"] = sampler
	}
	if scheduler := typedText(req, "scheduler"); scheduler != "" {
		body["scheduler"] = scheduler
	}
	key := ""
	if p.kobold {
		// KoboldCpp answers progress and interrupt only to the picture's own key.
		key = "KCPP" + uuid.NewString()[:8]
		body["genkey"] = key
		if len(req.References) > 0 {
			images := make([]string, 0, len(req.References))
			for _, ref := range req.References {
				images = append(images, ref.DataURL())
			}
			body["extra_images"] = images
		}
	} else {
		// Left loaded afterwards: changing back would load a model twice per picture.
		body["override_settings"] = map[string]any{"sd_model_checkpoint": req.Model}
		body["override_settings_restore_afterwards"] = false
	}
	for name, value := range req.Params {
		own, ours := body[name].(map[string]any)
		theirs, isMap := value.(map[string]any)
		if ours && isMap {
			for k, v := range theirs {
				own[k] = v
			}
			continue
		}
		body[name] = value
	}
	if req.OnBody != nil {
		if payload, err := json.Marshal(body); err == nil {
			req.OnBody(payload)
		}
	}

	if !p.kobold {
		base, err := endpointBase(call.protocol, call.ep)
		if err != nil {
			return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
		}
		leave, err := sdWaiting.wait(ctx, base, req.OnProgress)
		if err != nil {
			return nil, err
		}
		defer leave()
	}
	watching, stop := context.WithCancel(ctx)
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		p.reportProgress(watching, call, key, req.OnProgress)
	}()

	var answer struct {
		Images []string `json:"images"`
		Error  any      `json:"error"`
	}
	err := call.json(ctx, http.MethodPost, "/sdapi/v1/txt2img", body, &answer)
	stop()
	<-watched
	if err != nil {
		if ctx.Err() != nil {
			call.afterwards(ctx, func(ctx context.Context) {
				_, _ = call.send(ctx, http.MethodPost, "/sdapi/v1/interrupt", map[string]any{"genkey": key})
			})
		}
		return nil, p.explain(err)
	}
	out := &ImageResult{}
	for _, image := range answer.Images {
		if image = strings.TrimSpace(image); image != "" {
			out.Images = append(out.Images, ImageData{B64JSON: image})
		}
	}
	if reason, _ := answer.Error.(string); len(out.Images) == 0 && reason != "" {
		return nil, &UpstreamError{Status: http.StatusOK, Type: "provider_error", Message: "the picture could not be made", providerText: reason}
	}
	return out, nil
}

// reportProgress asks how far the picture is until ctx ends.
func (p sdImages) reportProgress(ctx context.Context, call *imageCall, key string, report func(ImageProgress)) {
	if report == nil {
		return
	}
	path := "/sdapi/v1/progress?skip_current_image=true"
	if key != "" {
		path += "&genkey=" + url.QueryEscape(key)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(imagePollInterval):
		}
		var answer struct {
			Progress float64 `json:"progress"`
		}
		if call.json(ctx, http.MethodGet, path, nil, &answer) == nil && answer.Progress > 0 && ctx.Err() == nil {
			report(ImageProgress{Done: min(answer.Progress, 1)})
		}
	}
}

// imagePollInterval is how often a program is asked how far it is.
var imagePollInterval = time.Second

// explain names the usual reasons for a refusal.
func (p sdImages) explain(err error) error {
	var status *imageStatusError
	if !errors.As(err, &status) {
		return err
	}
	switch status.Status {
	case http.StatusNotFound:
		if p.kobold {
			status.Message = "KoboldCpp answers, but has no picture model loaded"
		} else {
			status.Message = "the program answers, but its picture API is off. Start it with --api: for Automatic1111 and Forge, add that to COMMANDLINE_ARGS in webui-user.bat and start that file"
		}
	case http.StatusUnauthorized:
		status.Message = "the program wants a login. Save it as a secret written name:password and choose it on the API"
	}
	return status.UpstreamError
}

func (p sdImages) imageModels(ctx context.Context, call *imageCall) ([]Model, error) {
	var rows []struct {
		Title string `json:"title"`
		Name  string `json:"model_name"`
	}
	if err := call.json(ctx, http.MethodGet, "/sdapi/v1/sd-models", nil, &rows); err != nil {
		return nil, p.explain(err)
	}
	models := []Model{}
	for _, row := range rows {
		if id := strings.TrimSpace(firstNonEmpty(row.Title, row.Name)); id != "" {
			models = append(models, Model{ID: id, Mode: "image_generation", MetadataSource: "provider"})
		}
	}
	return models, nil
}

func (p sdImages) imageChoices(ctx context.Context, call *imageCall, _ string) (ImageChoices, error) {
	var out ImageChoices
	var samplers []struct {
		Name string `json:"name"`
	}
	if err := call.json(ctx, http.MethodGet, "/sdapi/v1/samplers", nil, &samplers); err != nil {
		return out, p.explain(err)
	}
	for _, row := range samplers {
		if row.Name != "" {
			out.Samplers = append(out.Samplers, ImageChoice{ID: row.Name})
		}
	}
	// SD.Next's list of the same name holds sampler classes, which have no label
	// and are not a choice of their own. Older programs have no list.
	var schedulers []struct {
		Name  string `json:"name"`
		Label string `json:"label"`
	}
	if call.json(ctx, http.MethodGet, "/sdapi/v1/schedulers", nil, &schedulers) == nil {
		for _, row := range schedulers {
			if row.Name != "" && row.Label != "" {
				out.Schedulers = append(out.Schedulers, ImageChoice{ID: row.Name, Name: row.Label})
			}
		}
	}
	return out, nil
}

func (p sdImages) checkImages(ctx context.Context, call *imageCall, req *Request) (string, error) {
	models, err := p.imageModels(ctx, call)
	if err != nil {
		return "", err
	}
	if p.kobold {
		// It has the one model it was started with and takes no other name.
		if len(models) == 0 {
			return "", missingModel(p.program(), "", nil)
		}
		return "", nil
	}
	if err := missingModel(p.program(), req.Model, models); err != nil {
		return "", err
	}
	sampler := typedText(req, "sampler")
	if sampler == "" {
		return "", nil
	}
	choices, err := p.imageChoices(ctx, call, "")
	if err != nil || len(choices.Samplers) == 0 {
		return "", nil //nolint:nilerr // the list is only a help here
	}
	for _, choice := range choices.Samplers {
		if strings.EqualFold(choice.ID, sampler) {
			return "", nil
		}
	}
	return "", &UpstreamError{Status: http.StatusBadRequest, Type: "validation", Message: fmt.Sprintf("The program has no sampler %q. Choose one from the list", sampler)}
}
