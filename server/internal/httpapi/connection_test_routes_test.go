package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

// Test on a chat connection asks the chosen model itself, so it neither needs
// the model list nor passes for a model the provider refuses.
func TestConnectionTestAsksTheModel(t *testing.T) {
	var asked []map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			_, _ = io.WriteString(w, "<html>no list here</html>")
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		asked = append(asked, body)
		if body["model"] == "gone" {
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"error":{"message":"model gone is retired"}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		switch body["model"] {
		case "thinker":
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning\":\"Hmm\"}}]}\n\n")
		case "talker":
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n")
		default:
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n")
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(upstream.Close)

	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	setupPasswordless(t, h, client, "local")
	var created httpapi.APIResponse
	h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"name": "p", "protocol": "openai", "base_url": upstream.URL + "/v1", "endpoint_mode": "api", "auth_mode": "bearer",
	}).expect(t, http.StatusOK).decode(t, &created)

	test := func(kind, model string) httpapi.TestConnectionResponse {
		t.Helper()
		var conn httpapi.ConnectionResponse
		h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
			"name": model, "type": kind, "api_id": created.API.ID, "model": model, "context_size": 8192,
		}).expect(t, http.StatusOK).decode(t, &conn)
		var out httpapi.TestConnectionResponse
		h.jsonReq(t, client, http.MethodPost, "/connections/"+conn.Connection.ID+"/test", nil).expect(t, http.StatusOK).decode(t, &out)
		return out
	}

	for _, model := range []string{"talker", "thinker"} {
		if out := test("chat", model); !out.OK || out.Error != "" {
			t.Errorf("%s = %+v", model, out)
		}
	}
	if out := test("chat", "gone"); out.OK || !strings.Contains(out.Error, "model gone is retired") {
		t.Errorf("gone = %+v", out)
	}
	if out := test("chat", "silent"); out.OK || !strings.Contains(out.Error, "empty reply") {
		t.Errorf("silent = %+v", out)
	}
	if len(asked) != 4 || asked[0]["stream"] != true {
		t.Errorf("asked = %v", asked)
	}
	// A picture is never made just to test.
	if out := test("image", "painter"); out.OK || !strings.Contains(out.Error, "web page") || len(asked) != 4 {
		t.Errorf("painter = %+v, asked %d", out, len(asked))
	}
}
