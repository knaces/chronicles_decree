package httpapi_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/usage"
)

// Lore has no chat, so what a manual compression cost is listed on its own.
func TestCompressionPreviewWithAChatModelIsInUsage(t *testing.T) {
	const short = "The gate of Hollowmere opens only for the silver key."
	var sent string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sent = string(body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"resp-1","model":"cheap-model","choices":[{"message":{"role":"assistant","content":"`+short+
			`"},"finish_reason":"stop"}],"usage":{"prompt_tokens":90,"completion_tokens":12,"total_tokens":102}}`)
	}))
	defer upstream.Close()

	h := newHarness(t, harnessOptions{compression: true})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name: "Cheap", Protocol: "openai", BaseURL: upstream.URL, EndpointMode: "api", AuthMode: "bearer",
	})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name: "cheap", Type: "chat", APIID: apiRow.ID, Model: "cheap-model", ContextSize: 8192,
	})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{
		"compression.engines":           []any{map[string]any{"id": "llm", "enabled": true}},
		"compression.llm.connection_id": conn.ID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	resp := h.jsonReq(t, client, http.MethodPost, "/compression/preview", map[string]any{
		"text": "The old gate of Hollowmere, which is really very old indeed, opens only for the silver key.",
	})
	resp.expect(t, http.StatusOK)
	var out httpapi.CompressionPreviewResponse
	resp.decode(t, &out)
	if out.Text != short || out.Model != "cheap-model" || !strings.Contains(sent, "which is really very old") {
		t.Fatalf("preview = %+v, sent %s", out, sent)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/usage", nil)
	resp.expect(t, http.StatusOK)
	var summary httpapi.UsageSummaryResponse
	resp.decode(t, &summary)
	if len(summary.Chats) != 0 || summary.Other.Calls != 1 || summary.Totals.PromptTokens != 90 {
		t.Fatalf("summary = %+v", summary)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/usage/other", nil)
	resp.expect(t, http.StatusOK)
	var overview usage.UsageOverview
	resp.decode(t, &overview)
	if len(overview.Calls) != 1 || overview.Calls[0].Purpose != "compression" || overview.Calls[0].ResponseID != "resp-1" {
		t.Fatalf("overview = %+v", overview)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/usage/other/"+overview.Calls[0].ID, nil)
	resp.expect(t, http.StatusOK)
	var detail usage.UsageDetail
	resp.decode(t, &detail)
	if !strings.Contains(string(detail.Request), "Hollowmere") {
		t.Fatalf("detail = %+v", detail)
	}
}
