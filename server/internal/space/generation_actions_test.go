package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

func patchSpaceProfile(t *testing.T, sp *Space, patch map[string]any, clear []string) {
	t.Helper()
	ctx := context.Background()
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, patch, clear); err != nil {
		t.Fatalf("Profile.Patch: %v", err)
	}
}

func countSpaceOwnerActions(t *testing.T, sp *Space, where string, args ...any) int {
	t.Helper()
	ctx := context.Background()
	var n int
	err := sp.DB.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM owner_action `+where, args...).Scan(&n)
	})
	if err != nil {
		t.Fatalf("count owner_action: %v", err)
	}
	return n
}

func TestSpaceActionValidationReplayAndFutureKind(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	ctx := context.Background()
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "guided-chat", 8192)
	patchSpaceProfile(t, sp, map[string]any{
		"guided.connection_id":                      conn.ID,
		"generation.adaptive.max_attempts":          1,
		"generation.adaptive.initial_cooldown_secs": 0,
		"generation.adaptive.max_retry_wait_secs":   0,
	}, nil)

	guidedOwner := generation.Owner{Kind: generation.OwnerGuided}
	// Malformed Idempotency-Key is rejected before card payload validation.
	_, err := sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          guidedOwner,
		Type:           "card",
		Payload:        json.RawMessage(`{"kind":"universe","brief":"x","extra":1}`),
		IdempotencyKey: "   ",
	})
	if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(strings.ToLower(err.Error()), "idempotency key") {
		t.Fatalf("malformed key + invalid card err = %v, want idempotency key validation first", err)
	}
	// Invalid card is rejected at admission validation before any action row.
	_, err = sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          guidedOwner,
		Type:           "card",
		Payload:        json.RawMessage(`{"kind":"universe","brief":"x","extra":1}`),
		IdempotencyKey: "card-invalid-1",
	})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid card err = %v, want validation", err)
	}
	if n := countSpaceOwnerActions(t, sp, ``); n != 0 {
		t.Fatalf("invalid card left %d owner_action rows", n)
	}

	// Valid card is accepted and durable.
	validReq := generation.SubmitRequest{
		Owner:          guidedOwner,
		Type:           "card",
		Payload:        json.RawMessage(`{"kind":"universe","brief":"A heist"}`),
		IdempotencyKey: "card-ok-1",
	}
	first, err := sp.Generation.Submit(ctx, validReq)
	if err != nil {
		t.Fatalf("valid card submit: %v", err)
	}
	if first.Replay || first.Action.ID == "" {
		t.Fatalf("valid card result = %+v", first)
	}
	if n := countSpaceOwnerActions(t, sp, ``); n != 1 {
		t.Fatalf("owner_action rows after valid card = %d, want 1", n)
	}

	// Replay of a previously accepted card succeeds even when the profile
	// connection is now missing/invalid; validation is skipped on replay.
	patchSpaceProfile(t, sp, nil, []string{"guided.connection_id"})
	replay, err := sp.Generation.Submit(ctx, validReq)
	if err != nil {
		t.Fatalf("replay after connection cleared: %v", err)
	}
	if !replay.Replay || replay.Action.ID != first.Action.ID {
		t.Fatalf("replay = %+v, want same action %s", replay, first.Action.ID)
	}
	if n := countSpaceOwnerActions(t, sp, ``); n != 1 {
		t.Fatalf("owner_action rows after replay = %d, want 1", n)
	}
	// A fresh key still runs admission validation and reports not_configured.
	_, err = sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          guidedOwner,
		Type:           "card",
		Payload:        json.RawMessage(`{"kind":"universe","brief":"A heist"}`),
		IdempotencyKey: "card-missing-conn",
	})
	if !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("new card without connection err = %v, want not_configured", err)
	}

	// Wait for the first valid card job to reach a terminal state so the guided
	// target lock is free before submitting another guided action.
	deadline := time.Now().Add(3 * time.Second)
	for {
		act, gerr := sp.Generation.GetAction(ctx, guidedOwner, first.Action.ID)
		if gerr == nil && (act.State == "done" || act.State == "error" || act.State == "cancelled") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("first guided action did not terminalize: state=%q err=%v", act.State, gerr)
		}
		time.Sleep(5 * time.Millisecond)
	}

	// A future registered kind works through generation admission validation.
	patchSpaceProfile(t, sp, map[string]any{"guided.connection_id": conn.ID}, nil)
	if err := sp.Guided.Registry().Register(guided.KindSpec{
		Kind:            "timeline",
		Label:           "Lorebook",
		ShippedTemplate: "{{SCHEMA}}\n{{BRIEF}}",
		ShippedSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{"name": map[string]any{"type": "string"}},
			"required":   []any{"name"},
		},
	}); err != nil {
		t.Fatalf("Register future kind: %v", err)
	}
	future, err := sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          guidedOwner,
		Type:           "card",
		Payload:        json.RawMessage(`{"kind":"timeline","brief":"A book"}`),
		IdempotencyKey: "future-kind-1",
	})
	if err != nil {
		t.Fatalf("future registered kind submit: %v", err)
	}
	if future.Action.ID == "" || future.Action.Type != "card" {
		t.Fatalf("future kind action = %+v", future.Action)
	}
}

func TestSpaceGuidedProfileValidatorFutureKindAllowedInputs(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	ctx := context.Background()
	if err := sp.Guided.Registry().Register(guided.KindSpec{
		Kind:            "timeline",
		Label:           "Lorebook",
		AllowedInputs:   []string{"TONE"},
		ShippedTemplate: "{{TONE}} {{SCHEMA}} {{BRIEF}}",
		ShippedSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{"name": map[string]any{"type": "string"}},
			"required":   []any{"name"},
		},
	}); err != nil {
		t.Fatalf("Register future kind: %v", err)
	}
	validator := guidedProfileValidator(func() *guided.Manager { return sp.Guided })
	values := map[string]any{
		"guided": map[string]any{
			"timeline": map[string]any{
				"template": "{{TONE}} {{IF CONTEXT}}{{CONTEXT}}{{END}} {{SCHEMA}} {{BRIEF}}",
				"schema":   `{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}`,
			},
		},
	}
	if err := validator(ctx, values); err != nil {
		t.Fatalf("future kind profile override with AllowedInputs rejected: %v", err)
	}
	values["guided"].(map[string]any)["timeline"].(map[string]any)["template"] = "{{NOPE}} {{SCHEMA}} {{BRIEF}}"
	if err := validator(ctx, values); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("future kind unresolved template err = %v, want validation", err)
	}
}

func TestSpaceOwnerActionCleanupEntityDeleteAndProfileReset(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	ctx := context.Background()

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Hero"})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "World",
		Data: universe.CardData{Regex: json.RawMessage(`{}`)},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	if _, err := sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          generation.Owner{Kind: generation.OwnerCharacter, ID: sheet.ID},
		Type:           "cancel",
		Payload:        json.RawMessage(`{}`),
		IdempotencyKey: "char-cancel-1",
	}); err != nil {
		t.Fatalf("character cancel submit: %v", err)
	}
	if _, err := sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          generation.Owner{Kind: generation.OwnerGuided},
		Type:           "cancel",
		Payload:        json.RawMessage(`{}`),
		IdempotencyKey: "guided-cancel-1",
	}); err != nil {
		t.Fatalf("guided cancel submit: %v", err)
	}
	if err := sp.DB.Write(ctx, func(tx storage.Tx) error {
		now := sp.clock().UnixMilli()
		_, err := tx.Exec(ctx,
			`INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, payload_json, state, seq, job_id, outcome_json, created_at, updated_at, terminal_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			"act-uni-space", "universe", card.ID, "uni-key", "hash", "cancel", `{}`, "done", 1, "", "{}", now, now, now, 1)
		return err
	}); err != nil {
		t.Fatalf("insert universe owner_action: %v", err)
	}
	if n := countSpaceOwnerActions(t, sp, `WHERE owner_kind = ? AND owner_id = ?`, "character", sheet.ID); n != 1 {
		t.Fatalf("character owner_action count = %d, want 1", n)
	}
	if n := countSpaceOwnerActions(t, sp, `WHERE owner_kind = ? AND owner_id = ?`, "universe", card.ID); n != 1 {
		t.Fatalf("universe owner_action count = %d, want 1", n)
	}
	if n := countSpaceOwnerActions(t, sp, `WHERE owner_kind = ?`, "guided"); n != 1 {
		t.Fatalf("guided owner_action count = %d, want 1", n)
	}

	if err := sp.Characters.Delete(ctx, sheet.ID, sheet.Revision); err != nil {
		t.Fatalf("Characters.Delete: %v", err)
	}
	if n := countSpaceOwnerActions(t, sp, `WHERE owner_kind = ? AND owner_id = ?`, "character", sheet.ID); n != 0 {
		t.Fatalf("character owner_action rows after delete = %d, want 0", n)
	}
	if err := sp.Universes.Delete(ctx, card.ID, card.Revision); err != nil {
		t.Fatalf("Universes.Delete: %v", err)
	}
	if n := countSpaceOwnerActions(t, sp, `WHERE owner_kind = ? AND owner_id = ?`, "universe", card.ID); n != 0 {
		t.Fatalf("universe owner_action rows after delete = %d, want 0", n)
	}

	// Profile reset clears every owner_action row (guided remains here).
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{}); err != nil {
		t.Fatalf("Seeds.ResetProfile: %v", err)
	}
	if n := countSpaceOwnerActions(t, sp, ``); n != 0 {
		t.Fatalf("owner_action rows after profile reset = %d, want 0", n)
	}
}

