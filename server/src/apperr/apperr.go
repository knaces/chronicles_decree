// Package apperr carries cross-cutting error sentinels so the HTTP
// layer can map domain failures to status codes without guessing.
//
// Convention: domain packages wrap caller-input failures with
// apperr.ErrValidation (HTTP 400). Resource-missing errors keep using
// storage.ErrNotFound (HTTP 404) and reference conflicts
// storage.ErrInUse (HTTP 409). Queue and duplicate-work rejections use
// ErrQueueFull (HTTP 429) and ErrBusy (HTTP 409) so the transport never
// needs a concrete type from a manager package.
package apperr

import "errors"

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
)
