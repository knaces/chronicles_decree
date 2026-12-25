package provider

import (
	"reflect"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
)

func TestEnableWebSearch(t *testing.T) {
	reg := api.DefaultRegistry()
	if got := reg.WebSearchProtocols(); !reflect.DeepEqual(got, []string{api.ProtocolNanoGPT, api.ProtocolOpenRouter}) {
		t.Fatalf("protocols = %v", got)
	}
	for name, want := range map[string]map[string]any{
		api.ProtocolOpenRouter: {"tools": []any{map[string]any{"type": "openrouter:web_search"}}},
		api.ProtocolNanoGPT:    {"web_search": map[string]any{"enabled": true}},
	} {
		protocol, _ := reg.Get(name)
		req := &api.Request{}
		if err := enableWebSearch(protocol, req); err != nil || !reflect.DeepEqual(req.Params, want) {
			t.Errorf("%s: params = %v err = %v", name, req.Params, err)
		}
	}
	nano, _ := reg.Get(api.ProtocolNanoGPT)
	own := map[string]any{"enabled": true, "provider": "exa"}
	req := &api.Request{Params: map[string]any{"web_search": own}}
	if err := enableWebSearch(nano, req); err != nil || !reflect.DeepEqual(req.Params["web_search"], own) {
		t.Errorf("the connection's own search setting was replaced: %v %v", req.Params, err)
	}
	for _, name := range []string{api.ProtocolOpenAI, api.ProtocolKoboldCpp} {
		protocol, _ := reg.Get(name)
		if err := enableWebSearch(protocol, &api.Request{}); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}
