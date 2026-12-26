package api

import (
	"reflect"
	"testing"
)

// What each router receives for the same settings.
func TestMapRouting(t *testing.T) {
	list := []string{"deepinfra"}
	type fields = map[string]any
	cases := []struct {
		name, protocol string
		routing        map[string]any
		want           map[string]any
	}{
		{"openrouter sticks by default", ProtocolOpenRouter, nil, fields{"session_id": "s"}},
		{"openrouter sticky off", ProtocolOpenRouter, fields{"sticky": false}, fields{"prompt_cache_key": nil}},
		{"openrouter pinned", ProtocolOpenRouter, fields{"allow": list}, fields{"session_id": "s", "provider": fields{"only": list}}},
		{"openrouter preferred", ProtocolOpenRouter, fields{"order": list, "allow_fallbacks": true},
			fields{"session_id": "s", "provider": fields{"order": list, "allow_fallbacks": true}}},
		{"nanogpt default", ProtocolNanoGPT, nil, fields{}},
		{"nanogpt sticky fails when it is down", ProtocolNanoGPT, fields{"sticky": true}, fields{"caching": true, "stickyprovider": true}},
		{"nanogpt sticky may move on", ProtocolNanoGPT, fields{"sticky": true, "allow_fallbacks": true}, fields{"caching": true, "stickyprovider": false}},
		{"nanogpt pinned", ProtocolNanoGPT, fields{"allow": list, "sticky": true}, fields{"provider": fields{"only": list}}},
	}
	for _, tc := range cases {
		p, ok := DefaultRegistry().Get(tc.protocol)
		if !ok {
			t.Fatalf("protocol %s missing", tc.protocol)
		}
		if got := p.MapRouting(tc.routing, "s"); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestRoutingFieldsInTheBody(t *testing.T) {
	p, _ := DefaultRegistry().Get(ProtocolOpenRouter)
	req := &Request{
		Model: "a/b", Messages: []Message{{Role: "user", Content: "hi"}}, Session: "s",
		Typed: map[string]any{"prompt_cache_key": "k"},
	}
	body, err := buildBody(p, req)
	if err != nil || body["session_id"] != "s" || body["prompt_cache_key"] != "k" {
		t.Fatalf("default body = %v err=%v", body, err)
	}
	req.Params = map[string]any{"session_id": "mine"}
	if body, _ = buildBody(p, req); body["session_id"] != "mine" {
		t.Fatalf("own field replaced: %v", body)
	}
	req.Params = nil
	req.ProviderRouting = map[string]any{"sticky": false}
	body, _ = buildBody(p, req)
	if _, kept := body["prompt_cache_key"]; kept || body["session_id"] != nil {
		t.Fatalf("sticky off body = %v", body)
	}
}
