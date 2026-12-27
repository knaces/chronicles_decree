package api

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

// comfyui.go makes pictures with ComfyUI's own API: a workflow goes into its
// queue, the history says when it is done, and the picture is fetched apart.

type comfyProtocol struct{ imageOnly }

func (*comfyProtocol) Name() string { return ProtocolComfyUI }

// prepare fills the workflow of the request, or a built-in one.
func (p *comfyProtocol) prepare(ctx context.Context, call *imageCall, req *Request) (comfyGraph, comfySlots, error) {
	source, own := req.Typed["workflow"], true
	if source == nil {
		source, own = defaultWorkflow(), false
	}
	graph, err := parseWorkflow(source)
	if err != nil {
		return nil, comfySlots{}, err
	}
	if !own {
		edit, ok, err := p.editWorkflow(ctx, call, strings.TrimSpace(req.Model), len(req.References))
		if err != nil {
			return nil, comfySlots{}, err
		}
		if ok {
			graph = edit
		}
	}
	slots := graph.slots()
	if err := slots.check(); err != nil {
		return nil, comfySlots{}, err
	}
	model := strings.TrimSpace(req.Model)
	if !own && (model == "" || model == WorkflowModel) {
		return nil, comfySlots{}, workflowError("Choose a model: without a workflow of your own there is none to take it from")
	}
	values := map[string]any{
		"prompt": localPrompt(req), "negative_prompt": typedText(req, "negative_prompt"),
	}
	// An own workflow may hold a negative prompt that belongs to its model.
	if values["negative_prompt"] == "" && !slots.marked["negative_prompt"] {
		delete(values, "negative_prompt")
	}
	for name, key := range map[string]string{"width": "width", "height": "height", "steps": "steps"} {
		if n, ok := typedNumber(req, key); ok && n > 0 {
			values[name] = int64(n)
		}
	}
	if cfg, ok := typedNumber(req, "cfg_scale"); ok && cfg > 0 {
		values["cfg"] = cfg
	}
	for _, name := range []string{"sampler", "scheduler"} {
		if text := typedText(req, name); text != "" {
			values[name] = text
		}
	}
	if model != "" && model != WorkflowModel {
		values["model"] = model
	}
	// ComfyUI makes nothing for a workflow it has just run, so an open seed is
	// drawn here. It stays below 2^53, which every JSON reader keeps exact.
	seed, set := typedNumber(req, "seed")
	if values["seed"] = int64(seed); !set || seed < 0 {
		values["seed"] = rand.Int64N(1 << 53)
	}
	// Kontext is made to run without CFG; its own guidance does that work.
	if family, ok := comfyFamilyOf(model); ok && !own && family.fixedCFG {
		delete(values, "cfg")
	}
	if err := graph.fill(slots, values); err != nil {
		return nil, comfySlots{}, err
	}
	return graph, slots, nil
}

