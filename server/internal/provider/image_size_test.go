package provider_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/provider"
)

// A model that lists its sizes gets the nearest of them, and what NanoGPT says
// it billed is the cost of the call.
func TestImageSizeFitsTheListedOnes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const aspects = `["auto","1:1","2:3","3:2","9:16","16:9"]`
	var body map[string]any
	var lists atomic.Int32
	list := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/images/generations", "/images", "/images/generations":
			body = nil
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testPNGBase64+`"}],"cost":0.04}`)
		case "/api/v1/image-models", "/images/models":
			lists.Add(1)
			time.Sleep(20 * time.Millisecond)
			_, _ = io.WriteString(w, list)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	env := newTestEnv(t, nil)
	for i, tc := range []struct {
		protocol, parameters string
		width, height        int
		size, aspect         any
	}{
		{api.ProtocolNanoGPT, `{"resolutions":["1k","2k"],"aspect_ratio":` + aspects + `}`, 1024, 1024, "1k", "1:1"},
		{api.ProtocolNanoGPT, `{"resolutions":["1k","2k"],"aspect_ratio":` + aspects + `}`, 2048, 1152, "2k", "16:9"},
		{api.ProtocolNanoGPT, `{"resolutions":["1024*1024","1280*720","720*1280"]}`, 1024, 1024, "1024*1024", nil},
		{api.ProtocolNanoGPT, `{"resolutions":["512x512","1024x1024","768x1024"]}`, 832, 1216, "768x1024", nil},
		{api.ProtocolNanoGPT, `{"resolutions":["1:1","16:9","9:16","1k","2k"]}`, 1344, 768, "16:9", nil},
		{api.ProtocolNanoGPT, `{"resolutions":["auto"]}`, 1024, 1024, "auto", nil},
		{api.ProtocolNanoGPT, `{"resolutions":["source"]}`, 1024, 1024, nil, nil},
		{api.ProtocolNanoGPT, `{"max_images":1}`, 1000, 1000, "1000x1000", nil},
		{api.ProtocolOpenRouter, `{"resolution":{"type":"enum","values":["1K","2K"]},"aspect_ratio":{"type":"enum","values":` + aspects + `}}`, 768, 1152, "1K", "2:3"},
		{api.ProtocolOpenRouter, `{"resolution":{"type":"enum","values":["1K"]},"size":{"type":"boolean"}}`, 768, 1152, "768x1152", nil},
		{api.ProtocolOpenRouter, `{"aspect_ratio":{"type":"enum","values":` + aspects + `}}`, 768, 1152, "768x1152", nil},
	} {
		list = `{"data":[{"id":"painter","supported_parameters":` + tc.parameters + `}]}`
		input := validAPIInput()
		input.Name, input.Protocol, input.BaseURL = fmt.Sprint("api", i), tc.protocol, srv.URL
		row, err := env.m.CreateAPI(ctx, input)
		if err != nil {
			t.Fatal(err)
		}
		conn := validConnectionInput(row.ID)
		conn.Name, conn.Type, conn.Model, conn.Tokenizer, conn.Options = input.Name, "image", "painter", "rune", json.RawMessage(`{"send_avatars":true}`)
		created, err := env.m.CreateConnection(ctx, conn)
		if err != nil {
			t.Fatal(err)
		}
		before := lists.Load()
		// Two at once, as when the dialog looks up the model while a picture starts.
		looked := make(chan struct{})
		go func() { defer close(looked); _, _ = env.m.ReferenceLimit(ctx, created.ID) }()
		for range 2 {
			result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{ConnectionID: created.ID, Prompt: "a castle", Width: tc.width, Height: tc.height})
			if err != nil {
				t.Fatal(err)
			}
			if body["size"] != tc.size || body["aspect_ratio"] != tc.aspect {
				t.Errorf("%s %s %dx%d: size %v, aspect %v", tc.protocol, tc.parameters, tc.width, tc.height, body["size"], body["aspect_ratio"])
			}
			billed := result.Usage != nil && result.Usage.CostUSD != nil && *result.Usage.CostUSD == 0.04
			if billed != (tc.protocol == api.ProtocolNanoGPT) {
				t.Errorf("%s: usage %+v", tc.protocol, result.Usage)
			}
		}
		<-looked
		if asked := lists.Load() - before; asked != 1 {
			t.Errorf("%s: the list was read %d times", tc.parameters, asked)
		}
	}
}
