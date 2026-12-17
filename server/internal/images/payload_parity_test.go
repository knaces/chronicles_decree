package images

import (
	"fmt"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestImagePayloadValidationParity(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("payload-parity")
	owner := chatOwner(ch.ID)
	env.seedImage(ch.ID, Image{ID: "img1", Position: 1000, Status: StatusReady, Prompt: "seed"}, nil)

	cases := []struct {
		name    string
		typ     string
		payload map[string]any
	}{
		{"bad mode", "image", map[string]any{"mode": "zoom", "prompt": "p"}},
		{"bad override mode", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"mode": "zoom"},
		}},
		{"whitespace raw missing prompt", "image", map[string]any{"mode": " raw ", "prompt": "   "}},
		{"raw missing prompt", "image", map[string]any{"mode": "raw"}},
		{"negative width", "image", map[string]any{"prompt": "p", "width": -1}},
		{"negative height", "image", map[string]any{"prompt": "p", "height": -1}},
		{"negative seed", "image", map[string]any{"prompt": "p", "seed": -1}},
		{"negative steps", "image", map[string]any{"prompt": "p", "steps": -1}},
		{"negative cfg", "image", map[string]any{"prompt": "p", "cfg": -1}},
		{"unknown image field", "image", map[string]any{"prompt": "p", "bogus": true}},
		{"regenerate missing image_id", "image.regenerate", map[string]any{"overrides": map[string]any{"width": 1}}},
		{"regenerate unknown override", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"bogus": 1},
		}},
		{"regenerate null override", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"width": nil},
		}},
		{"regenerate negative width", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"width": -1},
		}},
		{"regenerate negative height", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"height": -1},
		}},
		{"regenerate negative seed", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"seed": -1},
		}},
		{"regenerate negative steps", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"steps": -1},
		}},
		{"regenerate negative cfg", "image.regenerate", map[string]any{
			"image_id": "img1", "overrides": map[string]any{"cfg": -1},
		}},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			vErr := env.mgr.ValidateAction(env.ctx, owner, tc.typ, tc.payload)
			if !apperr.Is(vErr, apperr.CodeValidation) {
				t.Fatalf("ValidateAction err = %v, want validation", vErr)
			}
			_, sErr := env.submit(owner, tc.typ, tc.payload, fmt.Sprintf("parity-%d", i))
			if !apperr.Is(sErr, apperr.CodeValidation) {
				t.Fatalf("Submit err = %v, want validation", sErr)
			}
			vae, _ := apperr.From(vErr)
			sae, _ := apperr.From(sErr)
			if vae.Message != sae.Message || vae.Details["detail"] != sae.Details["detail"] {
				t.Fatalf("validation mismatch: ValidateAction=(%q,%v) Submit=(%q,%v)",
					vae.Message, vae.Details["detail"], sae.Message, sae.Details["detail"])
			}
		})
	}

	active, err := env.gen.ListActiveActions(env.ctx, owner)
	if err != nil {
		t.Fatalf("ListActiveActions: %v", err)
	}
	if len(active) != 0 {
		t.Fatalf("invalid payload submissions inserted actions: %+v", active)
	}

	// A whitespace-padded valid raw mode is accepted by both validators and executes.
	valid := map[string]any{"mode": " raw ", "prompt": "a cat"}
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", valid); err != nil {
		t.Fatalf("ValidateAction valid raw err = %v", err)
	}
	res, err := env.submit(owner, "image", valid, "parity-valid-raw")
	if err != nil {
		t.Fatalf("Submit valid raw err = %v", err)
	}
	env.releaseProvider()
	act := env.waitActionTerminal(owner, res.Action.ID)
	if act.State != "done" {
		t.Fatalf("valid raw action = %+v, want done", act)
	}
}
