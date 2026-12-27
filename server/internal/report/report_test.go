package report

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/usage"
)

const (
	testKey    = "my-own-unusual-key"
	testHeader = "header-value-77"
)

func testInput(request, errText string) Input {
	return Input{
		Version: "9.9", System: "linux/amd64", Now: time.Unix(1_800_000_000, 0), KeepDays: 14,
		UserAgent: "Mozilla/5.0 (Linux; Android 16; SM-S918B) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36",
		Calls: []usage.UsageDetail{{
			Call:    usage.UsageCall{Purpose: "image", Status: "error", Model: "flux-kontext", Error: errText},
			Request: json.RawMessage(request),
		}},
		API: &provider.API{
			Protocol: "comfyui", BaseURL: "http://gaming-pc:8188", AuthMode: "bearer", SecretName: "home key",
			ExtraHeaders: map[string]string{"X-Extra": testHeader},
		},
		Connection: &provider.Connection{Type: "image", Model: "flux-kontext", Options: map[string]any{
			"steps": 28, "sampler": "euler", "negative_prompt": "blurry hands",
		}},
		Secrets: []string{testKey, testHeader, "joana:pass-word-9"},
		Hosts:   []string{"gaming-pc", "chat.joanas-house.example"},
		Names:   []string{"Joana", "home key"}, StoryNames: []string{"Captain Brannoch"},
	}
}

func leaves(t *testing.T, text string, private ...string) {
	t.Helper()
	for _, value := range private {
		if strings.Contains(strings.ToLower(text), strings.ToLower(value)) {
			t.Errorf("%q is still in the report:\n%s", value, text)
		}
	}
}

func keeps(t *testing.T, text string, useful ...string) {
	t.Helper()
	for _, value := range useful {
		if !strings.Contains(text, value) {
			t.Errorf("%q is missing from the report:\n%s", value, text)
		}
	}
}

// Keys, addresses, names and paths go from every place they can stand in, with
// texts included and without.
func TestIdentityNeverStaysInAReport(t *testing.T) {
	picture := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("picture bytes ", 400)))
	request := `{"model":"flux-kontext","messages":[{"role":"user","content":"Joana wrote from joana@mail.example with ` + testKey + `"}],
		"api_key":"` + testKey + `","headers":{"X-Extra":"` + testHeader + `","Plain":"hello"},
		"image":"data:image/png;base64,` + picture + `","raw":"` + picture + `",
		"ckpt_name":"C:\\Users\\Joana Smith\\models\\flux.safetensors","lora_name":"/home/joana/loras/ink.safetensors",
		"callback":"https://u:p@chat.joanas-house.example/hook?token=abc123","seed":12345678901234567890}`
	errText := `upstream: Post "http://gaming-pc:8188/prompt?key=` + testKey + `": dial tcp 192.168.1.20:8188: refused; ` +
		`Authorization: Bearer abcdef123456789; x-api-key=zzz999; sk-live-abcdef123; [fe80::1%eth0]:80; ` +
		`joana:pass-word-9; lookup chat.joanas-house.example; ` +
		`File "C:\Users\Joana Smith\ComfyUI\nodes.py", line 5; \\nas\Joana\share; at /home/joana/ComfyUI/main.py:12; see /Users/joana`
	for _, texts := range []bool{false, true} {
		in := testInput(request, errText)
		in.Texts = texts
		in.Problem = errText
		out := Build(in)
		leaves(t, out, testKey, testHeader, "joana", "smith", "gaming-pc", "192.168", "fe80", "abcdef1", "zzz999",
			"pass-word-9", "abc123", "mail.example", "joanas-house", "home key", picture[:300], "SM-S918B")
		keeps(t, out, "flux.safetensors", "ink.safetensors", "nodes.py", "line 5", "refused", "[local address]:8188/prompt",
			"12345678901234567890", "picture, image/png", "Chrome 143 on Android", "9.9")
	}
}

// Without texts, neither the request nor an error repeating it shows them, but
// what is needed to investigate stays.
func TestChatTextIsReplacedByItsSize(t *testing.T) {
	request := `{"model":"m-1","temperature":0.7,"messages":[{"role":"system","content":"The lighthouse keeper hides a silver key."},
		{"role":"user","content":"Hi!!"}],"unknown_new_field":"secret garden","response_format":{"type":"json_schema",
		"json_schema":{"schema":{"properties":{"Brannochs mood":{"type":"string"}}}}},
		"workflow":{"3":{"class_type":"KSampler","inputs":{"text":"a red coat","sampler_name":"euler"},"_meta":{"title":"Kiss scene"}}}}`
	errText := `400: invalid content near The lighthouse keeper hides a silver key. for Captain Brannoch: "one two three four five six seven" at max_tokens Hi!!`
	errText += ` near "The Lighthouse", 'Keeper' and Silver key; the key is not valid`
	in := testInput(request, errText)
	out := Build(in)
	leaves(t, out, "Lighthouse", "Keeper", "Silver", "lighthouse", "silver", "Hi!!", "garden", "Brannoch", "red coat", "Kiss", "five six", "blurry")
	keeps(t, out, `"temperature": 0.7`, "[text, 41 characters]", "KSampler", "euler", `"role":"system"`, "400: invalid content near", "the key is not valid",
		"max_tokens", "unknown_new_field", `"steps":28`)

	in.Texts = true
	keeps(t, Build(in), "The lighthouse keeper hides a silver key.", "Captain Brannoch", "red coat", "Chat texts are included")
}

func TestReportSaysWhatIsMissing(t *testing.T) {
	in := testInput("", "")
	in.Calls[0].Call.DetailsExpired = true
	keeps(t, Build(in), "had expired: they are kept for 14 days")
	in.Calls[0].Call.DetailsExpired = false
	keeps(t, Build(in), "The request is not kept")
	in.Calls, in.Missing = nil, true
	keeps(t, Build(in), "None is recorded for this")
}

func TestKnownServicesKeepTheirAddress(t *testing.T) {
	r := newRedactor(Input{})
	for text, want := range map[string]string{
		"https://openrouter.ai/api/v1/chat?x=1":      "https://openrouter.ai/api/v1/chat?[removed]",
		"https://openrouter.ai.evil.example/v1":      "https://[own address]/v1",
		"http://127.0.0.1:7860/sdapi/v1/txt2img":     "http://[local address]:7860/sdapi/v1/txt2img",
		"file:///C:/Users/joana/x.png":               "[path]",
		"took 12:30:45, version 0.3.10, a/b and 1/2": "took 12:30:45, version 0.3.10, a/b and 1/2",
		"cannot POST /v1/chat/completions":           "cannot POST /v1/chat/completions",
	} {
		if got := r.identity(text); got != want {
			t.Errorf("identity(%q) = %q, want %q", text, got, want)
		}
	}
}

func TestPublicLabelsAreNoNames(t *testing.T) {
	for label, want := range map[string]bool{"OpenRouter": true, "Nano-GPT": true, "DeepSeek V4": true, "Joana's box": false, "": false} {
		if got := IsPublicLabel(label, "deepseek/deepseek-v4-flash"); got != want {
			t.Errorf("IsPublicLabel(%q) = %v", label, got)
		}
	}
}

// A text cannot close the block it stands in.
func TestFencesInTextsStayInside(t *testing.T) {
	in := testInput("", "bad ``` fence")
	if got := strings.Count(Build(in), "```") % 2; got != 0 {
		t.Error("a fence of the text was kept")
	}
}
