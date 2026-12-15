package apperr

// ConflictError reports a rejected conditional write. Entity names the stale
// resource ("api", "universe", "quick reply", ...) and Current is the freshly
// read DTO the 409 body returns as `current`, so the client can adopt the
// stored row (including its new token) without a second request.
//
// It unwraps to ErrConflict, so existing classification keeps working; the
// HTTP layer matches the concrete type first to emit the richer body.
type ConflictError struct {
	Entity  string
	Current any
}

// Error is the 409 message: "<entity> updated elsewhere".
func (e *ConflictError) Error() string { return e.Entity + " updated elsewhere" }

// Unwrap maps the typed error onto the shared conflict class.
func (e *ConflictError) Unwrap() error { return ErrConflict }
