package apperr_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// TestCode pins the sentinel→machine-code table the UI branches on.
func TestCode(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want string
	}{
		{"nil", nil, ""},
		{"validation", apperr.ErrValidation, apperr.CodeValidation},
		{"wrapped validation", errors.Join(errors.New("ctx"), apperr.ErrValidation), apperr.CodeValidation},
		{"not configured", apperr.ErrNotConfigured, apperr.CodeNotConfigured},
		{"upstream", apperr.ErrUpstream, apperr.CodeUpstream},
		{"wrapped upstream", fmt.Errorf("%w: provider stream error: boom", apperr.ErrUpstream), apperr.CodeUpstream},
		{"queue full", apperr.ErrQueueFull, apperr.CodeQueueFull},
		{"busy", apperr.ErrBusy, apperr.CodeBusy},
		{"conflict", apperr.ErrConflict, apperr.CodeConflict},
		{"job not found", apperr.ErrJobNotFound, apperr.CodeJobNotFound},
		{"storage not found", storage.ErrNotFound, apperr.CodeNotFound},
		{"chat not found", storage.ErrChatNotFound, apperr.CodeNotFound},
		{"in use", storage.ErrInUse, apperr.CodeInUse},
		{"cancelled", context.Canceled, apperr.CodeTimeout},
		{"deadline", context.DeadlineExceeded, apperr.CodeTimeout},
		{"unknown", errors.New("boom"), apperr.CodeInternal},
	}
	for _, tc := range cases {
		if got := apperr.Code(tc.err); got != tc.want {
			t.Errorf("%s: code = %q, want %q", tc.name, got, tc.want)
		}
	}
}

// TestSentinelDistinctness pins that the new sentinel does not collapse into
// validation: the UI must be able to tell "fix your connection" apart.
func TestSentinelDistinctness(t *testing.T) {
	err := errors.Join(apperr.ErrNotConfigured, errors.New("chat has no connection configured"))
	if errors.Is(err, apperr.ErrValidation) {
		t.Fatal("not_configured must not satisfy errors.Is(ErrValidation)")
	}
	if apperr.Code(err) != apperr.CodeNotConfigured {
		t.Fatalf("code = %q", apperr.Code(err))
	}
}
