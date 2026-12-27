package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestChatGPTSignInRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	var attempt struct {
		ID           string `json:"id"`
		URL          string `json:"url"`
		State        string `json:"state"`
		SameComputer bool   `json:"same_computer"`
	}
	resp := h.jsonReq(t, client, http.MethodPost, "/chatgpt/sign-ins", map[string]any{})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &attempt)
	if attempt.State != "waiting" || !attempt.SameComputer || !strings.HasPrefix(attempt.URL, "https://auth.openai.com/") {
		t.Fatalf("attempt = %+v", attempt)
	}
	h.jsonReq(t, client, http.MethodGet, "/chatgpt/attempts/"+attempt.ID, nil).expect(t, http.StatusOK)
	h.jsonReq(t, client, http.MethodPost, "/chatgpt/attempts/"+attempt.ID+"/finish", map[string]any{"address": "x"}).
		expect(t, http.StatusBadRequest)
	h.jsonReq(t, client, http.MethodDelete, "/chatgpt/attempts/"+attempt.ID, nil).expect(t, http.StatusOK)
	h.jsonReq(t, client, http.MethodGet, "/chatgpt/attempts/"+attempt.ID, nil).expect(t, http.StatusNotFound)

	// The started sign-in stored this installation's name: neither list shows
	// it, and the key routes do not reach it.
	resp = h.jsonReq(t, client, http.MethodGet, "/secrets", nil)
	if strings.Contains(string(resp.Body), "chatgpt:") {
		t.Fatalf("secrets = %s", resp.Body)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chatgpt/sign-ins", nil)
	if !strings.Contains(string(resp.Body), `"sign_ins":[]`) {
		t.Fatalf("sign-ins = %s", resp.Body)
	}
	h.jsonReq(t, client, http.MethodPut, "/secrets/chatgpt:host", map[string]any{"value": "x"}).expect(t, http.StatusBadRequest)
	h.jsonReq(t, client, http.MethodDelete, "/secrets/chatgpt:host", nil).expect(t, http.StatusBadRequest)
	h.jsonReq(t, client, http.MethodDelete, "/chatgpt/sign-ins/chatgpt:host", nil).expect(t, http.StatusNotFound)
}
