package api

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestChatSettingsByProtocol(t *testing.T) {
	reg := DefaultRegistry()
	for _, c := range []struct{ protocol, model, want string }{
		{"anthropic", "claude-opus-4-7", "stop reasoning_effort include_reasoning"},
		{"anthropic", "claude-sonnet-4-5", "temperature top_p top_k stop reasoning_effort include_reasoning"},
		{"chatgpt", "gpt-x", "reasoning_effort"},
		{"koboldcpp", "local", "temperature top_p top_k min_p top_a repetition_penalty stop seed"},
		{"openrouter", "a/b", ""},
		{"openai", "gpt-x", ""},
	} {
		p, _ := reg.Get(c.protocol)
		if got := strings.Join(ChatSettings(p, c.model), " "); got != c.want {
			t.Errorf("%s %s = %q, want %q", c.protocol, c.model, got, c.want)
		}
	}
}

// Every setting KoboldCpp is said to take reaches its request.
func TestKoboldSendsEverySettingItClaims(t *testing.T) {
	p := &koboldProtocol{}
	for _, name := range p.ChatSettings("") {
		if len(p.MapTyped(map[string]any{name: 1})) != 1 {
			t.Errorf("%s is not sent", name)
		}
	}
}

func TestModelListStatesSettings(t *testing.T) {
	var rows []providerModel
	if err := json.Unmarshal([]byte(`[
		{"id":"sampling","supported_parameters":["top_p","tools","temperature"]},
		{"id":"thinks","supported_parameters":["reasoning","include_reasoning"]},
		{"id":"silent"},
		{"id":"tools","supported_parameters":["tools"]},
		{"id":"whole","supported_parameters":["stop"],"sampling_parameters":{"status":"declared"}},
		{"id":"part","supported_parameters":["reasoning"],"sampling_parameters":{"status":"partial"}}
	]`), &rows); err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, m := range modelsFromProvider(rows) {
		got = append(got, m.ID+" "+strings.Join(m.Settings, ","))
	}
	want := []string{"sampling temperature,top_p", "thinks reasoning_effort,include_reasoning", "silent ", "tools ", "whole stop", "part "}
	if !slices.Equal(got, want) {
		t.Errorf("settings = %q", got)
	}
}
