package httpapi_test

import (
	"context"
	"net/http"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

func TestCompressionClaimWriteReleaseHTTP(t *testing.T) {
	h := newHarness(t, harnessOptions{compression: true})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	ctx := context.Background()

	sp, release, err := h.spaces.BeginUse(ctx, sess.Account.ID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{"compression": map[string]any{
		"keep_turns": 0,
		"min_chars":  1,
		"engines": []any{
			map[string]any{"id": "browser", "enabled": true},
			map[string]any{"id": "server", "enabled": false},
		},
	}}, nil); err != nil {
		t.Fatalf("Profile.Patch: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Browser HTTP"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	pos := int64(10)
	row, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{
		Role: "assistant", Text: "browser http claim row with enough text to compress", Position: &pos,
	})
	if err != nil {
		t.Fatalf("AppendRow: %v", err)
	}

	// Blank session is a validation error.
	resp := h.jsonReq(t, client, http.MethodPost, "/compression/claim", map[string]any{"session_id": " "})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank claim code = %q, want validation", e.Code)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/compression/claim", map[string]any{"session_id": "sess-http"})
	resp.expect(t, http.StatusOK)
	var claim struct {
		Enabled  bool `json:"enabled"`
		Settings struct {
			Rate     float64  `json:"rate"`
			Model    string   `json:"model"`
			Quantize string   `json:"quantize"`
			Force    []string `json:"force_tokens"`
			Drop     bool     `json:"drop_consecutive"`
		} `json:"settings"`
		Claims []struct {
			ChatID     string `json:"chat_id"`
			TurnID     string `json:"turn_id"`
			Text       string `json:"text"`
			LeaseToken string `json:"lease_token"`
			ExpiresAt  int64  `json:"expires_at"`
		} `json:"claims"`
	}
	resp.decode(t, &claim)
	if !claim.Enabled || len(claim.Claims) != 1 {
		t.Fatalf("claim = %+v, want enabled with one claim", claim)
	}
	if claim.Settings.Rate != 0.65 || claim.Settings.Model != "auto" || !claim.Settings.Drop {
		t.Fatalf("claim settings = %+v", claim.Settings)
	}
	got := claim.Claims[0]
	if got.ChatID != created.ID || got.TurnID != row.ID || got.Text != row.Text || got.LeaseToken == "" || got.ExpiresAt == 0 {
		t.Fatalf("claim entry = %+v", got)
	}

	writeBody := map[string]any{
		"chat_id": created.ID, "turn_id": row.ID, "source": row.Text,
		"text": "browser compressed http", "lease_token": "wrong-token", "model": "browser-http",
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/compression/write", writeBody)
	resp.expect(t, http.StatusOK)
	var writeResp struct {
		Written bool `json:"written"`
	}
	resp.decode(t, &writeResp)
	if writeResp.Written {
		t.Fatalf("wrong-token write = %+v, want CAS no-op written=false", writeResp)
	}

	writeBody["turn_id"] = "missing-turn"
	resp = h.jsonReq(t, client, http.MethodPost, "/compression/write", writeBody)
	resp.expect(t, http.StatusNotFound)

	writeBody["turn_id"] = row.ID
	writeBody["lease_token"] = got.LeaseToken
	resp = h.jsonReq(t, client, http.MethodPost, "/compression/write", writeBody)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &writeResp)
	if !writeResp.Written {
		t.Fatalf("valid write = %+v, want written=true", writeResp)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/compression/release", map[string]any{
		"chat_id": " ", "turn_id": row.ID, "lease_token": got.LeaseToken,
	})
	resp.expect(t, http.StatusBadRequest)

	resp = h.jsonReq(t, client, http.MethodPost, "/compression/release", map[string]any{
		"chat_id": created.ID, "turn_id": row.ID, "lease_token": got.LeaseToken,
	})
	resp.expect(t, http.StatusNoContent)

	var leaseCount int
	err = sp.Chat.ReadTx(ctx, created.ID, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM compression_lease WHERE turn_id = ?`, row.ID).Scan(&leaseCount)
	})
	if err != nil {
		t.Fatalf("read lease count: %v", err)
	}
	if leaseCount != 0 {
		t.Fatalf("lease count after release = %d, want 0", leaseCount)
	}
}
