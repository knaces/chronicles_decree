// Package apperr carries cross-cutting error sentinels so the HTTP
// layer can map domain failures to status codes without guessing.
//
// Convention: domain packages wrap caller-input failures with
// apperr.ErrValidation (HTTP 400). Resource-missing errors keep using
// storage.ErrNotFound (HTTP 404) and reference conflicts
// storage.ErrInUse (HTTP 409).
package apperr

import "errors"

// ErrValidation marks caller input errors (HTTP 400).
var ErrValidation = errors.New("validation failed")
