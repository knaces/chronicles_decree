package provider_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

func TestPictureProgramConnection(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	var sent map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/sdapi/v1/sd-models":
			_, _ = io.WriteString(w, `[{"title":"castle"}]`)
		case "/sdapi/v1/samplers":
			_, _ = io.WriteString(w, `[{"name":"Euler"}]`)
		case "/sdapi/v1/txt2img":
			_ = json.NewDecoder(r.Body).Decode(&sent)
			_, _ = io.WriteString(w, `{"images":["`+testPNGBase64+`"]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	env := newTestEnv(t, nil)
	newAPI := func(protocol string) provider.API {
		input := validAPIInput()
		input.Name, input.Protocol, input.BaseURL = protocol, protocol, srv.URL
		row, err := env.m.CreateAPI(ctx, input)
		if err != nil {
			t.Fatalf("CreateAPI %s: %v", protocol, err)
		}
		return row
	}
	create := func(apiID, connType, model, options string) (provider.Connection, error) {
		input := validConnectionInput(apiID)
		input.Name, input.Type, input.Model, input.Tokenizer = connType+model+options, connType, model, "rune"
		input.Options = json.RawMessage(options)
		return env.m.CreateConnection(ctx, input)
	}

	a1111 := newAPI(api.ProtocolA1111)
	conn, err := create(a1111.ID, "image", "castle", `{"sampler":"Euler","negative_prompt":"fog","steps":12}`)
	if err != nil {
		t.Fatal(err)
	}
	zero := 0.0
	result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{ConnectionID: conn.ID, Prompt: "a gate", CFG: &zero})
	if err != nil || len(result.Images) != 1 || result.Images[0].MIME != "image/png" {
		t.Fatalf("result = %+v, %v", result, err)
	}
	if sent["sampler_name"] != "Euler" || sent["negative_prompt"] != "fog" || sent["steps"] != float64(12) || sent["cfg_scale"] != nil {
		t.Fatalf("sent = %+v", sent)
	}
	if test, err := env.m.TestConnection(ctx, conn.ID); err != nil || !test.OK {
		t.Fatalf("test = %+v, %v", test, err)
	}
	gone, err := create(a1111.ID, "image", "gone", `{}`)
	if err != nil {
		t.Fatal(err)
	}
	if test, err := env.m.TestConnection(ctx, gone.ID); err != nil || test.OK || !strings.Contains(test.Error, `no model "gone"`) {
		t.Fatalf("test = %+v, %v", test, err)
	}
	choices, err := env.m.ListAPIImageChoices(ctx, a1111.ID, "")
	if err != nil || len(choices.Samplers) != 1 {
		t.Fatalf("choices = %+v, %v", choices, err)
	}

	// What cannot work is refused when it is saved.
	if _, err := create(a1111.ID, "chat", "castle", `{}`); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("chat on a picture program: %v", err)
	}
	comfy := newAPI(api.ProtocolComfyUI)
	if _, err := create(comfy.ID, "image", api.WorkflowModel, `{}`); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("workflow model without a workflow: %v", err)
	}
	if _, err := create(comfy.ID, "image", "m", `{"workflow":{"nodes":[]}}`); !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "Export (API)") {
		t.Errorf("screen workflow: %v", err)
	}
	if _, err := create(comfy.ID, "image", api.WorkflowModel, `{"workflow":{"1":{"class_type":"X","inputs":{"t":"%prompt%"}}}}`); err != nil {
		t.Errorf("own workflow: %v", err)
	}
}
