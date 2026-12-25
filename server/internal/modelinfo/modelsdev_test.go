package modelinfo

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestModelsDevFallback(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"openai":{"models":{"a":{"limit":{"context":100,"output":10},"cost":{"input":2}},"b":{"limit":{"context":200}}}}}`))
	}))
	defer server.Close()
	dir := t.TempDir()
	svc := New(dir, server.Client(), nil)
	svc.devSource = server.URL
	svc.models["a"] = Entry{Model: "a", MaxOutput: 5}
	if _, ok := svc.Lookup("openai", "b"); ok {
		t.Fatal("fallback must not be fetched without a request")
	}
	if err := svc.RefreshFallback(context.Background()); err != nil {
		t.Fatal(err)
	}
	a, _ := svc.Lookup("", "a")
	if a.ContextWindow != 100 || a.MaxOutput != 5 || a.Source != "litellm+models.dev" {
		t.Fatalf("merged = %+v", a)
	}
	b, ok := New(dir, nil, nil).Lookup("openai", "b")
	if !ok || b.ContextWindow != 200 || b.Source != SourceModelsDev || b.InputCostPerToken != nil {
		t.Fatalf("cached fallback = %+v", b)
	}
}