func (p *comfyProtocol) makeImage(ctx context.Context, call *imageCall, req *Request) (*ImageResult, error) {
	graph, _, err := p.prepare(ctx, call, req)
	if err != nil {
		return nil, err
	}
	if err := p.placeReferences(ctx, call, graph, req.References); err != nil {
		return nil, p.explain(err, graph)
	}
	client, id := uuid.NewString(), uuid.NewString()
	body := map[string]any{"prompt": graph.wire(), "client_id": client, "prompt_id": id}
	for key, value := range req.Params {
		body[key] = value
	}
	if req.OnBody != nil {
		if payload, err := json.Marshal(body); err == nil {
			req.OnBody(payload)
		}
	}
	watching, stop := context.WithCancel(ctx)
	defer stop()
	if req.OnProgress != nil {
		go p.reportProgress(watching, call, graph, client, req.OnProgress)
	}
	var queued struct {
		ID string `json:"prompt_id"`
	}
	if err := call.json(ctx, http.MethodPost, "/prompt", body, &queued); err != nil {
		if ctx.Err() != nil {
			p.cancel(ctx, call, id) // it may have arrived
		}
		return nil, p.explain(err, graph)
	}
	id = cmp.Or(queued.ID, id) // older versions choose it themselves
	entry, err := p.wait(ctx, call, id, req.OnProgress)
	if err != nil {
		if ctx.Err() != nil {
			p.cancel(ctx, call, id)
		}
		return nil, err
	}
	stop()
	file, err := entry.picture(graph)
	if err != nil {
		return nil, err
	}
	query := url.Values{"filename": {file.Name}, "subfolder": {file.Folder}, "type": {file.Type}}
	data, err := call.send(ctx, http.MethodGet, "/view?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	return imageBytes(data), nil
}

// MaxReferences implements ReferenceProtocol. An own workflow says how many it
// takes (WorkflowReferences), else the model list; any other model takes none.
func (*comfyProtocol) MaxReferences() int { return 0 }

// placeReferences uploads the pictures to ComfyUI's temporary folder and names
// them in the nodes that take them. With fewer pictures than nodes they repeat,
// so that no face of the workflow's own example comes in.
func (p *comfyProtocol) placeReferences(ctx context.Context, call *imageCall, graph comfyGraph, refs []ImageReference) error {
	nodes := graph.references()
	if len(refs) == 0 || len(nodes) == 0 {
		return nil
	}
	names := make([]string, 0, len(refs))
	for _, ref := range refs[:min(len(refs), len(nodes))] {
		data, err := base64.StdEncoding.DecodeString(ref.Data)
		if err != nil {
			return workflowError("A reference picture cannot be read")
		}
		// Named by content: ComfyUI keeps one file for a picture sent again.
		name := fmt.Sprintf("chronicles-%x.%s", sha256.Sum256(data), strings.TrimPrefix(ref.MIME, "image/"))
		answer, err := call.upload(ctx, "/upload/image", "image", name, data, map[string]string{"type": "temp"})
		if err != nil {
			return err
		}
		var file struct {
			Name string `json:"name"`
		}
		if json.Unmarshal(answer, &file) != nil || file.Name == "" {
			return listError("ComfyUI did not take a reference picture")
		}
		names = append(names, file.Name+" [temp]")
	}
	for i, id := range nodes {
		graph[id].inputs["image"] = names[i%len(names)]
	}
	return nil
}

// cancel takes the picture out of the queue, or stops it when it is being made.
// The queue is asked first: older versions stop whatever runs.
func (p *comfyProtocol) cancel(ctx context.Context, call *imageCall, id string) {
	call.afterwards(ctx, func(ctx context.Context) {
		_, _ = call.send(ctx, http.MethodPost, "/queue", map[string]any{"delete": []string{id}})
		if running, _, err := p.queue(ctx, call); err == nil && slices.Contains(running, id) {
			_, _ = call.send(ctx, http.MethodPost, "/interrupt", map[string]any{"prompt_id": id})
		}
	})
}

// queue lists the ids being made and waiting, the next one first.
func (p *comfyProtocol) queue(ctx context.Context, call *imageCall) (running, pending []string, err error) {
	var answer struct {
		Running [][]any `json:"queue_running"`
		Pending [][]any `json:"queue_pending"`
	}
	if err := call.json(ctx, http.MethodGet, "/queue", nil, &answer); err != nil {
		return nil, nil, err
	}
	number := func(item []any) float64 {
		if len(item) == 0 {
			return 0
		}
		n, _ := item[0].(float64)
		return n
	}
	slices.SortStableFunc(answer.Pending, func(a, b []any) int { return cmp.Compare(number(a), number(b)) })
	ids := func(items [][]any) []string {
		out := []string{}
		for _, item := range items {
			if len(item) > 1 {
				id, _ := item[1].(string)
				out = append(out, id)
			}
		}
		return out
	}
	return ids(answer.Running), ids(answer.Pending), nil
}

type comfyFile struct {
	Name   string `json:"filename"`
	Folder string `json:"subfolder"`
	Type   string `json:"type"`
}

type comfyEntry struct {
	Outputs map[string]struct {
		Images []comfyFile `json:"images"`
	} `json:"outputs"`
	Status struct {
		Text      string            `json:"status_str"`
		Completed *bool             `json:"completed"`
		Messages  []json.RawMessage `json:"messages"`
	} `json:"status"`
}

// comfyPatience is how long ComfyUI may stop answering, or not know the picture,
// before it counts as gone. Loading a large model can hold it up.
var comfyPatience = time.Minute

// wait asks for the picture until it is done.
func (p *comfyProtocol) wait(ctx context.Context, call *imageCall, id string, report func(ImageProgress)) (comfyEntry, error) {
	lost, ahead := time.Time{}, 0
	for {
		var history map[string]comfyEntry
		err := call.json(ctx, http.MethodGet, "/history/"+url.PathEscape(id), nil, &history)
		if ctx.Err() != nil {
			return comfyEntry{}, ctx.Err()
		}
		if entry, ok := history[id]; err == nil && ok {
			return entry, entry.failure()
		}
		if err == nil {
			var running, pending []string
			if running, pending, err = p.queue(ctx, call); err == nil {
				at := slices.Index(pending, id)
				if waiting := at + 1; at >= 0 && waiting != ahead && report != nil {
					ahead = waiting
					report(ImageProgress{Ahead: len(running) + at})
				}
				if at < 0 && !slices.Contains(running, id) {
					err = &UpstreamError{Type: "read", Message: "ComfyUI no longer has this picture. It was removed there, or ComfyUI was restarted"}
				}
			}
		}
		switch {
		case err == nil:
			lost = time.Time{}
		case lost.IsZero():
			lost = time.Now()
		case time.Since(lost) > comfyPatience:
			return comfyEntry{}, err
		}
		select {
		case <-ctx.Done():
			return comfyEntry{}, ctx.Err()
		case <-time.After(imagePollInterval):
		}
	}
}

// failure is the error a finished run ended with.
func (e comfyEntry) failure() error {
	if e.Status.Text != "error" && (e.Status.Completed == nil || *e.Status.Completed) {
		return nil
	}
	for _, raw := range e.Status.Messages {
		var message []json.RawMessage
		var kind string
		if json.Unmarshal(raw, &message) != nil || len(message) < 2 || json.Unmarshal(message[0], &kind) != nil {
			continue
		}
		var detail struct {
			Node      string `json:"node_type"`
			Exception string `json:"exception_message"`
		}
		_ = json.Unmarshal(message[1], &detail)
		switch kind {
		case "execution_interrupted":
			return &UpstreamError{Status: http.StatusOK, Type: "provider_error", Message: "the picture was stopped in ComfyUI"}
		case "execution_error":
			text := "ComfyUI could not make the picture"
			if detail.Node != "" {
				text += " (" + clip(detail.Node, 60) + ")"
			}
			return &UpstreamError{Status: http.StatusOK, Type: "provider_error", Message: text, providerText: detail.Exception}
		}
	}
	return &UpstreamError{Status: http.StatusOK, Type: "provider_error", Message: "ComfyUI could not make the picture"}
}

// picture is the file to fetch: a saved picture before a preview, of several the
// one of the last node.
func (e comfyEntry) picture(graph comfyGraph) (comfyFile, error) {
	var best comfyFile
	for _, id := range graph.ids() {
		for i, file := range e.Outputs[id].Images {
			if i == 0 && file.Name != "" && (best.Name == "" || best.Type != "output" || file.Type == "output") {
				best = file
			}
		}
	}
	if best.Name == "" {
		return best, workflowError("The workflow ran but gave no picture. It needs a node that saves or previews one (Save Image)")
	}
	best.Type = cmp.Or(best.Type, "output")
	return best, nil
}

// reportProgress reads the steps from ComfyUI's WebSocket. Without it the
// picture is made all the same.
func (p *comfyProtocol) reportProgress(ctx context.Context, call *imageCall, graph comfyGraph, client string, report func(ImageProgress)) {
	ws, err := call.watch(ctx, "/ws?clientId="+client)
	if err != nil {
		return
	}
	defer context.AfterFunc(ctx, func() { _ = ws.Close() })()
	defer func() { _ = ws.Close() }()
	for {
		var frame []byte
		if textFrame.Receive(ws, &frame) != nil || ctx.Err() != nil {
			return
		}
		var message struct {
			Type string `json:"type"`
			Data struct {
				Value float64 `json:"value"`
				Max   float64 `json:"max"`
				Node  string  `json:"node"`
			} `json:"data"`
		}
		if json.Unmarshal(frame, &message) != nil || message.Type != "progress" || message.Data.Max <= 0 {
			continue
		}
		// Upscalers and decoders count too, but only the sampler's steps say how
		// far the picture is.
		if node, known := graph[message.Data.Node]; known && node.inputs["latent_image"] == nil {
			continue
		}
		report(ImageProgress{Done: min(message.Data.Value/message.Data.Max, 1)})
	}
}

// explain turns a refused workflow into what is missing.
func (p *comfyProtocol) explain(err error, graph comfyGraph) error {
	var status *imageStatusError
	if !errors.As(err, &status) {
		return err
	}
	if status.Status == http.StatusUnauthorized {
		status.Message = "ComfyUI wants a login. Save it as a secret written name:password and choose it on the API"
		return status.UpstreamError
	}
	var refusal struct {
		Error struct {
			Type  string `json:"type"`
			Extra struct {
				Class string `json:"class_type"`
			} `json:"extra_info"`
		} `json:"error"`
		Nodes map[string]struct {
			Class  string `json:"class_type"`
			Errors []struct {
				Type    string `json:"type"`
				Details string `json:"details"`
				Extra   struct {
					Input string `json:"input_name"`
				} `json:"extra_info"`
			} `json:"errors"`
		} `json:"node_errors"`
	}
	if status.Status != http.StatusBadRequest || json.Unmarshal(status.body, &refusal) != nil {
		return status.UpstreamError
	}
	if refusal.Error.Type == "missing_node_type" || refusal.Error.Extra.Class != "" {
		if class := refusal.Error.Extra.Class; class != "" {
			return missingNodes([]string{class})
		}
		status.Message = "ComfyUI does not have a node this workflow uses"
		return status.UpstreamError
	}
	for _, id := range graph.ids() {
		for _, each := range refusal.Nodes[id].Errors {
			input := each.Extra.Input
			if input == "" {
				input, _, _ = strings.Cut(each.Details, ":")
			}
			if each.Type == "value_not_in_list" {
				if value, ok := graph[id].inputs[input]; ok {
					return missingValue(graph[id].class, id, input, value)
				}
			}
			status.Message = fmt.Sprintf("ComfyUI refused the workflow at node %s (%s)", id, clip(graph[id].class, 60))
			status.providerText = each.Details
			return status.UpstreamError
		}
	}
	return status.UpstreamError
}

func missingNodes(classes []string) error {
	return workflowError(fmt.Sprintf("ComfyUI does not have %s this workflow uses: %s. Install it there, for example with ComfyUI Manager",
		map[bool]string{true: "a node", false: "nodes"}[len(classes) == 1], strings.Join(classes, ", ")))
}

func missingValue(class, id, input string, value any) error {
	what := "file or value"
	switch {
	case slices.Contains(modelInputs, input):
		what = "model"
	case input == "vae_name":
		what = "VAE"
	case input == "lora_name":
		what = "LoRA"
	case strings.HasPrefix(input, "clip_name"):
		what = "text encoder"
	case input == "sampler_name":
		what = "sampler"
	case input == "scheduler":
		what = "scheduler"
	}
	return workflowError(fmt.Sprintf("ComfyUI has no %s %q (node %s, %s)", what, clip(fmt.Sprint(value), 120), id, clip(class, 60)))
}

// comfyInfo is what ComfyUI says about one class of node.
type comfyInfo struct {
	Input struct {
		Required map[string]json.RawMessage `json:"required"`
		Optional map[string]json.RawMessage `json:"optional"`
	} `json:"input"`
}

// options are the values of a list input: [[...values], {...}], or in newer
// nodes ["COMBO", {"options": [...values]}].
func (i comfyInfo) options(input string) ([]string, bool) {
	raw, ok := i.Input.Required[input]
	if !ok {
		raw, ok = i.Input.Optional[input]
	}
	var parts []json.RawMessage
	if !ok || json.Unmarshal(raw, &parts) != nil || len(parts) == 0 {
		return nil, false
	}
	var values []any
	if json.Unmarshal(parts[0], &values) != nil {
		var combo struct {
			Options []any `json:"options"`
		}
		if len(parts) < 2 || json.Unmarshal(parts[1], &combo) != nil || combo.Options == nil {
			return nil, false
		}
		values = combo.Options
	}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if text, ok := value.(string); ok {
			out = append(out, text)
		}
	}
	return out, len(out) == len(values)
}

