package httpapi

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestCacheIntentRouteRegistration(t *testing.T) {
	t.Parallel()
	reg := NewRegistry()
	RegisterCachekeepRoutes(reg, Deps{})
	var found *Route
	for _, route := range reg.Routes() {
		if route.Method == http.MethodPost && route.Path == "/chats/{id}/cache/intent" {
			r := route
			found = &r
			break
		}
	}
	if found == nil {
		t.Fatal("cache intent route not registered")
	}
	if found.Access != AccessSession {
		t.Fatalf("access = %q, want session", found.Access)
	}
	if found.Summary == "" {
		t.Fatal("summary is empty")
	}
	if found.Request != reflect.TypeOf(CacheIntentRequest{}) {
		t.Fatalf("request type = %v", found.Request)
	}
	if found.Response != reflect.TypeOf(CacheIntentResponse{}) {
		t.Fatalf("response type = %v", found.Response)
	}
	instance := reflect.New(found.Response).Interface()
	if _, ok := instance.(interface{ NoContent() bool }); !ok {
		t.Fatal("response type must report NoContent")
	}
}

func TestValidateCacheIntent(t *testing.T) {
	t.Parallel()
	if _, _, err := validateCacheIntent(CacheIntentRequest{WindowID: "  ", Visible: true, Interaction: "typing"}); err == nil ||
		!apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank window id err = %v, want validation", err)
	}
	long := strings.Repeat("w", maxCacheIntentWindowID+1)
	if _, _, err := validateCacheIntent(CacheIntentRequest{WindowID: long, Visible: true, Interaction: "typing"}); err == nil ||
		!apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("oversized window id err = %v, want validation", err)
	}
	if _, _, err := validateCacheIntent(CacheIntentRequest{WindowID: "win-1", Visible: true, Interaction: "bogus"}); err == nil ||
		!apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown interaction err = %v, want validation", err)
	}
	if _, _, err := validateCacheIntent(CacheIntentRequest{WindowID: "win-1", Visible: true, Interaction: ""}); err == nil ||
		!apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty interaction err = %v, want validation", err)
	}
	windowID, interaction, err := validateCacheIntent(CacheIntentRequest{
		WindowID: "  win-1 ", Visible: true, Interaction: "Typing",
	})
	if err != nil {
		t.Fatalf("validateCacheIntent: %v", err)
	}
	if windowID != "win-1" {
		t.Fatalf("window id = %q", windowID)
	}
	if interaction != "typing" {
		t.Fatalf("interaction = %q", interaction)
	}
	for _, kind := range []string{"none", "typing", "scroll", "wheel", "pointer", "key", "composer-focus"} {
		if _, _, err := validateCacheIntent(CacheIntentRequest{WindowID: "win-1", Visible: true, Interaction: kind}); err != nil {
			t.Fatalf("interaction %q rejected: %v", kind, err)
		}
	}
}
