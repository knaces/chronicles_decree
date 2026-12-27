package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

// comfy_workflow.go fills a ComfyUI workflow in its API format: an object of
// nodes, each with a class_type and inputs, where an input is a value or a link
// ["node id", output].

// WorkflowModel as a connection's model keeps the models the workflow names.
const WorkflowModel = "workflow"

// comfyDefault is used without a workflow of the user's own: one checkpoint
// (Stable Diffusion 1.5, SDXL and what derives from them) and nodes every
// ComfyUI has. PreviewImage keeps the picture out of ComfyUI's output folder;
// the app stores it itself.
const comfyDefault = `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 0, "steps": 28, "cfg": 6.5, "sampler_name": "euler", "scheduler": "normal", "denoise": 1,
    "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0]}},
  "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": ""}},
  "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["4", 1]}},
  "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["4", 1]}},
  "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
  "9": {"class_type": "PreviewImage", "inputs": {"images": ["8", 0]}}
}`

type comfyNode struct {
	class  string
	title  string
	inputs map[string]any
}

type comfyGraph map[string]comfyNode

// comfySlot is one input of one node.
type comfySlot struct{ node, input string }

// comfySlots says which inputs carry what. A name in marked is written as
// %name% somewhere in the workflow and is filled there instead.
type comfySlots struct {
	found  map[string][]comfySlot
	marked map[string]bool
}

// comfyMarks are the values a workflow can place itself, as "%prompt%".
var comfyMarks = []string{"prompt", "negative_prompt", "width", "height", "steps", "cfg", "seed", "sampler", "scheduler", "model"}

func workflowError(text string) error {
	return &UpstreamError{Status: http.StatusBadRequest, Type: "validation", Message: text}
}

func parseWorkflow(value any) (comfyGraph, error) {
	rows, ok := value.(map[string]any)
	if !ok || len(rows) == 0 {
		return nil, workflowError("The workflow is empty")
	}
	if _, screen := rows["nodes"].([]any); screen {
		return nil, workflowError("This is the workflow as ComfyUI's screen saves it. In ComfyUI choose Export (API) and use that file")
	}
	// What the queue call takes, with the workflow inside.
	if inner, ok := rows["prompt"].(map[string]any); ok && rows["class_type"] == nil {
		rows = inner
	}
	graph := comfyGraph{}
	for id, value := range rows {
		row, _ := value.(map[string]any)
		class, _ := row["class_type"].(string)
		if class == "" {
			return nil, workflowError(fmt.Sprintf("This is not a ComfyUI workflow in API format: %q is not a node. In ComfyUI choose Export (API)", clip(id, 40)))
		}
		inputs, _ := row["inputs"].(map[string]any)
		inputs = maps.Clone(inputs)
		if inputs == nil {
			inputs = map[string]any{}
		}
		meta, _ := row["_meta"].(map[string]any)
		title, _ := meta["title"].(string)
		graph[id] = comfyNode{class: class, title: title, inputs: inputs}
	}
	return graph, nil
}

func clip(text string, most int) string {
	if runes := []rune(text); len(runes) > most {
		return string(runes[:most]) + "..."
	}
	return text
}

// CheckWorkflow reports why a workflow cannot be used: it is no API workflow, or
// nothing in it takes the prompt.
func CheckWorkflow(value any) error {
	graph, err := parseWorkflow(value)
	if err != nil {
		return err
	}
	return graph.slots().check()
}

func (s comfySlots) has(name string) bool { return s.marked[name] || len(s.found[name]) > 0 }

func (s comfySlots) check() error {
	if s.has("prompt") {
		return nil
	}
	return workflowError(`Nothing in this workflow was found that takes the prompt. Write %prompt% as the text of the node it belongs in, and export the workflow again`)
}

// ids are the node ids in a steady order: numbers by size, then names.
func (g comfyGraph) ids() []string {
	return slices.SortedFunc(maps.Keys(g), func(a, b string) int {
		x, xErr := strconv.Atoi(a)
		y, yErr := strconv.Atoi(b)
		switch {
		case xErr == nil && yErr == nil:
			return x - y
		case xErr == nil:
			return -1
		case yErr == nil:
			return 1
		}
		return strings.Compare(a, b)
	})
}

// link is the node an input is connected to.
func (g comfyGraph) link(value any) (string, bool) {
	pair, ok := value.([]any)
	if !ok || len(pair) != 2 {
		return "", false
	}
	id, ok := pair[0].(string)
	_, known := g[id]
	return id, ok && known
}

func isText(value any) bool   { _, ok := value.(string); return ok }
func isNumber(value any) bool { _, ok := value.(float64); return ok }

