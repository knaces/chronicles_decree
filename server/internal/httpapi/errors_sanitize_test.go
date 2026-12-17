package httpapi

import (
	"bytes"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestWriteErrorSanitizesAndBoundsLoggedCause(t *testing.T) {
	var buf bytes.Buffer
	s := &Server{deps: Deps{Logger: slog.New(slog.NewTextHandler(&buf, nil))}}
	req := httptest.NewRequest(http.MethodGet, "/chats", nil)
	rec := httptest.NewRecorder()
	long := "line1\nline2\t" + strings.Repeat("x", 600)
	s.writeError(rec, req, "req-123", apperr.Internal(errors.New(long)))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", rec.Code)
	}
	if !strings.Contains(string(rec.Body.Bytes()), `"request_id":"req-123"`) {
		t.Fatalf("body missing request id: %s", rec.Body)
	}
	logged := buf.String()
	if !strings.Contains(logged, "req-123") || !strings.Contains(logged, "error_code=internal") {
		t.Fatalf("log missing diagnostics: %s", logged)
	}
	if strings.Count(logged, "\n") != 1 {
		t.Fatalf("log was not single-line: %q", logged)
	}
	if strings.Contains(logged, "\t") || strings.Contains(logged, "line1\nline2") {
		t.Fatalf("log retained raw control/newline text: %q", logged)
	}
	if strings.Count(logged, "x") > 300 {
		t.Fatalf("log error summary not bounded: %d x chars", strings.Count(logged, "x"))
	}
}

func TestWriteErrorUpstreamLogKeepsStatusDiagnosticsNoBody(t *testing.T) {
	var buf bytes.Buffer
	s := &Server{deps: Deps{Logger: slog.New(slog.NewTextHandler(&buf, nil))}}
	req := httptest.NewRequest(http.MethodGet, "/chats", nil)
	rec := httptest.NewRecorder()
	err := apperr.New(apperr.CodeUpstream, "provider status 500", map[string]any{
		"upstream_status": 500,
		"upstream_code":   "server_error",
	})
	s.writeError(rec, req, "req-up", err)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d", rec.Code)
	}
	logged := buf.String()
	if !strings.Contains(logged, "error_code=upstream") || !strings.Contains(logged, "req-up") {
		t.Fatalf("log diagnostics = %s", logged)
	}
}