func TestSpaceAdmissionHintWiring(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	ctx := context.Background()
	imageConn := seedInternalImageConnection(t, sp)
	apiID := seedProviderAPIInternal(t, sp)
	chatConn := createConnectionInternal(t, sp, apiID, "chat-guided", 8192)
	patchSpaceProfile(t, sp, map[string]any{"guided.connection_id": chatConn.ID}, nil)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Hint Chat"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	settings := imageSettingsProvider{profile: sp.Profile, defs: sp.defs, chat: sp.Chat, universes: sp.Universes}
	hintFn := composeAdmissionHint(sp.Providers, settings, nil, nil, func() *guided.Manager { return sp.Guided })

	imageHint, err := hintFn(ctx, generation.AdmissionHintRequest{
		Owner:      generation.Owner{Kind: generation.OwnerChat, ID: created.ID},
		Kind:       generation.KindImage,
		ActionType: "image",
		Payload:    map[string]any{"mode": "raw", "prompt": "cat"},
	})
	if err != nil {
		t.Fatalf("image admission hint: %v", err)
	}
	if imageHint.ConnBucket != imageConn.ID || imageHint.PoolKey == "" || imageHint.MaxConcurrency < 1 {
		t.Fatalf("image admission hint = %+v, want conn %s", imageHint, imageConn.ID)
	}
	entityHint, err := hintFn(ctx, generation.AdmissionHintRequest{
		Owner:      generation.Owner{Kind: generation.OwnerCharacter, ID: "char1"},
		Kind:       generation.KindEntityImage,
		ActionType: "image.generate",
		Payload:    map[string]any{"prompt": "cat"},
	})
	if err != nil {
		t.Fatalf("entity image admission hint: %v", err)
	}
	if entityHint.ConnBucket != imageConn.ID || entityHint.PoolKey == "" {
		t.Fatalf("entity image admission hint = %+v, want conn %s", entityHint, imageConn.ID)
	}
	guidedHint, err := hintFn(ctx, generation.AdmissionHintRequest{
		Owner:      generation.Owner{Kind: generation.OwnerGuided},
		Kind:       generation.KindGuided,
		ActionType: "card",
		Payload:    map[string]any{"kind": "universe", "brief": "x"},
	})
	if err != nil {
		t.Fatalf("guided admission hint: %v", err)
	}
	if guidedHint.ConnBucket != chatConn.ID || guidedHint.PoolKey == "" || guidedHint.MaxConcurrency < 1 {
		t.Fatalf("guided admission hint = %+v, want conn %s", guidedHint, chatConn.ID)
	}
	// Action connection override wins over effective settings.
	apiID2 := seedProviderAPIInternal(t, sp)
	otherImage, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name: "other-image-conn", Type: "image", APIID: apiID2, Model: "img-2", ContextSize: 4096, MaxConcurrency: 2,
	})
	if err != nil {
		t.Fatalf("CreateConnection other image: %v", err)
	}
	overrideHint, err := hintFn(ctx, generation.AdmissionHintRequest{
		Owner:      generation.Owner{Kind: generation.OwnerChat, ID: created.ID},
		Kind:       generation.KindImage,
		ActionType: "image",
		Payload:    map[string]any{"mode": "raw", "prompt": "cat", "connection_id": otherImage.ID},
	})
	if err != nil {
		t.Fatalf("override image admission hint: %v", err)
	}
	if overrideHint.ConnBucket != otherImage.ID {
		t.Fatalf("override admission hint = %+v, want conn %s", overrideHint, otherImage.ID)
	}
}
