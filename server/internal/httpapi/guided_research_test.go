package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
)

func TestGuidedPageRefusesLocalAddress(t *testing.T) {
	f := newGuidedProviderFixture(t, noProviderUpstream(t))
	for _, address := range []string{"http://127.0.0.1:1/", "http://localhost:1/", "file:///etc/passwd", ""} {
		res := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/page", map[string]any{"url": address}, nil)
		res.expect(t, http.StatusBadRequest)
		if e := res.errorBody(t); e.Code != "validation" {
			t.Errorf("%q: code = %q", address, e.Code)
		}
	}
	f.h.jsonReq(t, newJarClient(t), http.MethodPost, "/guided/page", map[string]any{"url": "https://example.com"}, nil).
		expect(t, http.StatusUnauthorized)
}

func TestGuidedLorebookWithSearchAndSources(t *testing.T) {
	artifact := `{"name":"B","created_by":"m","version":"1","tags":["a","b","c"],"entries":[{"key":"Guild","spec":{"description":"Runs the docks.","match":{"keyword":{"list":["guild"]}}}}]}`
	var sent map[string]any
	f := newGuidedProviderFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &sent)
		w.Header().Set("Content-Type", "text/event-stream")
		text, _ := json.Marshal(artifact)
		for _, frame := range []string{
			fmt.Sprintf(`{"id":"r1","choices":[{"delta":{"content":%s}}]}`, text),
			`{"id":"r1","choices":[{"delta":{"annotations":[{"type":"url_citation","url_citation":{"url":"https://example.org/docks","title":"Docks"}},{"type":"url_citation","url_citation":{"url":"javascript:alert(1)"}},{"type":"url_citation","url_citation":{"url":"https://example.com/guild"}}]}}]}`,
			`{"id":"r1","choices":[{"delta":{"annotations":"odd"},"finish_reason":"stop"}]}`,
			`[DONE]`,
		} {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", frame)
		}
	}))
	ctx := context.Background()
	apiRow, err := f.sp.Providers.GetAPI(ctx, f.conn.APIID)
	if err != nil {
		t.Fatal(err)
	}
	protocol := "openrouter"
	if _, err := f.sp.Providers.UpdateAPI(ctx, apiRow.ID, apiRow.Revision, provider.APIPatch{Protocol: &protocol}); err != nil {
		t.Fatal(err)
	}

	var catalog httpapi.GuidedCatalogResponse
	f.h.jsonReq(t, f.client, http.MethodGet, "/guided", nil, nil).decode(t, &catalog)
	for _, scope := range catalog.Scopes {
		if scope.Research != (strings.HasPrefix(scope.Kind, "lore") || scope.Kind == "document") {
			t.Errorf("%s: research = %v", scope.Kind, scope.Research)
		}
	}
	if strings.Join(catalog.WebSearchProtocols, ",") != "nanogpt,openrouter" {
		t.Errorf("web search protocols = %v", catalog.WebSearchProtocols)
	}

	body := map[string]any{"type": "card", "payload": map[string]any{
		"kind": "lorebook", "brief": "guild lore", "web_search": true,
		"sources": []any{map[string]any{"url": "https://example.com/guild", "title": "Guild", "text": "Takes a tenth."}},
	}}
	res := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
		map[string]string{"Accept": "text/event-stream", "Idempotency-Key": "research-1"})
	res.expect(t, http.StatusOK)
	frames, err := scanActionSSEFrames(bytes.NewReader(res.Body), nil)
	if err != nil || len(frames) != 3 || frames[1].Event != "artifact" {
		t.Fatalf("frames = %+v err = %v", frames, err)
	}
	var event struct {
		Row struct {
			Sources []struct{ URL, Title string } `json:"sources"`
		} `json:"row"`
	}
	if err := json.Unmarshal([]byte(frames[1].Data), &event); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprint(event.Row.Sources); got != "[{https://example.com/guild Guild} {https://example.org/docks Docks}]" {
		t.Errorf("sources = %s", got)
	}
	if got := fmt.Sprint(sent["tools"]); got != "[map[type:openrouter:web_search]]" {
		t.Errorf("tools = %s", got)
	}
	if text := fmt.Sprint(sent["messages"]); !strings.Contains(text, "Takes a tenth.") || !strings.Contains(text, "# WEB SEARCH") {
		t.Errorf("messages = %s", text)
	}
}

