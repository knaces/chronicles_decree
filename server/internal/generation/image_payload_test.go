package generation

import (
	"encoding/json"
	"fmt"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestSubmitImagePayloadTrailingData(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	chatID := env.newChat("trailing-payload")
	owner := chatOwner(chatID)
	err := env.submitErr(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"p"} {"x":1}`),
		IdempotencyKey: "trailing-1",
	})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("trailing payload err = %v, want validation", err)
	}
	ae, _ := apperr.From(err)
	if ae.Details["detail"] != "unexpected trailing data" {
		t.Fatalf("trailing payload detail = %v, want unexpected trailing data", ae.Details["detail"])
	}
	if n := chatActionCount(t, env, chatID); n != 0 {
		t.Fatalf("chat_action rows after trailing payload = %d, want 0", n)
	}
}

func TestSubmitValidatesRegenerateOverrides(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	chatID := env.newChat("regen-overrides")
	owner := chatOwner(chatID)
	for i, raw := range []string{
		`{"image_id":"img1","overrides":{"bogus":1}}`,
		`{"image_id":"img1","overrides":{"width":-1}}`,
		`{"image_id":"img1","overrides":{"width":null}}`,
	} {
		err := env.submitErr(SubmitRequest{
			Owner:          owner,
			Type:           "image.regenerate",
			Payload:        json.RawMessage(raw),
			IdempotencyKey: fmt.Sprintf("regen-bad-%d", i),
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("regenerate override %d err = %v, want validation", i, err)
		}
	}
	if n := chatActionCount(t, env, chatID); n != 0 {
		t.Fatalf("chat_action rows after invalid regenerate overrides = %d, want 0", n)
	}
}
