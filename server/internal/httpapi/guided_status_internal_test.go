package httpapi

import (
	"net/http"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestGuidedInvalidStatusMapping(t *testing.T) {
	if got := statusForCode(apperr.CodeGuidedInvalid); got != http.StatusUnprocessableEntity {
		t.Fatalf("statusForCode(guided_invalid) = %d, want 422", got)
	}
	err := apperr.New(apperr.CodeGuidedInvalid, "guided output is invalid", map[string]any{
		"raw_tail":         `{"greetings": [`,
		"finish_reason":    "length",
		"response_id":      "resp-1",
		"truncation_cause": "output_cap",
	})
	status, ae := classify(err)
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("classify status = %d, want 422", status)
	}
	if ae.Code != apperr.CodeGuidedInvalid || ae.Details["raw_tail"] != `{"greetings": [` ||
		ae.Details["finish_reason"] != "length" || ae.Details["response_id"] != "resp-1" {
		t.Fatalf("classified error = %+v", ae)
	}
}
