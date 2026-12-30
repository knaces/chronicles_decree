package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLoadedContextOfAHomeProgram(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = io.WriteString(w, `{"data":[{"id":"loaded"},{"id":"idle"}]}`)
		case "/api/v0/models":
			_, _ = io.WriteString(w, `{"data":[{"id":"loaded","loaded_context_length":8192},{"id":"idle","max_context_length":2048}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	protocol := &openAIProtocol{kind: openAIOpenAI}
	models, err := NewClient(Options{}).ListModels(context.Background(), protocol,
		Endpoint{Mode: "api", BaseURL: srv.URL + "/v1"}, Auth{}, nil)
	if err != nil || len(models) != 2 || models[0].ContextWindow != 0 || models[1].ContextWindow != 8192 {
		t.Fatalf("models = %+v, err %v", models, err)
	}
	if path := protocol.contextPath("https://api.openai.com/v1"); path != "" {
		t.Fatalf("a service elsewhere is asked at %q", path)
	}
}
