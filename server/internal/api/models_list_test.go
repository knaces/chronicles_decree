package api_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
)

// A router's detailed list runs to several MiB; the test reads it as the model
// picker does.
func TestLargeModelListPassesTheAPITest(t *testing.T) {
	t.Parallel()
	const count = 600
	entries := make([]string, count)
	for i := range entries {
		entries[i] = fmt.Sprintf(`{"id":"m%d","description":%q}`, i, strings.Repeat("words ", 1500))
	}
	body := `{"data":[` + strings.Join(entries, ",") + `]}`
	if len(body) < 5<<20 {
		t.Fatalf("list is only %d bytes", len(body))
	}
	srv := newProvider(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) })
	client := api.NewClient(api.Options{})
	for _, name := range []string{api.ProtocolOpenAI, api.ProtocolOpenRouter, api.ProtocolNanoGPT} {
		p := protocolByName(t, name)
		health := client.CheckHealth(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil)
		models, err := client.ListModels(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil)
		if !health.OK || health.Models != count || err != nil || len(models) != count {
			t.Errorf("%s: health = %+v, listed %d, err = %v", name, health, len(models), err)
		}
	}
}

func TestOddModelEntriesDoNotCostTheOthers(t *testing.T) {
	t.Parallel()
	body := `{"data":[{"id":"good","context_length":1000},{"id":"odd","pricing":"free","architecture":[]},7,null,{"id":12},{"name":"no id"}]}`
	models, err := protocolByName(t, api.ProtocolNanoGPT).ParseModels([]byte(body))
	if err != nil || len(models) != 2 || models[0].ID != "good" || models[0].ContextWindow != 1000 || models[1].ID != "odd" {
		t.Fatalf("models = %+v, err = %v", models, err)
	}
}

func TestUnusableModelListSaysWhy(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	for body, want := range map[string]string{
		``:                        "empty answer",
		`<html>Sign in</html>`:    "web page",
		`{"data":[{"id":"a"},{"i`: "incomplete",
		`{"status":"up"}`:         "no list of models",
		`{"data":[{"name":"x"}]}`: "no model names",
	} {
		srv := newProvider(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) })
		health := client.CheckHealth(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil)
		_, err := client.ListModels(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil)
		if health.OK || !health.Reachable || !strings.Contains(health.Error, want) || strings.HasPrefix(health.Error, "api:") {
			t.Errorf("%q: health = %+v, want %q", body, health, want)
		}
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: list err = %v, want %q", body, err, want)
		}
	}
}
