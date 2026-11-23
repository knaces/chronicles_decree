package httpapi

import (
	"context"
	"net/http"
)

// route is the shared shape of JSON write routes: decode the body, call fn,
// map a domain error through writeError, then write the result. status 204
// writes an empty body. Path/query inputs are parsed before the call (path
// parsing writes its own 400), so fn only sees a validated body.
//
// Hand-written handlers are the deliberate exceptions: SSE/job attach
// (reply_routes.go's streamJob plus startJob/finishJob), non-JSON bodies
// (uploads, raw image bytes, multipart), provider diagnostics
// (guided_routes.go), the auth/account/admin surface (cookies, redirects, setup
// guards), bodies whose status or error shape is per-case (character import,
// universe copy, entity Imagine, the bundle format check), and the
// optional-body draft commit.
func route[TReq any](w http.ResponseWriter, r *http.Request, status int, fn func(context.Context, TReq) (any, error)) {
	var req TReq
	if !decodeBody(w, r, &req) {
		return
	}
	out, err := fn(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	if status == http.StatusNoContent {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, status, out)
}

// handleErr maps one operation error and reports whether the handler must
// stop. It is the no-body counterpart of route.
func handleErr(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	writeError(w, err)
	return true
}