// valueAt is where the value of an input is set: there, or in a node before it
// that only holds a value.
func (g comfyGraph) valueAt(slot comfySlot, right func(any) bool) (comfySlot, bool) {
	for range len(g) {
		value := g[slot.node].inputs[slot.input]
		if right(value) {
			return slot, true
		}
		before, ok := g.link(value)
		if !ok {
			return comfySlot{}, false
		}
		// The input this node passes on: its own of the same name, or its value.
		next := ""
		for _, name := range []string{slot.input, "value", "text", "string", "prompt", "int", "float", "number", "seed", "noise_seed"} {
			held := g[before].inputs[name]
			if _, linked := g.link(held); right(held) || linked {
				next = name
				break
			}
		}
		if next == "" {
			return comfySlot{}, false
		}
		slot = comfySlot{before, next}
	}
	return comfySlot{}, false
}

// textInputs hold a prompt on the nodes that encode one. Some have several, for
// models with more than one text encoder.
var textInputs = []string{"text", "text_g", "text_l", "clip_l", "clip_g", "t5xxl", "prompt", "positive_prompt"}

// textsBehind follows a conditioning link back to the texts it was made from.
// side is which of the two a node with both passes on.
func (g comfyGraph) textsBehind(id, side string, seen map[string]bool) []comfySlot {
	if seen[id] {
		return nil
	}
	seen[id] = true
	node := g[id]
	var out []comfySlot
	for _, name := range textInputs {
		if _, ok := node.inputs[name]; !ok {
			continue
		}
		if slot, ok := g.valueAt(comfySlot{id, name}, isText); ok && !slices.Contains(out, slot) {
			out = append(out, slot)
		}
	}
	if len(out) > 0 {
		return out
	}
	// A node that zeroes a prompt carries none.
	if node.class == "ConditioningZeroOut" {
		return nil
	}
	if next, ok := g.link(node.inputs[side]); ok {
		return g.textsBehind(next, side, seen)
	}
	for _, name := range slices.Sorted(maps.Keys(node.inputs)) {
		if !strings.HasPrefix(name, "conditioning") {
			continue
		}
		if next, ok := g.link(node.inputs[name]); ok {
			out = append(out, g.textsBehind(next, side, seen)...)
		}
	}
	return out
}

// modelInputs name the file of the main model on the nodes that load one.
var modelInputs = []string{"ckpt_name", "unet_name", "model_name"}

// modelBehind follows the model link back through LoRAs and patches.
func (g comfyGraph) modelBehind(id string) (comfySlot, bool) {
	for range len(g) {
		for _, name := range modelInputs {
			if isText(g[id].inputs[name]) {
				return comfySlot{id, name}, true
			}
		}
		next, ok := g.link(g[id].inputs["model"])
		if !ok {
			return comfySlot{}, false
		}
		id = next
	}
	return comfySlot{}, false
}

// slots finds the inputs for each value by what they are connected to.
func (g comfyGraph) slots() comfySlots {
	out := comfySlots{found: map[string][]comfySlot{}, marked: map[string]bool{}}
	add := func(name string, slot comfySlot) {
		if !slices.Contains(out.found[name], slot) {
			out.found[name] = append(out.found[name], slot)
		}
	}
	ids := g.ids()
	for _, id := range ids {
		for _, value := range g[id].inputs {
			if text, ok := value.(string); ok {
				for _, mark := range comfyMarks {
					if strings.Contains(text, "%"+mark+"%") {
						out.marked[mark] = true
					}
				}
			}
		}
	}
	for _, id := range ids {
		inputs := g[id].inputs
		// Every node that draws noise gets the seed, a value node too.
		for _, name := range []string{"seed", "noise_seed"} {
			if slot, ok := g.valueAt(comfySlot{id, name}, isNumber); ok {
				add("seed", slot)
			}
		}
		// The empty picture that is painted on: EmptyLatentImage and its kin.
		if strings.HasPrefix(g[id].class, "Empty") && strings.Contains(g[id].class, "Latent") {
			for _, name := range []string{"width", "height"} {
				if slot, ok := g.valueAt(comfySlot{id, name}, isNumber); ok {
					add(name, slot)
				}
			}
		}
		for _, side := range []string{"positive", "negative"} {
			next, ok := g.link(inputs[side])
			if !ok || g[id].inputs["latent_image"] == nil && !strings.Contains(g[id].class, "Guider") && !strings.Contains(g[id].class, "Sampler") {
				continue // a node between; reached from the sampler
			}
			name := map[string]string{"positive": "prompt", "negative": "negative_prompt"}[side]
			for _, slot := range g.textsBehind(next, side, map[string]bool{}) {
				add(name, slot)
			}
		}
		if strings.HasSuffix(g[id].class, "Guider") {
			if next, ok := g.link(inputs["conditioning"]); ok {
				for _, slot := range g.textsBehind(next, "positive", map[string]bool{}) {
					add("prompt", slot)
				}
			}
		}
		for name, input := range map[string]string{"sampler": "sampler_name", "scheduler": "scheduler"} {
			if isText(inputs[input]) {
				add(name, comfySlot{id, input})
			}
		}
		for _, name := range []string{"steps", "cfg"} {
			if slot, ok := g.valueAt(comfySlot{id, name}, isNumber); ok {
				add(name, slot)
			}
		}
		if inputs["latent_image"] != nil || strings.HasSuffix(g[id].class, "Guider") {
			if slot, ok := g.modelBehind(id); ok {
				add("model", slot)
			}
		}
	}
	// One text for both sides is the prompt.
	out.found["negative_prompt"] = slices.DeleteFunc(out.found["negative_prompt"], func(slot comfySlot) bool {
		return slices.Contains(out.found["prompt"], slot)
	})
	return out
}

