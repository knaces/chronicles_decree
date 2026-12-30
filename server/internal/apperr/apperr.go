// Package apperr defines the typed application error shared by managers and
// the HTTP edge. It carries no HTTP dependency; httpapi maps codes to statuses
// and flattens Details into the JSON error envelope.
package apperr

import (
	"errors"
	"strings"
)

// Code is a stable, cross-client error code string.
type Code string

const (
	CodeValidation          Code = "validation"
	CodeNotConfigured       Code = "not_configured"
	CodeGenerateRequired    Code = "generate_required"
	CodeUnauthorized        Code = "unauthorized"
	CodeForbidden           Code = "forbidden"
	CodeStepUpRequired      Code = "step_up_required"
	CodeNotFound            Code = "not_found"
	CodeJobLost             Code = "job_lost"
	CodeConflict            Code = "conflict"
	CodeBusy                Code = "busy"
	CodeIdempotencyConflict Code = "idempotency_conflict"
	CodeUIStateConflict     Code = "ui_state_conflict"
	CodeUIStateTooLarge     Code = "ui_state_too_large"
	CodeExtensionTooLarge   Code = "extension_too_large"
	CodeMediaLimit          Code = "media_limit"
	CodeQueueFull           Code = "queue_full"
	CodeThrottled           Code = "throttled"
	CodeGuidedInvalid       Code = "guided_invalid"
	CodeUpstream            Code = "upstream"
	CodeChatUnreadable      Code = "chat_unreadable"
	CodeInternal            Code = "internal"
)

// Error is a typed application error. Details are flattened into the JSON
// error envelope by httpapi (for example "current" on a conflict).
type Error struct {
	Code    Code
	Message string
	Details map[string]any
	Cause   error
}

// Error implements error.
func (e *Error) Error() string {
	if e == nil {
		return "<nil>"
	}
	var b strings.Builder
	b.WriteString(string(e.Code))
	if e.Message != "" {
		b.WriteString(": ")
		b.WriteString(e.Message)
	}
	if e.Cause != nil {
		b.WriteString(": ")
		b.WriteString(e.Cause.Error())
	}
	return b.String()
}

// Unwrap exposes the wrapped cause to errors.Is/errors.As.
func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// New builds an error with an explicit code, message, and details map.
func New(code Code, msg string, details map[string]any) *Error {
	e := &Error{Code: code, Message: msg}
	if len(details) > 0 {
		e.Details = make(map[string]any, len(details))
		for k, v := range details {
			e.Details[k] = v
		}
	}
	return e
}

// Validation reports bad input; detail, when non-empty, is the specific
// offending field or reason.
func Validation(msg, detail string) *Error {
	e := &Error{Code: CodeValidation, Message: msg}
	if detail != "" {
		e.Details = map[string]any{"detail": detail}
	}
	return e
}

// NotFound reports a missing resource.
func NotFound(msg string) *Error {
	return &Error{Code: CodeNotFound, Message: msg}
}

// Conflict reports a stale revision or state conflict; current is returned as
// conflict detail when non-nil.
func Conflict(msg string, current any) *Error {
	e := &Error{Code: CodeConflict, Message: msg}
	if current != nil {
		e.Details = map[string]any{"current": current}
	}
	return e
}

// Unauthorized reports a missing, invalid, or expired credential.
func Unauthorized(msg string) *Error {
	return &Error{Code: CodeUnauthorized, Message: msg}
}

// Forbidden reports an authenticated but disallowed action.
func Forbidden(msg string) *Error {
	return &Error{Code: CodeForbidden, Message: msg}
}

// StepUpRequired reports that password step-up is needed before proceeding.
func StepUpRequired(msg string) *Error {
	return &Error{Code: CodeStepUpRequired, Message: msg}
}

// Throttled reports a rate-limited action with its retry delay in seconds.
func Throttled(msg string, retryAfterSeconds int) *Error {
	return &Error{
		Code:    CodeThrottled,
		Message: msg,
		Details: map[string]any{"retry_after": retryAfterSeconds},
	}
}

// Busy reports a resource currently in use or closing.
func Busy(msg string) *Error {
	return &Error{Code: CodeBusy, Message: msg}
}

// NotConfigured reports that a required setting or component is missing.
func NotConfigured(msg string) *Error {
	return &Error{Code: CodeNotConfigured, Message: msg}
}

// Internal wraps an unexpected failure without leaking its text to clients.
func Internal(cause error) *Error {
	return &Error{Code: CodeInternal, Message: "internal error", Cause: cause}
}

// From extracts the first *Error in err's chain.
func From(err error) (*Error, bool) {
	if err == nil {
		return nil, false
	}
	var e *Error
	if errors.As(err, &e) {
		return e, true
	}
	return nil, false
}

// Is reports whether err is (or wraps) an *Error with the given code.
func Is(err error, code Code) bool {
	e, ok := From(err)
	return ok && e.Code == code
}
