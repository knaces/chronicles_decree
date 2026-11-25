package api_test

import (
	"testing"

	"chronicles-decree/server/src/api"
)

// TestConnectionTypePredicates pins the one capability table: chat carries
// text, image targets images, and only multimodal-with-image is native.
func TestConnectionTypePredicates(t *testing.T) {
	t.Parallel()
	types := []struct {
		typ   string
		chat  bool
		image bool
	}{
		{typ: "chat", chat: true},
		{typ: "image", image: true},
		{typ: "multimodal", chat: true, image: true},
		{typ: "image_textgen"},
		{typ: ""},
	}
	for _, tc := range types {
		if got := api.IsChatConnectionType(tc.typ); got != tc.chat {
			t.Errorf("IsChatConnectionType(%q) = %v, want %v", tc.typ, got, tc.chat)
		}
		if got := api.IsImageConnectionType(tc.typ); got != tc.image {
			t.Errorf("IsImageConnectionType(%q) = %v, want %v", tc.typ, got, tc.image)
		}
	}

	native := []struct {
		name string
		conn api.Connection
		want bool
	}{
		{name: "multimodal image", conn: api.Connection{Type: "multimodal", Config: &api.ConnectionConfig{Multimodal: api.MultimodalCapabilities{Image: true}}}, want: true},
		{name: "multimodal text only", conn: api.Connection{Type: "multimodal", Config: &api.ConnectionConfig{}}},
		{name: "multimodal no config", conn: api.Connection{Type: "multimodal"}},
		{name: "image connection", conn: api.Connection{Type: "image", Config: &api.ConnectionConfig{Multimodal: api.MultimodalCapabilities{Image: true}}}},
	}
	for _, tc := range native {
		if got := api.IsNativeImageConnection(tc.conn); got != tc.want {
			t.Errorf("%s: IsNativeImageConnection = %v, want %v", tc.name, got, tc.want)
		}
	}
}
