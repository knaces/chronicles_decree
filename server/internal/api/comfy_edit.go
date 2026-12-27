package api

import (
	"context"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// comfy_edit.go builds the workflow for the models that paint from reference
// pictures, after the examples in ComfyUI's own template library. Such a model
// is a file without its text encoder and VAE, which are looked for by the names
// they are published under. Not tried with a real ComfyUI.

// ComfyEditModel marks a file a workflow is built for here.
const ComfyEditModel = "edit_model"

type comfyFamily struct {
	name  string
	model *regexp.Regexp
	// references is how many pictures it paints from.
	references int
	// clips are its text encoders, in the order the loader takes them.
	clips []comfyPart
	vae   comfyPart
	// fixedCFG keeps the workflow's CFG whatever the picture asks for.
	fixedCFG bool
	build    func(g comfyGraph, model string, refs int)
}

// comfyPart is a file a model needs besides itself.
type comfyPart struct {
	name string
	file *regexp.Regexp
}

var comfyFamilies = []comfyFamily{
	{
		name: "FLUX.1 Kontext", model: regexp.MustCompile(`kontext`), references: 1,
		clips: []comfyPart{
			{"clip_l", regexp.MustCompile(`^clip_l\b`)},
			{"t5xxl", regexp.MustCompile(`t5[-_]?xxl`)},
		},
		vae:   comfyPart{"ae.safetensors", regexp.MustCompile(`^(ae|flux1?[-_]?(ae|vae))\.`)},
		build: buildKontext, fixedCFG: true,
	},
	{
		// The first Qwen Image Edit, without a number, has other nodes.
		name: "Qwen Image Edit", model: regexp.MustCompile(`qwen.*edit.*(2509|2511|plus)`), references: 3,
		clips: []comfyPart{{"qwen_2.5_vl_7b", regexp.MustCompile(`^qwen[-_]?2\.5[-_]vl`)}},
		vae:   comfyPart{"qwen_image_vae.safetensors", regexp.MustCompile(`^qwen[-_]image[-_]vae`)},
		build: buildQwenEdit,
	},
}

func comfyFamilyOf(model string) (comfyFamily, bool) {
	name := comfyFileName(model)
	for _, family := range comfyFamilies {
		if family.model.MatchString(name) {
			return family, true
		}
	}
	return comfyFamily{}, false
}

// comfyFileName leaves out the folders, which ComfyUI writes its system's way.
func comfyFileName(file string) string {
	return strings.ToLower(path.Base(strings.ReplaceAll(file, `\`, "/")))
}

// pick takes the file for a part; of several the smaller fp8 one goes first.
func (part comfyPart) pick(files []string) (string, bool) {
	best := ""
	for _, file := range files {
		if name := comfyFileName(file); part.file.MatchString(name) && (best == "" || !strings.Contains(comfyFileName(best), "fp8") && strings.Contains(name, "fp8")) {
			best = file
		}
	}
	return best, best != ""
}

// editWorkflow is the built-in workflow for a model that paints from reference
// pictures, with room for refs of them; ok is false for any other model.
func (p *comfyProtocol) editWorkflow(ctx context.Context, call *imageCall, model string, refs int) (graph comfyGraph, ok bool, err error) {
	family, ok := comfyFamilyOf(model)
	if !ok {
		return nil, false, nil
	}
	loader := ""
	for _, each := range comfyLoaders {
		if each.kind != ComfyDiffusionModel {
			continue
		}
		files, err := p.files(ctx, call, each.class, each.input)
		if err != nil {
			return nil, false, err
		}
		if slices.Contains(files, model) {
			loader = each.class
			break
		}
	}
	if loader == "" {
		return nil, false, nil // a whole checkpoint, or gone
	}
	graph = comfyGraph{}
	inputs := map[string]any{"unet_name": model}
	if loader == "UNETLoader" {
		inputs["weight_dtype"] = "default"
	}
	graph["model"] = comfyNode{class: loader, inputs: inputs}
	clipLoader, first := "CLIPLoader", "clip_name"
	if len(family.clips) == 2 {
		clipLoader, first = "DualCLIPLoader", "clip_name1"
	}
	encoders, err := p.files(ctx, call, clipLoader, first)
	if err != nil {
		return nil, false, err
	}
	vaes, err := p.files(ctx, call, "VAELoader", "vae_name")
	if err != nil {
		return nil, false, err
	}
	missing := func(kind string, part comfyPart) error {
		return workflowError(fmt.Sprintf("%s needs the %s %q, and ComfyUI has no file of that name. Put it there, or use a workflow of your own", family.name, kind, part.name))
	}
	inputs = map[string]any{}
	for i, part := range family.clips {
		file, ok := part.pick(encoders)
		if !ok {
			return nil, false, missing("text encoder", part)
		}
		name := first
		if i > 0 {
			name = "clip_name2"
		}
		inputs[name] = file
	}
	graph["clip"] = comfyNode{class: clipLoader, inputs: inputs}
	file, ok := family.vae.pick(vaes)
	if !ok {
		return nil, false, missing("VAE", family.vae)
	}
	graph["vae"] = comfyNode{class: "VAELoader", inputs: map[string]any{"vae_name": file}}
	refs = min(refs, family.references)
	for i := range refs {
		graph[comfyReference(i)] = comfyNode{class: "LoadImage", title: "Reference", inputs: map[string]any{"image": ""}}
	}
	// The size is the picture's own, not that of the avatar.
	graph["size"] = comfyNode{class: "EmptySD3LatentImage", inputs: map[string]any{"width": 1024.0, "height": 1024.0, "batch_size": 1}}
	graph["sampler"] = comfyNode{class: "KSampler", inputs: map[string]any{
		"seed": 0.0, "steps": 20.0, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
		"model": link("model"), "positive": link("positive"), "negative": link("negative"), "latent_image": link("size"),
	}}
	graph["decode"] = comfyNode{class: "VAEDecode", inputs: map[string]any{"samples": link("sampler"), "vae": link("vae")}}
	graph["picture"] = comfyNode{class: "PreviewImage", inputs: map[string]any{"images": link("decode")}}
	family.build(graph, model, refs)
	return graph, true, nil
}

func link(node string) []any { return []any{node, 0.0} }

func comfyReference(i int) string { return "reference" + strconv.Itoa(i+1) }

func (p *comfyProtocol) files(ctx context.Context, call *imageCall, class, input string) ([]string, error) {
	info, _, err := p.info(ctx, call, class)
	if err != nil {
		return nil, err
	}
	names, _ := info.options(input)
	return names, nil
}

func buildKontext(g comfyGraph, _ string, refs int) {
	g["clip"].inputs["type"] = "flux"
	g["text"] = comfyNode{class: "CLIPTextEncode", inputs: map[string]any{"text": "", "clip": link("clip")}}
	said := "text"
	if refs > 0 {
		g["scaled"] = comfyNode{class: "FluxKontextImageScale", inputs: map[string]any{"image": link(comfyReference(0))}}
		g["encoded"] = comfyNode{class: "VAEEncode", inputs: map[string]any{"pixels": link("scaled"), "vae": link("vae")}}
		g["shown"] = comfyNode{class: "ReferenceLatent", inputs: map[string]any{"conditioning": link("text"), "latent": link("encoded")}}
		said = "shown"
	}
	g["positive"] = comfyNode{class: "FluxGuidance", inputs: map[string]any{"guidance": 2.5, "conditioning": link(said)}}
	g["negative"] = comfyNode{class: "ConditioningZeroOut", inputs: map[string]any{"conditioning": link("text")}}
}

func buildQwenEdit(g comfyGraph, model string, refs int) {
	g["clip"].inputs["type"] = "qwen_image"
	newer := strings.Contains(comfyFileName(model), "2511")
	for _, side := range []string{"positive", "negative"} {
		inputs := map[string]any{"prompt": "", "clip": link("clip"), "vae": link("vae")}
		for i := range refs {
			inputs["image"+strconv.Itoa(i+1)] = link(comfyReference(i))
		}
		text := comfyNode{class: "TextEncodeQwenImageEditPlus", inputs: inputs}
		if !newer || refs == 0 {
			g[side] = text
			continue
		}
		g[side+"_text"] = text
		g[side] = comfyNode{class: "FluxKontextMultiReferenceLatentMethod", inputs: map[string]any{
			"reference_latents_method": "index_timestep_zero", "conditioning": link(side + "_text"),
		}}
	}
	shift := 3.0
	if newer {
		shift = 3.1
	}
	g["shifted"] = comfyNode{class: "ModelSamplingAuraFlow", inputs: map[string]any{"shift": shift, "model": link("model")}}
	g["normed"] = comfyNode{class: "CFGNorm", inputs: map[string]any{"strength": 1.0, "model": link("shifted")}}
	g["sampler"].inputs["model"] = link("normed")
}