// info reads one class; ok is false when ComfyUI does not have it.
func (p *comfyProtocol) info(ctx context.Context, call *imageCall, class string) (info comfyInfo, ok bool, err error) {
	var answer map[string]comfyInfo
	err = call.json(ctx, http.MethodGet, "/object_info/"+url.PathEscape(class), nil, &answer)
	if err != nil {
		return info, false, p.explain(err, nil)
	}
	info, ok = answer[class]
	return info, ok, nil
}

// comfyLoaders are the nodes whose files a connection can choose from.
var comfyLoaders = []struct{ class, input, kind string }{
	{"CheckpointLoaderSimple", "ckpt_name", "checkpoint"},
	{"UNETLoader", "unet_name", ComfyDiffusionModel},
	{"UnetLoaderGGUF", "unet_name", ComfyDiffusionModel}, // a common custom node
}

// ComfyDiffusionModel marks a file without its text encoder and VAE. Only a
// workflow that loads those itself can use it; for some models one is built
// (ComfyEditModel).
const ComfyDiffusionModel = "diffusion_model"

func (p *comfyProtocol) imageModels(ctx context.Context, call *imageCall) ([]Model, error) {
	out := []Model{}
	for i, loader := range comfyLoaders {
		info, ok, err := p.info(ctx, call, loader.class)
		if err != nil {
			if i == 0 {
				return nil, err
			}
			continue
		}
		if i == 0 && !ok {
			return nil, listError("The answer is not what ComfyUI sends. Check the address and the kind of program")
		}
		names, _ := info.options(loader.input)
		for _, name := range names {
			model := Model{ID: name, OwnedBy: loader.kind, Mode: "image_generation", MetadataSource: "provider"}
			if family, ok := comfyFamilyOf(name); ok && loader.kind == ComfyDiffusionModel {
				model.OwnedBy, model.ReferenceImages = ComfyEditModel, &family.references
			}
			out = append(out, model)
		}
	}
	return out, nil
}

