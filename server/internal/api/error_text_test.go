package api

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestProviderTextExtractsTheReason(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct{ body, want string }{
		"openai envelope": {`{"error":{"message":"The model gpt-x does not exist","type":"invalid_request_error"}}`, "The model gpt-x does not exist"},
		"string error":    {`{"error":"model is loading"}`, "model is loading"},
		"flat message":    {`{"message":"no credits left"}`, "no credits left"},
		"validation list": {`{"detail":[{"loc":["body","top_k"],"msg":"must be positive"}]}`, "must be positive"},
		"router metadata": {`{"error":{"message":"Provider returned error","code":400,"metadata":{"raw":"{\"error\":{\"message\":\"temperature is too high\"}}"}}}`, "Provider returned error: temperature is too high"},
		"router raw text": {`{"error":{"message":"Provider returned error","metadata":{"raw":"overloaded"}}}`, "Provider returned error: overloaded"},
		"html page":       {`<html><body>Bad gateway</body></html>`, ""},
		"html in error":   {`{"error":"<html>nope</html>"}`, ""},
		"plain text":      {`upstream exploded`, ""},
		"no reason":       {`{"error":{"code":400}}`, ""},
		"control chars":   {`{"error":"line one\nline\u0000 two\u202e"}`, "line one line two"},
	} {
		ue := upstreamStatusErrorWithHeader(400, tc.body, nil)
		if got := ue.ProviderText(); got != tc.want {
			t.Errorf("%s: ProviderText = %q, want %q", name, got, tc.want)
		}
		if ue.Message != "Bad Request" || (tc.want != "" && strings.Contains(ue.Error(), tc.want)) {
			t.Errorf("%s: provider text reached Message/Error: %q", name, ue.Error())
		}
	}
}

func TestProviderTextRemovesCredentials(t *testing.T) {
	t.Parallel()
	const configured = "plain-looking-configured-value"
	for name, tc := range map[string]struct{ text, secret, keep string }{
		"configured value":  {"key " + configured + " is not valid", configured, "is not valid"},
		"key prefix":        {"Incorrect API key provided: sk-proj-abc123DEF456. Check it.", "abc123DEF456", "Incorrect API key provided"},
		"masked key":        {"Your key ab12****wxyz is invalid", "wxyz", "is invalid"},
		"authorization":     {"bad header Authorization: Bearer abcd1234efgh now", "abcd1234efgh", "now"},
		"basic auth":        {"sent Basic dXNlcjpwYXNz1 here", "dXNlcjpwYXNz1", "here"},
		"api key header":    {"x-api-key: hunter22 rejected", "hunter22", "rejected"},
		"query parameter":   {"api_key=hunter22&model=m", "hunter22", "model=m"},
		"url userinfo":      {"failed at https://user:pa55@host.test/v1/chat?key=zzz#frag today", "pa55", "https://host.test/v1/chat today"},
		"url query":         {"failed at https://host.test/v1?x=zzz9 today", "zzz9", "https://host.test/v1 today"},
		"long opaque token": {"session A1b2C3d4E5f6G7h8I9j0K1l2M3 expired", "A1b2C3d4", "expired"},
	} {
		body, _ := json.Marshal(map[string]any{"error": tc.text})
		got := upstreamStatusErrorWithHeader(401, string(body), nil).ProviderText(configured, "", "1")
		if strings.Contains(got, tc.secret) || !strings.Contains(got, tc.keep) {
			t.Errorf("%s: ProviderText = %q", name, got)
		}
	}
	// Ordinary diagnostics survive.
	for _, text := range []string{
		"model claude-3-5-sonnet-20241022 not found",
		"This model's maximum context length is 8192 tokens, max_tokens: 9000 is too large",
		"Bearer authentication is required",
	} {
		body, _ := json.Marshal(map[string]any{"error": text})
		if got := upstreamStatusErrorWithHeader(400, string(body), nil).ProviderText("1"); got != text {
			t.Errorf("ProviderText = %q, want %q", got, text)
		}
	}
}

func TestProviderTextIsBounded(t *testing.T) {
	t.Parallel()
	body, _ := json.Marshal(map[string]any{"error": strings.Repeat("word ", 5000)})
	got := upstreamStatusErrorWithHeader(400, string(body), nil).ProviderText()
	if n := utf8.RuneCountInString(got); n == 0 || n > providerTextRunes+3 {
		t.Fatalf("length = %d", n)
	}
}

func TestInBandErrorsKeepProviderText(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		p    Protocol
		body string
	}{
		"openai object": {registryProtocol(t, ProtocolOpenAI), "data: {\"error\":{\"message\":\"slow down\",\"code\":429}}\n\n"},
		"openai string": {registryProtocol(t, ProtocolOpenAI), "data: {\"error\":\"slow down\"}\n\n"},
		"kobold":        {registryProtocol(t, ProtocolKoboldCpp), "data: {\"error\":{\"msg\":\"slow down\"}}\n\n"},
	} {
		err := tc.p.ParseChat(true, strings.NewReader(tc.body), nil)
		ue, ok := err.(*UpstreamError)
		if !ok || ue.ProviderText() != "slow down" || strings.Contains(ue.Error(), "slow down") {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func registryProtocol(t *testing.T, name string) Protocol {
	t.Helper()
	p, ok := DefaultRegistry().Get(name)
	if !ok {
		t.Fatalf("protocol %q is not registered", name)
	}
	return p
}
