package apperr

import (
	"errors"
	"fmt"
	"testing"
)

func TestConstructors(t *testing.T) {
	tests := []struct {
		name string
		err  *Error
		code Code
	}{
		{"validation", Validation("bad password", "password"), CodeValidation},
		{"not_found", NotFound("missing"), CodeNotFound},
		{"conflict", Conflict("stale", map[string]any{"revision": int64(2)}), CodeConflict},
		{"unauthorized", Unauthorized("login required"), CodeUnauthorized},
		{"forbidden", Forbidden("origin mismatch"), CodeForbidden},
		{"step_up_required", StepUpRequired("confirm password"), CodeStepUpRequired},
		{"throttled", Throttled("too many attempts", 30), CodeThrottled},
		{"busy", Busy("space in use"), CodeBusy},
		{"not_configured", NotConfigured("listen missing"), CodeNotConfigured},
		{"internal", Internal(errors.New("db down")), CodeInternal},
		{"new", New(CodeQueueFull, "full", map[string]any{"limit": 3}), CodeQueueFull},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.err.Code != tt.code {
				t.Fatalf("code = %q, want %q", tt.err.Code, tt.code)
			}
			if got := tt.err.Error(); got == "" {
				t.Fatal("empty Error() string")
			}
		})
	}
}

func TestDetails(t *testing.T) {
	if got := Validation("bad email", "email").Details["detail"]; got != "email" {
		t.Fatalf("validation detail = %v", got)
	}
	if got := Validation("bad", "").Details; got != nil {
		t.Fatalf("empty validation detail should omit details, got %v", got)
	}
	cur := map[string]any{"revision": int64(4)}
	if got := Conflict("stale", cur).Details["current"]; got == nil {
		t.Fatal("conflict missing current")
	}
	if got := Conflict("stale", nil).Details; got != nil {
		t.Fatalf("nil current should omit details, got %v", got)
	}
	if got := Throttled("slow down", 12).Details["retry_after"]; got != 12 {
		t.Fatalf("retry_after = %v, want 12", got)
	}
}

func TestFromAndIs(t *testing.T) {
	base := NotFound("chat missing")
	wrapped := fmt.Errorf("load chat: %w", base)
	if e, ok := From(wrapped); !ok || e != base {
		t.Fatalf("From(wrapped) = %v, %v", e, ok)
	}
	if _, ok := From(errors.New("plain")); ok {
		t.Fatal("From(plain) should be false")
	}
	if _, ok := From(nil); ok {
		t.Fatal("From(nil) should be false")
	}
	if !Is(wrapped, CodeNotFound) {
		t.Fatal("Is should match wrapped code")
	}
	if Is(wrapped, CodeConflict) {
		t.Fatal("Is matched wrong code")
	}
	if Is(nil, CodeInternal) {
		t.Fatal("Is(nil) should be false")
	}
	if Is(errors.New("plain"), CodeInternal) {
		t.Fatal("Is(plain) should be false")
	}
}

func TestCauseAndUnwrap(t *testing.T) {
	cause := errors.New("boom")
	err := Internal(cause)
	if !errors.Is(err, cause) {
		t.Fatal("errors.Is should reach cause")
	}
	if err.Unwrap() != cause {
		t.Fatal("Unwrap should return cause")
	}
	if got := err.Error(); got != "internal: internal error: boom" {
		t.Fatalf("Error() = %q", got)
	}
	var nilErr *Error
	if nilErr.Unwrap() != nil || nilErr.Error() == "" {
		t.Fatal("nil *Error helpers must not panic")
	}
}

func TestNewDoesNotAliasDetails(t *testing.T) {
	src := map[string]any{"k": 1}
	err := New(CodeConflict, "msg", src)
	src["k"] = 2
	if err.Details["k"] != 1 {
		t.Fatalf("New aliased caller details: %v", err.Details["k"])
	}
}
