package httpapi

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strconv"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

// statusError pairs a typed application error with an explicit HTTP status for
// transport-level failures that have no dedicated apperr code (405, decode
// 413/415, space 503).
type statusError struct {
	status int
	err    *apperr.Error
}

func (e *statusError) Error() string {
	if e.err == nil {
		return http.StatusText(e.status)
	}
	return e.err.Error()
}

func newStatusError(status int, code apperr.Code, msg string, details map[string]any) *statusError {
	return &statusError{status: status, err: apperr.New(code, msg, details)}
}

// statusForCode maps apperr codes to HTTP statuses per docs/http-api.md.
func statusForCode(code apperr.Code) int {
	switch code {
	case apperr.CodeValidation, apperr.CodeNotConfigured, apperr.CodeGenerateRequired:
		return http.StatusBadRequest
	case apperr.CodeUnauthorized:
		return http.StatusUnauthorized
	case apperr.CodeForbidden, apperr.CodeStepUpRequired:
		return http.StatusForbidden
	case apperr.CodeNotFound:
		return http.StatusNotFound
	case apperr.CodeJobLost:
		return http.StatusGone
	case apperr.CodeConflict, apperr.CodeBusy, apperr.CodeIdempotencyConflict, apperr.CodeUIStateConflict:
		return http.StatusConflict
	case apperr.CodeUIStateTooLarge, apperr.CodeExtensionTooLarge, apperr.CodeMediaLimit:
		return http.StatusRequestEntityTooLarge
	case apperr.CodeQueueFull, apperr.CodeThrottled:
		return http.StatusTooManyRequests
	case apperr.CodeGuidedInvalid, apperr.CodeChatUnreadable:
		return http.StatusUnprocessableEntity
	case apperr.CodeUpstream:
		return http.StatusBadGateway
	case apperr.CodeInternal:
		return http.StatusInternalServerError
	default:
		return http.StatusInternalServerError
	}
}

const oldDataMessage = "This data was saved by an older version of the app, and this version cannot open it. Nothing in it was changed. To start fresh, close the app and move the data folder away."

const newDataMessage = "This data was saved by a newer version of the app, and this version cannot open it. Nothing in it was changed. To use it, start the newer version again."

// unreadableChat says what is wrong with one chat, and that only it is affected.
var unreadableChat = map[string]string{
	chat.UnreadableOlder:   "This chat was made with an older version of the app, and this version cannot open it. Nothing in it was changed. Your other chats and your library are not affected. The older version can still open it, or you can delete it.",
	chat.UnreadableNewer:   "This chat was saved by a newer version of the app, and this version cannot open it. Nothing in it was changed. Your other chats and your library are not affected. To use it, start the newer version again.",
	chat.UnreadableDamaged: "The file of this chat is damaged, and it cannot be opened. Your other chats and your library are not affected. A backup may still have it; otherwise you can delete it.",
}

// classify resolves an error to its HTTP status and typed app error. Unknown
// errors become internal without exposing their text.
func classify(err error) (int, *apperr.Error) {
	var se *statusError
	if errors.As(err, &se) {
		status := se.status
		ae := se.err
		if ae == nil {
			ae = apperr.New(apperr.CodeInternal, "internal error", nil)
		}
		if status >= 500 && ae.Code != apperr.CodeInternal && status == http.StatusInternalServerError {
			ae = apperr.Internal(err)
		}
		return status, ae
	}
	if bad, ok := errors.AsType[*chat.UnreadableError](err); ok {
		return http.StatusUnprocessableEntity, &apperr.Error{Code: apperr.CodeChatUnreadable, Message: unreadableChat[bad.Reason],
			Details: map[string]any{"reason": bad.Reason}, Cause: err}
	}
	if errors.Is(err, storage.ErrSchemaTooOld) {
		return http.StatusServiceUnavailable, &apperr.Error{Code: apperr.CodeNotConfigured, Message: oldDataMessage, Cause: err}
	}
	if errors.Is(err, storage.ErrSchemaTooNew) {
		return http.StatusServiceUnavailable, &apperr.Error{Code: apperr.CodeNotConfigured, Message: newDataMessage, Cause: err}
	}
	if ae, ok := apperr.From(err); ok {
		if ae.Code == apperr.CodeInternal {
			// Never leak internal messages or details to clients.
			return statusForCode(ae.Code), &apperr.Error{Code: apperr.CodeInternal, Message: "internal error", Cause: ae.Cause}
		}
		return statusForCode(ae.Code), ae
	}
	return http.StatusInternalServerError, &apperr.Error{Code: apperr.CodeInternal, Message: "internal error", Cause: err}
}

// writeError writes the single JSON error envelope {error, code, ...details}
// and logs 5xx failures with the request id. Logged error diagnostics are
// bounded single-line summaries (status/code/short summary, never raw
// upstream/provider body text).
func (s *Server) writeError(w http.ResponseWriter, r *http.Request, requestID string, err error) {
	status, ae := classify(err)
	if status >= 500 {
		cause := err
		code := apperr.CodeInternal
		if ae != nil && ae.Cause != nil {
			cause = ae.Cause
		}
		if ae != nil && ae.Code != "" {
			code = ae.Code
		}
		s.logger().Error("http request failed",
			"request_id", requestID,
			"method", r.Method,
			"path", loggedPath(r),
			"status", status,
			"error_code", string(code),
			"error", sanitizeLogError(cause),
		)
	}
	envelope := make(map[string]any)
	if ae != nil {
		for k, v := range ae.Details {
			envelope[k] = v
		}
	}
	msg := http.StatusText(status)
	code := apperr.CodeInternal
	if ae != nil {
		if ae.Message != "" {
			msg = ae.Message
		}
		if ae.Code != "" {
			code = ae.Code
		}
	}
	envelope["error"] = msg
	envelope["code"] = string(code)
	if status == http.StatusInternalServerError {
		if _, exists := envelope["request_id"]; !exists {
			envelope["request_id"] = requestID
		}
	}
	if status == http.StatusTooManyRequests {
		if retry, ok := retryAfterSeconds(envelope["retry_after"]); ok {
			w.Header().Set("Retry-After", strconv.Itoa(retry))
		}
	}
	writeJSONBody(w, status, envelope)
}

// sanitizeLogError bounds and sanitizes a logged failure summary, preventing
// multiline/control or oversized provider body text from reaching logs.
func sanitizeLogError(err error) string {
	if err == nil {
		return ""
	}
	return api.SanitizeSummary(err.Error())
}

// retryAfterSeconds converts a details retry_after value to whole seconds.
func retryAfterSeconds(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		if n > 0 {
			return n, true
		}
	case int64:
		if n > 0 {
			return int(n), true
		}
	case float64:
		if n > 0 {
			return int(math.Ceil(n)), true
		}
	case json.Number:
		if i, err := n.Int64(); err == nil && i > 0 {
			return int(i), true
		}
	}
	return 0, false
}

// writeJSON writes a successful JSON response as 200 OK.
func writeJSON(w http.ResponseWriter, res any) {
	writeJSONBody(w, http.StatusOK, res)
}

func writeJSONBody(w http.ResponseWriter, status int, body any) {
	data, err := json.Marshal(body)
	if err != nil {
		// Response values are server-owned structs; a marshal failure is a bug.
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"internal error","code":"internal"}`))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}
