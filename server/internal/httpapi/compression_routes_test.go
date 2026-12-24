package httpapi

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/space"
)

func TestCompressionRouteRegistration(t *testing.T) {
	t.Parallel()
	reg := NewRegistry()
	RegisterCompressionRoutes(reg, Deps{})
	want := map[string]reflect.Type{
		"/compression/claim":   reflect.TypeOf(CompressionClaimRequest{}),
		"/compression/write":   reflect.TypeOf(CompressionWriteRequest{}),
		"/compression/release": reflect.TypeOf(CompressionReleaseRequest{}),
	}
	wantRes := map[string]reflect.Type{
		"/compression/claim":   reflect.TypeOf(space.CompressionClaimResult{}),
		"/compression/write":   reflect.TypeOf(CompressionWriteResponse{}),
		"/compression/release": reflect.TypeOf(CompressionReleaseResponse{}),
	}
	found := map[string]*Route{}
	for _, route := range reg.Routes() {
		if _, ok := want[route.Path]; !ok {
			continue
		}
		r := route
		found[route.Path] = &r
	}
	for path, reqType := range want {
		route := found[path]
		if route == nil {
			t.Fatalf("route %s not registered", path)
		}
		if route.Method != http.MethodPost {
			t.Fatalf("%s method = %q, want POST", path, route.Method)
		}
		if route.Access != AccessSession {
			t.Fatalf("%s access = %q, want session", path, route.Access)
		}
		if route.Summary == "" {
			t.Fatalf("%s summary is empty", path)
		}
		if route.Request != reqType {
			t.Fatalf("%s request type = %v", path, route.Request)
		}
		if route.Response != wantRes[path] {
			t.Fatalf("%s response type = %v", path, route.Response)
		}
	}
	release := found["/compression/release"]
	instance := reflect.New(release.Response).Interface()
	if _, ok := instance.(interface{ NoContent() bool }); !ok {
		t.Fatal("release response type must report NoContent")
	}
}

func TestValidateCompressionRequests(t *testing.T) {
	t.Parallel()
	if _, err := validateCompressionClaim(CompressionClaimRequest{SessionID: "  "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank session claim err = %v, want validation", err)
	}
	if id, err := validateCompressionClaim(CompressionClaimRequest{SessionID: " sess-1 "}); err != nil || id != "sess-1" {
		t.Fatalf("claim session = %q, %v", id, err)
	}
	if _, err := validateCompressionClaim(CompressionClaimRequest{SessionID: strings.Repeat("x", space.CompressionSessionIDMaxBytes+1)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("overlong session claim err = %v, want validation", err)
	}

	badWrites := []CompressionWriteRequest{
		{ChatID: " ", TurnID: "t1", Source: "src", Text: "out"},
		{ChatID: "c1", TurnID: " ", Source: "src", Text: "out"},
		{ChatID: "c1", TurnID: "t1", Source: "", Text: "out"},
		{ChatID: "c1", TurnID: "t1", Source: "src", Text: "  "},
	}
	for i, req := range badWrites {
		if _, _, err := validateCompressionWrite(req); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("bad write %d err = %v, want validation", i, err)
		}
	}
	chatID, turnID, err := validateCompressionWrite(CompressionWriteRequest{
		ChatID: " c1 ", TurnID: " t1 ", Source: " src ", Text: "out", LeaseToken: "tok", Model: "m",
	})
	if err != nil || chatID != "c1" || turnID != "t1" {
		t.Fatalf("write ids = %q, %q, %v", chatID, turnID, err)
	}

	if _, _, err := validateCompressionRelease(CompressionReleaseRequest{ChatID: "", TurnID: "t1"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank chat release err = %v, want validation", err)
	}
	if _, _, err := validateCompressionRelease(CompressionReleaseRequest{ChatID: "c1", TurnID: " "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank turn release err = %v, want validation", err)
	}
	if _, _, err := validateCompressionRelease(CompressionReleaseRequest{ChatID: "c1", TurnID: "t1", LeaseToken: "tok"}); err != nil {
		t.Fatalf("valid release: %v", err)
	}
}
