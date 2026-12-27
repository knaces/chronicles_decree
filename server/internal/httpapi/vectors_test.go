package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/internal/provider"
)

// An entry that shares no word with the message joins the prompt when an
// embedding connection finds it about the same thing.
func TestLoreIsFoundByMeaning(t *testing.T) {
	f := newE2EFixtureWith(t, harnessOptions{vectors: true})
	embeddings := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Input []string `json:"input"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		var data []map[string]any
		for i, text := range body.Input {
			vector := []float32{0, 1}
			if strings.Contains(text, "boat") || strings.Contains(text, "vessel") {
				vector = []float32{1, 0}
			}
			data = append(data, map[string]any{"index": i, "embedding": vector})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data, "usage": map[string]any{"prompt_tokens": 3}})
	}))
	t.Cleanup(embeddings.Close)
	api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "Embeddings", Protocol: "openai", BaseURL: embeddings.URL + "/v1", EndpointMode: "api", AuthMode: "bearer"})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{Name: "embed", Type: "embedding", APIID: api.ID, Model: "embed-1", ContextSize: 4096})
	if err != nil {
		t.Fatal(err)
	}
	if health, err := f.sp.Providers.TestConnection(f.ctx, conn.ID); err != nil || !health.OK {
		t.Fatalf("test connection = %+v %v", health, err)
	}

	chatID := f.newChat(t, "meaning")
	base := "/chats/" + chatID + "/lorebooks"
	var made struct {
		Book struct {
			ID string `json:"id"`
		} `json:"book"`
	}
	resp := f.h.jsonReq(t, f.client, http.MethodPost, base, map[string]any{"name": "Harbor"})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &made)
	for key, text := range map[string]string{"ferry": "The vessel of Old Brine sails at dusk.", "bread": "The baker opens early."} {
		f.h.jsonReq(t, f.client, http.MethodPost, base+"/"+made.Book.ID+"/entries", map[string]any{
			"key": key, "position": 0,
			"spec": map[string]any{"description": text, "match": map[string]any{"relevance": true, "keyword": map[string]any{"list": []string{"zzz"}}}},
		}).expect(t, http.StatusOK)
	}

	prompt := func(key string) string {
		f.runAction(t, chatID, "send", map[string]any{"text": "Is there a boat?"}, key)
		return string(f.fake.LastRequest().RawBody)
	}
	if got := prompt("m0"); strings.Contains(got, "Old Brine") {
		t.Fatal("found without a model chosen")
	}
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, snap.Revision, map[string]any{"vectors.connection_id": conn.ID}, nil); err != nil {
		t.Fatal(err)
	}
	got := prompt("m1")
	if !strings.Contains(got, "Old Brine") || strings.Contains(got, "baker") {
		t.Fatalf("prompt lore wrong: %s", got)
	}
	if status := f.sp.Vectors(f.ctx); !status.Ready || status.Source != "connection" {
		t.Fatalf("status = %+v", status)
	}
}