func TestGuidedDocumentSendsPDFPages(t *testing.T) {
	artifact := `{"entries":[{"key":"Guild","spec":{"description":"Runs the docks.","match":{"keyword":{"list":["guild"]}}}}]}`
	var sent map[string]any
	f := newGuidedProviderFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &sent)
		w.Header().Set("Content-Type", "text/event-stream")
		text, _ := json.Marshal(artifact)
		_, _ = fmt.Fprintf(w, "data: {\"id\":\"r1\",\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", text)
	}))
	send := func(kind, key, data string) *apiResponse {
		body := map[string]any{"type": "card", "payload": map[string]any{
			"kind": kind, "brief": "read the pages",
			"files": []any{map[string]any{"name": "scan.pdf", "data": data}},
		}}
		return f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
			map[string]string{"Accept": "text/event-stream", "Idempotency-Key": key})
	}
	pdf := base64.StdEncoding.EncodeToString([]byte("%PDF-1.7 pages"))
	// Nothing says the model of a plain OpenAI-shaped address takes files.
	send("document", "pdf-1", pdf).expect(t, http.StatusBadRequest)

	ctx := context.Background()
	apiRow, err := f.sp.Providers.GetAPI(ctx, f.conn.APIID)
	if err != nil {
		t.Fatal(err)
	}
	protocol := "openrouter"
	if _, err := f.sp.Providers.UpdateAPI(ctx, apiRow.ID, apiRow.Revision, provider.APIPatch{Protocol: &protocol}); err != nil {
		t.Fatal(err)
	}
	send("document", "pdf-2", base64.StdEncoding.EncodeToString([]byte("plain text"))).expect(t, http.StatusBadRequest)
	send("lorebook", "pdf-3", pdf).expect(t, http.StatusBadRequest)
	send("document", "pdf-4", pdf).expect(t, http.StatusOK)
	messages, _ := sent["messages"].([]any)
	if len(messages) == 0 {
		t.Fatalf("sent = %v", sent)
	}
	last := fmt.Sprint(messages[len(messages)-1])
	if !strings.Contains(last, "filename:scan.pdf") || !strings.Contains(last, "data:application/pdf;base64,"+pdf) || !strings.Contains(last, "read the pages") {
		t.Errorf("last message = %s", last)
	}
}

func TestGuidedUniverseForAStyleOfChat(t *testing.T) {
	artifact := `{"name":"Dock","note":"n","created_by":"m","version":"1","tags":["harbor","city","trade"],` +
		`"instructions":[{"name":"one","instructions":"a"},{"name":"two","instructions":"b"}],"post_instructions":[{"name":"three","instructions":"c"}]}`
	var sent string
	f := newGuidedProviderFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sent = string(body)
		writeArtifactSSE(w, "r1", artifact, "stop")
	}))
	for style, want := range map[string]string{"": "[harbor city trade]", "party": "[harbor city trade Free-form party]"} {
		payload := map[string]any{"kind": "universe", "brief": "a harbor"}
		if style != "" {
			payload["style"] = style
		}
		res := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", map[string]any{"type": "card", "payload": payload},
			map[string]string{"Accept": "text/event-stream", "Idempotency-Key": "style-" + style})
		res.expect(t, http.StatusOK)
		frames, err := scanActionSSEFrames(bytes.NewReader(res.Body), nil)
		if err != nil || len(frames) != 3 || frames[1].Event != "artifact" {
			t.Fatalf("style %q: frames = %+v err = %v", style, frames, err)
		}
		var event struct {
			Row struct {
				Artifact struct{ Tags []string } `json:"artifact"`
			} `json:"row"`
		}
		if err := json.Unmarshal([]byte(frames[1].Data), &event); err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(event.Row.Artifact.Tags); got != want {
			t.Errorf("style %q: tags = %s, want %s", style, got, want)
		}
		if got := strings.Contains(sent, "# STYLE OF CHAT"); got != (style != "") {
			t.Errorf("style %q: instruction sent = %v", style, got)
		}
	}
}
