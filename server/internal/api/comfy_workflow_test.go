package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func graphOf(t *testing.T, text string) (comfyGraph, comfySlots) {
	t.Helper()
	var value any
	if err := json.Unmarshal([]byte(text), &value); err != nil {
		t.Fatal(err)
	}
	graph, err := parseWorkflow(value)
	if err != nil {
		t.Fatal(err)
	}
	return graph, graph.slots()
}

func slotText(slots comfySlots, name string) string {
	parts := []string{}
	for _, slot := range slots.found[name] {
		parts = append(parts, slot.node+"."+slot.input)
	}
	return strings.Join(parts, " ")
}

func TestWorkflowSlots(t *testing.T) {
	cases := map[string]struct {
		graph string
		want  map[string]string
	}{
		"built in": {comfyDefault, map[string]string{
			"prompt": "6.text", "negative_prompt": "7.text", "width": "5.width", "height": "5.height",
			"seed": "3.seed", "steps": "3.steps", "cfg": "3.cfg", "sampler": "3.sampler_name", "scheduler": "3.scheduler", "model": "4.ckpt_name",
		}},
		// Two text encoders, a ControlNet between, a LoRA before the model, and
		// size and seed held by nodes of their own.
		"sdxl": {`{
			"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "xl"}},
			"2": {"class_type": "LoraLoader", "inputs": {"lora_name": "l", "model": ["1", 0], "clip": ["1", 1]}},
			"3": {"class_type": "CLIPTextEncodeSDXL", "inputs": {"width": 1024, "height": 1024, "text_g": "a", "text_l": "b", "clip": ["2", 1]}},
			"4": {"class_type": "CLIPTextEncode", "inputs": {"text": ["9", 0], "clip": ["2", 1]}},
			"5": {"class_type": "ControlNetApplyAdvanced", "inputs": {"positive": ["3", 0], "negative": ["4", 0]}},
			"6": {"class_type": "EmptyLatentImage", "inputs": {"width": ["10", 0], "height": 1024, "batch_size": 1}},
			"7": {"class_type": "KSamplerAdvanced", "inputs": {"noise_seed": ["11", 0], "steps": 20, "cfg": 7, "sampler_name": "euler", "scheduler": "normal",
				"model": ["2", 0], "positive": ["5", 0], "negative": ["5", 1], "latent_image": ["6", 0]}},
			"9": {"class_type": "PrimitiveString", "inputs": {"value": "bad"}},
			"10": {"class_type": "PrimitiveInt", "inputs": {"value": 1024}},
			"11": {"class_type": "PrimitiveInt", "inputs": {"value": 5}}
		}`, map[string]string{
			"prompt": "3.text_g 3.text_l", "negative_prompt": "9.value", "width": "10.value", "height": "6.height",
			"seed": "11.value", "model": "1.ckpt_name",
		}},
		"flux": {`{
			"1": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux"}},
			"2": {"class_type": "CLIPTextEncode", "inputs": {"text": "a", "clip": ["12", 0]}},
			"3": {"class_type": "FluxGuidance", "inputs": {"guidance": 3.5, "conditioning": ["2", 0]}},
			"4": {"class_type": "BasicGuider", "inputs": {"model": ["1", 0], "conditioning": ["3", 0]}},
			"5": {"class_type": "RandomNoise", "inputs": {"noise_seed": 1}},
			"6": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
			"7": {"class_type": "BasicScheduler", "inputs": {"scheduler": "simple", "steps": 20, "denoise": 1, "model": ["1", 0]}},
			"8": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
			"9": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["5", 0], "guider": ["4", 0], "sampler": ["6", 0], "sigmas": ["7", 0], "latent_image": ["8", 0]}},
			"12": {"class_type": "DualCLIPLoader", "inputs": {"clip_name1": "x", "clip_name2": "y"}}
		}`, map[string]string{
			"prompt": "2.text", "negative_prompt": "", "width": "8.width", "seed": "5.noise_seed", "steps": "7.steps",
			"sampler": "6.sampler_name", "scheduler": "7.scheduler", "model": "1.unet_name", "cfg": "",
		}},
		// The empty side is the prompt with its content zeroed.
		"zeroed negative": {`{
			"1": {"class_type": "CLIPTextEncode", "inputs": {"text": "a"}},
			"2": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["1", 0]}},
			"3": {"class_type": "KSampler", "inputs": {"seed": 1, "positive": ["1", 0], "negative": ["2", 0], "latent_image": ["4", 0]}},
			"4": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 1024, "height": 1024}}
		}`, map[string]string{"prompt": "1.text", "negative_prompt": ""}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, slots := graphOf(t, tc.graph)
			for value, want := range tc.want {
				if got := slotText(slots, value); got != want {
					t.Errorf("%s at %q, want %q", value, got, want)
				}
			}
			if err := slots.check(); err != nil {
				t.Error(err)
			}
		})
	}
}

func TestWorkflowMarks(t *testing.T) {
	const marked = `{"prompt": {
		"1": {"class_type": "AnyText", "inputs": {"words": "masterpiece, %prompt%", "size": "%width%", "note": "50% off"}},
		"2": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 4}}
	}}`
	graph, slots := graphOf(t, marked)
	if err := slots.check(); err != nil {
		t.Fatal(err)
	}
	if err := graph.fill(slots, map[string]any{"prompt": "a %width% sign", "width": int64(640), "seed": int64(9)}); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(graph["1"].inputs, graph["2"].inputs); got != `map[note:50% off size:640 words:masterpiece, a %width% sign] map[seed:9 steps:4]` {
		t.Fatalf("filled = %s", got)
	}
	if _, isNumber := graph["1"].inputs["size"].(int64); !isNumber {
		t.Error("a mark that is the whole text must become a number")
	}
	graph, slots = graphOf(t, marked)
	failsWith(t, graph.fill(slots, map[string]any{"prompt": "a"}), "%width%")
}

func TestWorkflowRefusals(t *testing.T) {
	for text, want := range map[string]string{
		`{}`:                         "empty",
		`{"nodes": [], "links": []}`: "Export (API)",
		`{"a": 1}`:                   "Export (API)",
		`{"1": {"class_type": "LoadImage", "inputs": {"image": "a.png"}}}`: "%prompt%",
	} {
		var value map[string]any
		if err := json.Unmarshal([]byte(text), &value); err != nil {
			t.Fatal(err)
		}
		failsWith(t, CheckWorkflow(value), want)
	}
}

// The saved workflow must not change when a picture is made from it.
func TestWorkflowStaysAsSaved(t *testing.T) {
	saved := defaultWorkflow()
	before := fmt.Sprint(saved)
	req := pictureRequest(map[string]any{"workflow": saved})
	if _, _, err := (&comfyProtocol{}).prepare(t.Context(), nil, req); err != nil {
		t.Fatal(err)
	}
	if after := fmt.Sprint(saved); after != before {
		t.Fatalf("workflow changed:\n%s\n%s", before, after)
	}
}