func (p *comfyProtocol) imageChoices(ctx context.Context, call *imageCall, _ string) (ImageChoices, error) {
	info, _, err := p.info(ctx, call, "KSampler")
	if err != nil {
		return ImageChoices{}, err
	}
	list := func(input string) []ImageChoice {
		out := []ImageChoice{}
		names, _ := info.options(input)
		for _, name := range names {
			out = append(out, ImageChoice{ID: name})
		}
		return out
	}
	return ImageChoices{Samplers: list("sampler_name"), Schedulers: list("scheduler")}, nil
}

// checkImages compares the filled workflow with the nodes and files ComfyUI has.
func (p *comfyProtocol) checkImages(ctx context.Context, call *imageCall, req *Request) (string, error) {
	if _, err := call.send(ctx, http.MethodGet, "/system_stats", nil); err != nil {
		return "", p.explain(err, nil)
	}
	graph, slots, err := p.prepare(ctx, call, req)
	if err != nil {
		return "", err
	}
	known, missing := map[string]comfyInfo{}, []string{}
	for _, id := range graph.ids() {
		class := graph[id].class
		if _, seen := known[class]; seen || slices.Contains(missing, class) {
			continue
		}
		info, ok, err := p.info(ctx, call, class)
		if err != nil {
			return "", err
		}
		if ok {
			known[class] = info
		} else {
			missing = append(missing, class)
		}
	}
	if len(missing) > 0 {
		return "", missingNodes(missing)
	}
	for _, id := range graph.ids() {
		for input, value := range graph[id].inputs {
			text, isText := value.(string)
			if values, ok := known[graph[id].class].options(input); isText && ok && !slices.Contains(values, text) {
				return "", missingValue(graph[id].class, id, input, value)
			}
		}
	}
	if req.Typed["workflow"] == nil {
		return "", nil
	}
	return graph.note(slots), nil
}
