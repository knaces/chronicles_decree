package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

// A report on a connection carries its settings and the message shown, and none
// of the stored key, login, address or names, even those of another API.
func TestProblemReportLeavesOutWhatIsStored(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	setupPasswordless(t, h, client, "marlene")
	create := func(name, address, key string) string {
		h.jsonReq(t, client, http.MethodPut, "/secrets/"+name, map[string]any{"value": key, "account": "acct" + name}).expect(t, http.StatusOK)
		var out struct {
			API struct {
				ID string `json:"id"`
			} `json:"api"`
		}
		h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
			"name": "Attic " + name, "protocol": "openai", "base_url": address, "endpoint_mode": "api",
			"auth_mode": "bearer", "secret_name": name, "max_concurrency": 1,
			"extra_headers": map[string]string{"X-Team": "header-secret-" + name},
		}).expect(t, http.StatusOK).decode(t, &out)
		return out.API.ID
	}
	id := create("first", "http://attic-box:5000/v1", "plain words key")
	create("second", "https://llm.marlene.example/v1", "other plain key")

	for _, texts := range []bool{false, true} {
		var out struct {
			Text string `json:"text"`
		}
		h.jsonReq(t, client, http.MethodPost, "/report", map[string]any{
			"api_id": id, "include_texts": texts,
			"problem": "refused by attic-box with plain words key and other plain key at llm.marlene.example for Marlene, Attic first, header-secret-second",
		}).expect(t, http.StatusOK).decode(t, &out)
		for _, private := range []string{"plain", "attic", "marlene", "header-secret", "acct"} {
			if strings.Contains(strings.ToLower(out.Text), private) {
				t.Errorf("texts %v: %q is in the report:\n%s", texts, private, out.Text)
			}
		}
		for _, useful := range []string{"refused by [local address]", "Address: http://[local address]:5000/v1", "a key is set"} {
			if !strings.Contains(out.Text, useful) {
				t.Errorf("texts %v: %q is missing:\n%s", texts, useful, out.Text)
			}
		}
	}
	h.jsonReq(t, client, http.MethodPost, "/report", map[string]any{"call_id": "nope"}).expect(t, http.StatusNotFound)
	h.jsonReq(t, newJarClient(t), http.MethodPost, "/report", map[string]any{}).expect(t, http.StatusUnauthorized)
}
