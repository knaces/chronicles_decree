// Package apperr carries cross-cutting error sentinels and stable machine
// codes so the HTTP layer (and the UI) can classify failures without
// guessing from message text.
//
// Convention: domain packages wrap caller-input failures with
// apperr.ErrValidation (HTTP 400). Resource-missing errors keep using
// storage.ErrNotFound (HTTP 404) and reference conflicts
// storage.ErrInUse (HTTP 409). Queue and duplicate-work rejections use
// ErrQueueFull (HTTP 429) and ErrBusy (HTTP 409). Precondition failures the
// user fixes in settings (missing connection, unresolvable secret, missing
// image target) use ErrNotConfigured. Provider-side failures use ErrUpstream
// (HTTP 502).
package apperr

import (
	"context"
	"errors"

	"chronicles-decree/server/src/storage"
)

var (
	// ErrValidation marks caller input errors (HTTP 400).
	ErrValidation = errors.New("validation failed")
	// ErrQueueFull marks a rejected submission because a generation
	// queue is full (HTTP 429).
	ErrQueueFull = errors.New("generation queue is full")
	// ErrBusy marks duplicate in-flight work for the same target
	// (HTTP 409).
	ErrBusy = errors.New("generation already in progress")
	// ErrConflict marks a rejected write because a conflicting resource
	// exists and the operation cannot resolve it automatically
	// (HTTP 409).
	ErrConflict = errors.New("conflict")
	// ErrJobNotFound marks an unknown generation job (HTTP 404).
	ErrJobNotFound = errors.New("generation job not found")
	// ErrNotConfigured marks a missing precondition the user must fix in
	// settings: no chat connection, a deleted/unresolvable connection, a
	// missing secret, or no image target. The UI routes it to the
	// connection guide (D-037). It maps to HTTP 400 with code
	// "not_configured".
	ErrNotConfigured = errors.New("not configured")
	// ErrUpstream marks a provider failure that is neither the caller's
	// fault nor a bug in this server: an error object inside a stream, a
	// 200 body that is not the expected wire format, or an empty generated
	// reply. It maps to HTTP 502 with code "upstream".
	ErrUpstream = errors.New("provider failure")
	// ErrGenerateRequired marks a continue request against a user-row tail:
	// the caller must run generate (a new reply) instead. It maps to HTTP 400
	// with code "generate_required".
	ErrGenerateRequired = errors.New("generate required: the newest turn is a user prompt")
)

// Stable machine-readable codes. These are API surface: the UI branches on
// them and they must not be renamed without a client change.
const (
	CodeValidation    = "validation"
	CodeNotFound      = "not_found"
	CodeInUse         = "in_use"
	CodeBusy          = "busy"
	CodeQueueFull     = "queue_full"
	CodeJobNotFound   = "job_not_found"
	CodeNotConfigured = "not_configured"
	CodeUpstream      = "upstream"
	CodeConflict      = "conflict"
	CodeUnauthorized  = "unauthorized"
	CodeForbidden     = "forbidden"
	CodeRateLimited   = "rate_limited"
	CodeTimeout       = "timeout"
	CodeInternal      = "internal"
	// CodeGenerateRequired tells the client that continue is not valid on a
	// user-row tail; the generate action is the valid continuation.
	CodeGenerateRequired = "generate_required"
)

// Code classifies an error using the sentinels this package owns. Errors
// from storage/universe/bundle are classified by the HTTP layer, which knows
// those packages; everything unrecognized is internal.
func Code(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return CodeTimeout
	case errors.Is(err, ErrUpstream):
		return CodeUpstream
	case errors.Is(err, ErrGenerateRequired):
		return CodeGenerateRequired
	case errors.Is(err, ErrNotConfigured):
		return CodeNotConfigured
	case errors.Is(err, ErrValidation):
		return CodeValidation
	case errors.Is(err, storage.ErrChatNotFound), errors.Is(err, storage.ErrNotFound):
		return CodeNotFound
	case errors.Is(err, storage.ErrInUse):
		return CodeInUse
	case errors.Is(err, ErrQueueFull):
		return CodeQueueFull
	case errors.Is(err, ErrBusy):
		return CodeBusy
	case errors.Is(err, ErrJobNotFound):
		return CodeJobNotFound
	case errors.Is(err, ErrConflict):
		return CodeConflict
	default:
		return CodeInternal
	}
}
