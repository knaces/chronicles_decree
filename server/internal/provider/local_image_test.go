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
	kobold, err := create(newAPI(api.ProtocolKoboldCpp).ID, "image", "castle", `{"send_avatars":true}`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
		ConnectionID: kobold.ID, Prompt: "a gate", References: []provider.ReferenceImage{{MIME: "image/png", Data: []byte("face")}},
	}); err != nil {
		t.Fatal(err)
	}
	if got, _ := sent["extra_images"].([]any); len(got) != 1 || got[0] != "data:image/png;base64,ZmFjZQ==" {
		t.Fatalf("the reference picture did not arrive: %+v", sent["extra_images"])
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

// Avatars go only where the program's model or workflow paints from them.
func TestPictureProgramReferenceLimit(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/API/GetNewSession":
			_, _ = io.WriteString(w, `{"session_id":"S"}`)
		case "/API/ListModels":
			_, _ = io.WriteString(w, `{"files":[{"name":"plain","architecture":"stable-diffusion-xl-v1-base"},{"name":"edit","architecture":"qwen-image-edit-plus"}]}`)
		case "/object_info/CheckpointLoaderSimple":
			_, _ = io.WriteString(w, `{"CheckpointLoaderSimple":{"input":{"required":{"ckpt_name":[["m"]]}}}}`)
		case "/object_info/UNETLoader":
			_, _ = io.WriteString(w, `{"UNETLoader":{"input":{"required":{"unet_name":[["flux1-kontext-dev.safetensors"]]}}}}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	env := newTestEnv(t, nil)
	for _, tc := range []struct {
		protocol, model, options string
		want                     int
	}{
		{api.ProtocolSwarmUI, "edit", `{"send_avatars":true}`, 3},
		{api.ProtocolSwarmUI, "plain", `{"send_avatars":true}`, 0},
		{api.ProtocolSwarmUI, "edit", `{}`, 0},
		{api.ProtocolKoboldCpp, "m", `{"send_avatars":true}`, 4},
		{api.ProtocolA1111, "m", `{"send_avatars":true}`, 0},
		{api.ProtocolComfyUI, "m", `{"send_avatars":true}`, 0},
		{api.ProtocolComfyUI, "flux1-kontext-dev.safetensors", `{"send_avatars":true}`, 1},
		{api.ProtocolComfyUI, "m", `{"send_avatars":true,"workflow":{"1":{"class_type":"X","inputs":{"t":"%prompt%"}},"2":{"class_type":"LoadImage","inputs":{"image":"a.png"}}}}`, 1},
	} {
		input := validAPIInput()
		input.Name, input.Protocol, input.BaseURL = tc.protocol+tc.model+tc.options, tc.protocol, srv.URL
		row, err := env.m.CreateAPI(ctx, input)
		if err != nil {
			t.Fatal(err)
		}
		conn := validConnectionInput(row.ID)
		conn.Name, conn.Type, conn.Model, conn.Tokenizer, conn.Options = input.Name, "image", tc.model, "rune", json.RawMessage(tc.options)
		created, err := env.m.CreateConnection(ctx, conn)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := env.m.ReferenceLimit(ctx, created.ID); err != nil || got != tc.want {
			t.Errorf("%s %s %s = %d, %v, want %d", tc.protocol, tc.model, tc.options, got, err, tc.want)
		}
	}
}