// fill writes the values into the workflow. A name without a value keeps what
// the workflow says; a mark always needs one.
func (g comfyGraph) fill(slots comfySlots, values map[string]any) error {
	for name, value := range values {
		if slots.marked[name] {
			continue
		}
		for _, slot := range slots.found[name] {
			g[slot.node].inputs[slot.input] = value
		}
	}
	for _, id := range g.ids() {
		for input, value := range g[id].inputs {
			text, ok := value.(string)
			if !ok {
				continue
			}
			g[id].inputs[input] = fillMarks(text, values)
			if rest, still := g[id].inputs[input].(string); still && text == rest {
				for _, mark := range comfyMarks {
					if text == "%"+mark+"%" {
						return workflowError(fmt.Sprintf("The workflow asks for %s, but the connection sets none", text))
					}
				}
			}
		}
	}
	return nil
}

// fillMarks puts values in the place of marks. A text that is only a mark
// becomes the value itself, so a number stays one. It reads the text once: a
// prompt that contains a mark is not filled again.
func fillMarks(text string, values map[string]any) any {
	pairs := []string{}
	for name, value := range values {
		mark := "%" + name + "%"
		if text == mark {
			return value
		}
		pairs = append(pairs, mark, fmt.Sprint(value))
	}
	if !strings.Contains(text, "%") {
		return text
	}
	return strings.NewReplacer(pairs...).Replace(text)
}

// references are the Load Image nodes that take reference pictures: those with
// "reference" in their title, else the only one there is. Of several without
// such a title none is taken, since one may hold a pose or a mask.
func (g comfyGraph) references() []string {
	var all, titled []string
	for _, id := range g.ids() {
		if g[id].class != "LoadImage" {
			continue
		}
		all = append(all, id)
		if strings.Contains(strings.ToLower(g[id].title), "reference") {
			titled = append(titled, id)
		}
	}
	if len(titled) > 0 || len(all) != 1 {
		return titled
	}
	return all
}

// WorkflowReferences is how many reference pictures a workflow takes.
func WorkflowReferences(workflow map[string]any) int {
	graph, err := parseWorkflow(workflow)
	if err != nil {
		return 0
	}
	return len(graph.references())
}

func (g comfyGraph) wire() map[string]any {
	out := make(map[string]any, len(g))
	for id, node := range g {
		out[id] = map[string]any{"class_type": node.class, "inputs": node.inputs}
	}
	return out
}

// note tells in words where the values go.
func (g comfyGraph) note(slots comfySlots) string {
	where := func(name, label string) string {
		if slots.marked[name] {
			return label + " where the workflow says %" + name + "%"
		}
		nodes := []string{}
		for _, slot := range slots.found[name] {
			if text := "node " + slot.node; !slices.Contains(nodes, text) {
				nodes = append(nodes, text)
			}
		}
		if len(nodes) == 0 {
			return ""
		}
		return label + " in " + strings.Join(nodes, ", ")
	}
	parts, missing := []string{}, []string{}
	for _, each := range [][2]string{
		{"prompt", "prompt"}, {"negative_prompt", "negative prompt"}, {"seed", "seed"}, {"width", "size"}, {"model", "model"},
	} {
		if text := where(each[0], each[1]); text != "" {
			parts = append(parts, text)
		} else {
			missing = append(missing, each[1])
		}
	}
	text := "Filled in: " + strings.Join(parts, "; ") + "."
	if nodes := g.references(); len(nodes) > 0 {
		text += " Reference pictures, when avatars are sent along: node " + strings.Join(nodes, ", node ") + "."
	}
	if len(missing) > 0 {
		text += " Not found, so the workflow's own is used: " + strings.Join(missing, ", ") + "."
	}
	return text
}

func defaultWorkflow() any {
	var out map[string]any
	if err := json.Unmarshal([]byte(comfyDefault), &out); err != nil {
		panic(err)
	}
	return out
}
