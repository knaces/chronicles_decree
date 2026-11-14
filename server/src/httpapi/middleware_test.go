package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWrapRecoversPanics(t *testing.T) {
	t.Parallel()
	h := Wrap(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("boom")
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if rec.Header().Get("X-Request-ID") == "" {
		t.Fatal("request id missing")
	}
}

func TestDecodeBodyRejectsTrailingJSON(t *testing.T) {
	t.Parallel()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"a":1} {"b":2}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	var body map[string]int
	if decodeBody(rec, req, &body) {
		t.Fatal("trailing JSON should be rejected")
	}
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestDecodeBodyRequiresJSONContentType(t *testing.T) {
	t.Parallel()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"a":1}`))
	req.Header.Set("Content-Type", "text/plain")
	rec := httptest.NewRecorder()
	var body map[string]int
	if decodeBody(rec, req, &body) {
		t.Fatal("non-JSON content type should be rejected")
	}
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("status = %d, want 415", rec.Code)
	}
}

func TestDepsValidate(t *testing.T) {
	t.Parallel()
	if err := (Deps{}).Validate(); err == nil {
		t.Fatal("empty deps should fail")
	}
}
