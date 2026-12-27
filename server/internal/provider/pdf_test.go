package provider

import "testing"

func TestTakesPDFWithoutCatalog(t *testing.T) {
	m := &Manager{}
	on, off := map[string]any{"pdf_input": "on"}, map[string]any{"pdf_input": "off"}
	for _, tc := range []struct {
		protocol string
		options  map[string]any
		want     bool
	}{
		{"openrouter", nil, true},
		{"openrouter", off, false},
		{"openai", nil, false},
		{"openai", on, true},
		{"nanogpt", nil, false},
		{"nanogpt", on, true},
		{"koboldcpp", on, false},
	} {
		if got := m.TakesPDF("api", tc.protocol, "some-model", tc.options); got != tc.want {
			t.Errorf("%s %v = %v", tc.protocol, tc.options, got)
		}
	}
}
