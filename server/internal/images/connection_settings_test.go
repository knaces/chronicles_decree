package images

import (
	"testing"

	"chronicles-decree/server/internal/provider"
)

func TestConnectionImageSettings(t *testing.T) {
	general := ImageSettings{Width: 1024, Height: 1024, Steps: 28, Cfg: 6.5}
	for name, tc := range map[string]struct {
		protocol string
		options  map[string]any
		want     ImageSettings
	}{
		"nothing set": {"", nil, general},
		"its own values win": {
			"", map[string]any{"width": float64(512), "height": 768, "steps": float64(4), "cfg": float64(1)},
			ImageSettings{Width: 512, Height: 768, Steps: 4, Cfg: 1},
		},
		"half a size is none": {"", map[string]any{"width": 512}, general},
		"a workflow keeps its steps and CFG": {
			"", map[string]any{"workflow": map[string]any{"1": 1}}, ImageSettings{Width: 1024, Height: 1024},
		},
		"unless the connection sets them": {
			"", map[string]any{"workflow": map[string]any{"1": 1}, "steps": 8}, ImageSettings{Width: 1024, Height: 1024, Steps: 8},
		},
		"a picture program gets the general ones": {"kobold", nil, general},
		"a cloud model does not":                  {"nanogpt", nil, ImageSettings{Width: 1024, Height: 1024}},
		"but does get the connection's own": {
			"nanogpt", map[string]any{"steps": 8, "cfg": 2.5}, ImageSettings{Width: 1024, Height: 1024, Steps: 8, Cfg: 2.5},
		},
	} {
		t.Run(name, func(t *testing.T) {
			if got := connectionImageSettings(provider.ConnectionSnapshot{Type: "image", Protocol: tc.protocol, Options: tc.options}, general); got != tc.want {
				t.Fatalf("settings = %+v, want %+v", got, tc.want)
			}
		})
	}
}
