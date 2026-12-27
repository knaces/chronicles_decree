package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

// The programs here answer as their documentation says; none of them is real.

func init() { imagePollInterval = 5 * time.Millisecond }

var testPicture = base64.StdEncoding.EncodeToString([]byte("picture"))

// recorder keeps the calls a stand-in got.
type recorder struct {
	sync.Mutex
	paths  []string
	bodies map[string]map[string]any
	auth   string
}

func (r *recorder) serve(t *testing.T, answer func(w http.ResponseWriter, req *http.Request, body map[string]any)) string {
	t.Helper()
	r.bodies = map[string]map[string]any{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Upgrade") != "" {
			answer(w, req, nil)
			return
		}
		var body map[string]any
		if !strings.HasPrefix(req.Header.Get("Content-Type"), "multipart/") {
			_ = json.NewDecoder(req.Body).Decode(&body)
		}
		r.Lock()
		r.paths = append(r.paths, req.Method+" "+req.URL.Path)
		if body != nil {
			r.bodies[req.URL.Path] = body
		}
		r.auth = req.Header.Get("Authorization") + req.Header.Get("Cookie")
		r.Unlock()
		answer(w, req, body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func (r *recorder) body(path string) map[string]any {
	r.Lock()
	defer r.Unlock()
	return r.bodies[path]
}

func (r *recorder) called(call string) bool {
	r.Lock()
	defer r.Unlock()
	for _, path := range r.paths {
		if path == call {
			return true
		}
	}
	return false
}

func write(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func localProtocol(t *testing.T, name string) LocalImageProtocol {
	t.Helper()
	p, ok := DefaultRegistry().Get(name)
	if !ok {
		t.Fatalf("protocol %q is not registered", name)
	}
	return p.(LocalImageProtocol)
}

func pictureRequest(more map[string]any) *Request {
	typed := map[string]any{
		"prompt": "a castle", "negative_prompt": "blurry", "width": 832, "height": 1216,
		"steps": 20, "cfg_scale": 5.5, "sampler": "euler", "scheduler": "karras", "style": "ink drawing",
	}
	for key, value := range more {
		typed[key] = value
	}
	return &Request{Kind: "images", Model: "castle.safetensors", Typed: typed}
}

func at(url string) Endpoint { return Endpoint{Mode: "api", BaseURL: url} }

func has(t *testing.T, body map[string]any, want map[string]any) {
	t.Helper()
	for key, value := range want {
		if fmt.Sprint(body[key]) != fmt.Sprint(value) {
			t.Errorf("%s = %v, want %v", key, body[key], value)
		}
	}
}

func picture(t *testing.T, result *ImageResult, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if len(result.Images) != 1 || !strings.HasSuffix(result.Images[0].B64JSON, testPicture) {
		t.Fatalf("images = %+v", result.Images)
	}
}

func failsWith(t *testing.T, err error, parts ...string) {
	t.Helper()
	if err == nil {
		t.Fatalf("no error, want one with %q", parts)
	}
	for _, part := range parts {
		if !strings.Contains(err.Error(), part) {
			t.Errorf("error %q lacks %q", err, part)
		}
	}
}

func TestA1111Picture(t *testing.T) {
	var calls recorder
	polled := make(chan struct{})
	var once sync.Once
	url := calls.serve(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		switch r.URL.Path {
		case "/sdapi/v1/progress":
			write(w, 200, `{"progress":0.4,"eta_relative":3}`)
			once.Do(func() { time.AfterFunc(20*time.Millisecond, func() { close(polled) }) })
		case "/sdapi/v1/txt2img":
			<-polled
			write(w, 200, `{"images":["`+testPicture+`"],"parameters":{},"info":"{}"}`)
		}
	})
	req := pictureRequest(nil)
	req.Params = map[string]any{"override_settings": map[string]any{"forge_additional_modules": []any{"ae"}}}
	var mu sync.Mutex
	var seen []ImageProgress
	req.OnProgress = func(p ImageProgress) { mu.Lock(); seen = append(seen, p); mu.Unlock() }
	result, err := NewClient(Options{}).GenerateImage(context.Background(), localProtocol(t, ProtocolA1111), at(url),
		Auth{Mode: "bearer", Value: "me:secret"}, nil, req)
	picture(t, result, err)
	body := calls.body("/sdapi/v1/txt2img")
	has(t, body, map[string]any{
		"prompt": "a castle, ink drawing", "negative_prompt": "blurry", "width": 832, "height": 1216,
		"steps": 20, "cfg_scale": 5.5, "sampler_name": "euler", "scheduler": "karras", "batch_size": 1,
	})
	has(t, body["override_settings"].(map[string]any), map[string]any{
		"sd_model_checkpoint": "castle.safetensors", "forge_additional_modules": "[ae]",
	})
	if want := "Basic " + base64.StdEncoding.EncodeToString([]byte("me:secret")); calls.auth != want {
		t.Errorf("login = %q, want %q", calls.auth, want)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(seen) == 0 || seen[0].Done != 0.4 {
		t.Errorf("progress = %+v", seen)
	}
}

func TestA1111ListsAndCheck(t *testing.T) {
	var calls recorder
	schedulers := `[{"name":"karras","label":"Karras"},{"name":"beta","label":"Beta"}]`
	url := calls.serve(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		switch r.URL.Path {
		case "/sdapi/v1/sd-models":
			write(w, 200, `[{"title":"castle.safetensors [abc123]","model_name":"castle"}]`)
		case "/sdapi/v1/samplers":
			write(w, 200, `[{"name":"Euler a","aliases":[]},{"name":"Euler","aliases":[]}]`)
		case "/sdapi/v1/schedulers":
			write(w, 200, schedulers)
		}
	})
	client, p, ctx := NewClient(Options{}), localProtocol(t, ProtocolA1111), context.Background()
	models, err := client.ListModelsFor(ctx, p, at(url), Auth{}, nil, "image")
	if err != nil || len(models) != 1 || models[0].ID != "castle.safetensors [abc123]" {
		t.Fatalf("models = %+v, %v", models, err)
	}
	choices, err := client.ListImageChoices(ctx, p, at(url), Auth{}, nil, "")
	if err != nil || len(choices.Samplers) != 2 || len(choices.Schedulers) != 2 || choices.Schedulers[0].Name != "Karras" {
		t.Fatalf("choices = %+v, %v", choices, err)
	}
	// SD.Next lists sampler classes there, which are no choice of their own.
	schedulers = `[{"name":"Euler","cls":"EulerDiscreteScheduler","options":{}}]`
	if choices, err = client.ListImageChoices(ctx, p, at(url), Auth{}, nil, ""); err != nil || len(choices.Schedulers) != 0 {
		t.Fatalf("SD.Next schedulers = %+v, %v", choices.Schedulers, err)
	}
	// The name without its checksum is the same model.
	if _, err := client.CheckImages(ctx, p, at(url), Auth{}, nil, pictureRequest(nil)); err != nil {
		t.Fatalf("check: %v", err)
	}
	_, err = client.CheckImages(ctx, p, at(url), Auth{}, nil, pictureRequest(map[string]any{"sampler": "Heun"}))
	failsWith(t, err, `no sampler "Heun"`)
	other := pictureRequest(nil)
	other.Model = "gone"
	_, err = client.CheckImages(ctx, p, at(url), Auth{}, nil, other)
	failsWith(t, err, `no model "gone"`)
	if health := client.CheckHealth(ctx, p, at(url), Auth{}, nil); !health.OK || health.Models != 1 {
		t.Fatalf("health = %+v", health)
	}
}

func TestA1111Refusals(t *testing.T) {
	status, body := 404, `{"detail":"Not Found"}`
	var calls recorder
	url := calls.serve(t, func(w http.ResponseWriter, _ *http.Request, _ map[string]any) { write(w, status, body) })
	run := func(name string) error {
		_, err := NewClient(Options{}).GenerateImage(context.Background(), localProtocol(t, name), at(url), Auth{}, nil, pictureRequest(nil))
		return err
	}
	failsWith(t, run(ProtocolA1111), "--api")
	failsWith(t, run(ProtocolKoboldCpp), "no picture model")
	status = 401
	failsWith(t, run(ProtocolA1111), "name:password")
	// SD.Next answers a failure with status 200.
	status, body = 200, `{"images":[],"error":"out of memory"}`
	err := run(ProtocolA1111)
	var upstream *UpstreamError
	if !errors.As(err, &upstream) || upstream.ProviderText() != "out of memory" {
		t.Fatalf("SD.Next error = %v", err)
	}
}

// cancelled starts a picture, ends it once started is closed and returns the error.
func cancelled(t *testing.T, name, url string, req *Request, started <-chan struct{}) error {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-started; time.Sleep(20 * time.Millisecond); cancel() }()
	_, err := NewClient(Options{}).GenerateImage(ctx, localProtocol(t, name), at(url), Auth{}, nil, req)
	return err
}

func isCancelled(t *testing.T, err error) {
	t.Helper()
	var upstream *UpstreamError
	if !errors.Is(err, context.Canceled) && (!errors.As(err, &upstream) || upstream.Type != "canceled") {
		t.Fatalf("err = %v, want canceled", err)
	}
}

func TestSdapiCancel(t *testing.T) {
	for _, name := range []string{ProtocolA1111, ProtocolKoboldCpp} {
		t.Run(name, func(t *testing.T) {
			var calls recorder
			started := make(chan struct{})
			url := calls.serve(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
				if r.URL.Path == "/sdapi/v1/txt2img" {
					close(started)
					<-r.Context().Done()
					return
				}
				write(w, 200, `{}`)
			})
			isCancelled(t, cancelled(t, name, url, pictureRequest(nil), started))
			if !calls.called("POST /sdapi/v1/interrupt") {
				t.Fatal("the program was not told to stop")
			}
			if name == ProtocolKoboldCpp {
				key := calls.body("/sdapi/v1/txt2img")["genkey"]
				if key == nil || calls.body("/sdapi/v1/interrupt")["genkey"] != key {
					t.Fatalf("KoboldCpp key = %v", key)
				}
			}
		})
	}
}

// swarm stands in for SwarmUI; frames are sent on the picture's WebSocket.
func swarm(t *testing.T, calls *recorder, frames ...string) (url string, asked chan map[string]any) {
	t.Helper()
	asked = make(chan map[string]any, 1)
	return calls.serve(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
		switch r.URL.Path {
		case "/API/GetNewSession":
			write(w, 200, `{"session_id":"S1","user_id":"local"}`)
		case "/API/ListModels":
			write(w, 200, `{"folders":[],"files":[{"name":"castle.safetensors","architecture":"stable-diffusion-xl-v1-base","standard_width":1024,"standard_height":768},
				{"name":"edit.safetensors","architecture":"Flux.1-dev/kontext","standard_width":1024,"standard_height":1024}]}`)
		case "/API/ListT2IParams":
			write(w, 200, `{"list":[{"id":"sampler","values":["euler","dpmpp_2m"],"value_names":["Euler","DPM++ 2M"]},
				{"id":"scheduler","values":["normal///Normal"]},{"id":"steps"}]}`)
		case "/View/local/raw/a b.png":
			_, _ = io.WriteString(w, "picture")
		case "/API/InterruptAll":
			write(w, 200, `{"success":true}`)
		case "/API/GenerateText2ImageWS":
			websocket.Handler(func(ws *websocket.Conn) {
				var body map[string]any
				if websocket.JSON.Receive(ws, &body) != nil {
					return
				}
				asked <- body
				for _, frame := range frames {
					_ = websocket.Message.Send(ws, frame)
				}
				if len(frames) == 0 {
					_, _ = io.Copy(io.Discard, ws)
				}
			}).ServeHTTP(w, r)
		default:
			w.WriteHeader(404)
		}
	}), asked
}

func TestSwarmUI(t *testing.T) {
	client, p, ctx := NewClient(Options{}), localProtocol(t, ProtocolSwarmUI), context.Background()
	const progress = `{"gen_progress":{"batch_index":"0","overall_percent":0.5,"current_percent":0.2}}`
	t.Run("picture in the answer", func(t *testing.T) {
		var calls recorder
		url, asked := swarm(t, &calls, `{"status":{"waiting_gens":1}}`, progress, `{"image":"data:image/png;base64,`+testPicture+`","batch_index":"0"}`)
		req := pictureRequest(map[string]any{"seed": int64(-1)})
		var seen []ImageProgress
		req.OnProgress = func(p ImageProgress) { seen = append(seen, p) }
		result, err := client.GenerateImage(ctx, p, at(url), Auth{Mode: "bearer", Value: "tok"}, nil, req)
		picture(t, result, err)
		has(t, <-asked, map[string]any{
			"session_id": "S1", "images": 1, "model": "castle.safetensors", "prompt": "a castle, ink drawing",
			"negativeprompt": "blurry", "width": 832, "height": 1216, "cfgscale": 5.5, "seed": -1,
			"sampler": "euler", "scheduler": "karras", "donotsave": true,
		})
		if len(seen) != 1 || seen[0].Done != 0.2 {
			t.Errorf("progress = %+v", seen)
		}
		if calls.auth != "swarm_token=tok" {
			t.Errorf("login = %q", calls.auth)
		}
	})
	t.Run("picture at a path", func(t *testing.T) {
		var calls recorder
		url, _ := swarm(t, &calls, `{"image":{"image":"View/local/raw/a b.png"}}`)
		result, err := client.GenerateImage(ctx, p, at(url), Auth{}, nil, pictureRequest(nil))
		picture(t, result, err)
	})
	t.Run("error", func(t *testing.T) {
		var calls recorder
		url, _ := swarm(t, &calls, `{"error":"No backends match the settings"}`)
		_, err := client.GenerateImage(ctx, p, at(url), Auth{}, nil, pictureRequest(nil))
		var upstream *UpstreamError
		if !errors.As(err, &upstream) || upstream.ProviderText() != "No backends match the settings" {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("ends without a picture", func(t *testing.T) {
		var calls recorder
		url, _ := swarm(t, &calls, progress)
		_, err := client.GenerateImage(ctx, p, at(url), Auth{}, nil, pictureRequest(nil))
		failsWith(t, err, "without a picture")
	})
	t.Run("cancel", func(t *testing.T) {
		var calls recorder
		url, asked := swarm(t, &calls)
		started := make(chan struct{})
		go func() { <-asked; close(started) }()
		isCancelled(t, cancelled(t, ProtocolSwarmUI, url, pictureRequest(nil), started))
		has(t, calls.body("/API/InterruptAll"), map[string]any{"session_id": "S1", "other_sessions": false})
	})
	t.Run("lists and check", func(t *testing.T) {
		var calls recorder
		url, _ := swarm(t, &calls)
		models, err := client.ListModelsFor(ctx, p, at(url), Auth{}, nil, "image")
		if err != nil || len(models) != 2 || models[0].ID != "castle.safetensors" ||
			*models[0].ReferenceImages != 0 || *models[1].ReferenceImages != 1 {
			t.Fatalf("models = %+v, %v", models, err)
		}
		choices, err := client.ListImageChoices(ctx, p, at(url), Auth{}, nil, "castle.safetensors")
		if err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(choices); got != "{[{euler Euler} {dpmpp_2m DPM++ 2M}] [{normal Normal}] 1024 768}" {
			t.Fatalf("choices = %s", got)
		}
		if _, err := client.CheckImages(ctx, p, at(url), Auth{}, nil, pictureRequest(nil)); err != nil {
			t.Fatal(err)
		}
	})
}

// comfy stands in for ComfyUI with one checkpoint and the nodes of the built-in
// workflow. history is the answer once the picture is queued.
type comfy struct {
	recorder
	refuse  string
	history string
	// files are the required inputs of more classes of nodes.
	files map[string]string
	// uploaded is the type, name and content of the last upload.
	uploaded string
	queue    func(id string) string
	queued   chan struct{}
	frames   []string
}

const comfyDone = `{"outputs":{"8":{"images":[{"filename":"t.png","subfolder":"","type":"temp"}]},
	"9":{"images":[{"filename":"a b.png","subfolder":"x","type":"output"}]}},"status":{"status_str":"success","completed":true,"messages":[]}}`

func (c *comfy) start(t *testing.T) string {
	t.Helper()
	c.queued = make(chan struct{})
	var mu sync.Mutex
	id := ""
	return c.serve(t, func(w http.ResponseWriter, r *http.Request, body map[string]any) {
		mu.Lock()
		defer mu.Unlock()
		switch class := strings.TrimPrefix(r.URL.Path, "/object_info/"); {
		case r.URL.Path == "/ws":
			mu.Unlock()
			defer mu.Lock()
			websocket.Handler(func(ws *websocket.Conn) {
				for _, frame := range c.frames {
					_ = websocket.Message.Send(ws, frame)
				}
				_, _ = io.Copy(io.Discard, ws)
			}).ServeHTTP(w, r)
		case r.URL.Path == "/upload/image":
			file, header, err := r.FormFile("image")
			if err != nil {
				w.WriteHeader(400)
				return
			}
			data, _ := io.ReadAll(file)
			c.uploaded = r.FormValue("type") + " " + header.Filename + " " + string(data)
			write(w, 200, `{"name":"up.png","subfolder":"","type":"temp"}`)
		case r.URL.Path == "/prompt" && c.refuse != "":
			write(w, 400, c.refuse)
		case r.URL.Path == "/prompt":
			id = body["prompt_id"].(string)
			write(w, 200, `{"prompt_id":"`+id+`","number":3,"node_errors":{}}`)
			close(c.queued)
		case r.URL.Path == "/queue" && r.Method == http.MethodGet:
			write(w, 200, c.queue(id))
		case strings.HasPrefix(r.URL.Path, "/history/"):
			if c.history == "" {
				write(w, 200, `{}`)
				return
			}
			write(w, 200, `{"`+id+`":`+c.history+`}`)
		case r.URL.Path == "/view":
			if r.URL.RawQuery != "filename=a+b.png&subfolder=x&type=output" {
				w.WriteHeader(404)
				return
			}
			_, _ = io.WriteString(w, "picture")
		case class == "CheckpointLoaderSimple":
			write(w, 200, `{"CheckpointLoaderSimple":{"input":{"required":{"ckpt_name":[["castle.safetensors"],{}]}}}}`)
		case c.files[class] != "":
			write(w, 200, `{"`+class+`":{"input":{"required":{`+c.files[class]+`}}}}`)
		case class == "UNETLoader":
			write(w, 200, `{"UNETLoader":{"input":{"required":{"unet_name":["COMBO",{"options":["flux.safetensors"]}]}}}}`)
		case class == "KSampler":
			write(w, 200, `{"KSampler":{"input":{"required":{"sampler_name":[["euler","heun"]],"scheduler":[["normal","karras"]],"steps":["INT",{"min":1}]}}}}`)
		case class == "CLIPTextEncode" || class == "EmptyLatentImage" || class == "VAEDecode" || class == "PreviewImage" || class == "SaveImage":
			write(w, 200, `{"`+class+`":{"input":{"required":{}}}}`)
		default:
			write(w, 200, `{}`)
		}
	})
}

func TestComfyPicture(t *testing.T) {
	c := &comfy{history: comfyDone, frames: []string{
		`{"type":"progress","data":{"value":5,"max":20,"node":"3"}}`,
		`{"type":"progress","data":{"value":1,"max":1,"node":"8"}}`,
	}}
	url := c.start(t)
	req := pictureRequest(nil)
	result, err := NewClient(Options{}).GenerateImage(context.Background(), localProtocol(t, ProtocolComfyUI), at(url), Auth{}, nil, req)
	picture(t, result, err)
	graph := c.body("/prompt")["prompt"].(map[string]any)
	inputs := func(id string) map[string]any { return graph[id].(map[string]any)["inputs"].(map[string]any) }
	has(t, inputs("3"), map[string]any{"steps": 20, "cfg": 5.5, "sampler_name": "euler", "scheduler": "karras"})
	has(t, inputs("4"), map[string]any{"ckpt_name": "castle.safetensors"})
	has(t, inputs("5"), map[string]any{"width": 832, "height": 1216})
	has(t, inputs("6"), map[string]any{"text": "a castle, ink drawing"})
	has(t, inputs("7"), map[string]any{"text": "blurry"})
	if inputs("3")["seed"] == float64(0) {
		t.Error("an open seed must be drawn, or ComfyUI makes nothing the second time")
	}
}

func TestComfyProgressAndQueue(t *testing.T) {
	c := &comfy{frames: []string{
		`{"type":"progress","data":{"value":1,"max":1,"node":"8"}}`,
		`{"type":"progress","data":{"value":5,"max":20,"node":"3"}}`,
	}}
	c.queue = func(id string) string {
		return `{"queue_running":[[1,"other",{}]],"queue_pending":[[3,"` + id + `",{}],[2,"another",{}]]}`
	}
	url := c.start(t)
	req := pictureRequest(nil)
	var mu sync.Mutex
	seen := map[ImageProgress]bool{}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req.OnProgress = func(p ImageProgress) {
		mu.Lock()
		defer mu.Unlock()
		seen[p] = true
		if len(seen) == 2 {
			cancel()
		}
	}
	_, _ = NewClient(Options{}).GenerateImage(ctx, localProtocol(t, ProtocolComfyUI), at(url), Auth{}, nil, req)
	mu.Lock()
	defer mu.Unlock()
	if !seen[ImageProgress{Ahead: 2}] || !seen[ImageProgress{Done: 0.25}] || len(seen) != 2 {
		t.Fatalf("progress = %+v", seen)
	}
}

func TestComfyCancel(t *testing.T) {
	for name, running := range map[string]bool{"running": true, "waiting": false} {
		t.Run(name, func(t *testing.T) {
			c := &comfy{}
			c.queue = func(id string) string {
				if running {
					return `{"queue_running":[[1,"` + id + `",{}]],"queue_pending":[]}`
				}
				return `{"queue_running":[[1,"other",{}]],"queue_pending":[[2,"` + id + `",{}]]}`
			}
			url := c.start(t)
			isCancelled(t, cancelled(t, ProtocolComfyUI, url, pictureRequest(nil), c.queued))
			if c.body("/queue")["delete"] == nil {
				t.Error("the picture was not taken out of the queue")
			}
			// Another program's picture is never stopped.
			if c.called("POST /interrupt") != running {
				t.Errorf("interrupted = %v, want %v", !running, running)
			}
		})
	}
}

func TestComfyFailures(t *testing.T) {
	run := func(t *testing.T, c *comfy) error {
		t.Helper()
		url := c.start(t)
		_, err := NewClient(Options{}).GenerateImage(context.Background(), localProtocol(t, ProtocolComfyUI), at(url), Auth{}, nil, pictureRequest(nil))
		return err
	}
	t.Run("missing node", func(t *testing.T) {
		failsWith(t, run(t, &comfy{refuse: `{"error":{"type":"missing_node_type","message":"x","details":"","extra_info":{"node_id":"3","class_type":"FancySampler"}},"node_errors":{}}`}),
			"FancySampler", "ComfyUI Manager")
	})
	t.Run("missing model", func(t *testing.T) {
		failsWith(t, run(t, &comfy{refuse: `{"error":{"type":"prompt_outputs_failed_validation","extra_info":{}},"node_errors":{"4":{"class_type":"CheckpointLoaderSimple",
			"errors":[{"type":"value_not_in_list","details":"ckpt_name: 'castle.safetensors' not in []","extra_info":{"input_name":"ckpt_name"}}]}}}`}),
			`no model "castle.safetensors"`, "node 4")
	})
	t.Run("error while running", func(t *testing.T) {
		err := run(t, &comfy{history: `{"outputs":{},"status":{"status_str":"error","completed":false,"messages":[["execution_start",{}],
			["execution_error",{"node_type":"KSampler","exception_message":"out of memory"}]]}}`})
		var upstream *UpstreamError
		if !errors.As(err, &upstream) || upstream.ProviderText() != "out of memory" || !strings.Contains(err.Error(), "KSampler") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("no picture", func(t *testing.T) {
		failsWith(t, run(t, &comfy{history: `{"outputs":{},"status":{"status_str":"success","completed":true}}`}), "Save Image")
	})
	t.Run("lost", func(t *testing.T) {
		before := comfyPatience
		comfyPatience = 20 * time.Millisecond
		defer func() { comfyPatience = before }()
		failsWith(t, run(t, &comfy{queue: func(string) string { return `{"queue_running":[],"queue_pending":[]}` }}), "no longer has this picture")
	})
}

func TestComfyListsAndCheck(t *testing.T) {
	c := &comfy{}
	url := c.start(t)
	client, p, ctx := NewClient(Options{}), localProtocol(t, ProtocolComfyUI), context.Background()
	models, err := client.ListModelsFor(ctx, p, at(url), Auth{}, nil, "image")
	if err != nil || len(models) != 2 || models[0].OwnedBy != "checkpoint" || models[1].ID != "flux.safetensors" || models[1].OwnedBy != ComfyDiffusionModel {
		t.Fatalf("models = %+v, %v", models, err)
	}
	choices, err := client.ListImageChoices(ctx, p, at(url), Auth{}, nil, "")
	if err != nil || len(choices.Samplers) != 2 || len(choices.Schedulers) != 2 {
		t.Fatalf("choices = %+v, %v", choices, err)
	}
	check := func(req *Request) (string, error) { return client.CheckImages(ctx, p, at(url), Auth{}, nil, req) }
	if _, err := check(pictureRequest(nil)); err != nil {
		t.Fatalf("check: %v", err)
	}
	_, err = check(pictureRequest(map[string]any{"sampler": "gone"}))
	failsWith(t, err, `no sampler "gone"`)
	other := pictureRequest(nil)
	other.Model = "gone"
	_, err = check(other)
	failsWith(t, err, `no model "gone"`)
	own := defaultWorkflow().(map[string]any)
	req := pictureRequest(map[string]any{"workflow": own})
	req.Model = WorkflowModel
	own["4"].(map[string]any)["inputs"].(map[string]any)["ckpt_name"] = "castle.safetensors"
	note, err := check(req)
	if err != nil || !strings.Contains(note, "prompt in node 6") || !strings.Contains(note, "negative prompt in node 7") {
		t.Fatalf("note = %q, %v", note, err)
	}
	own["10"] = map[string]any{"class_type": "FancyNode", "inputs": map[string]any{}}
	_, err = check(req)
	failsWith(t, err, "FancyNode")
}

func TestReferencePictures(t *testing.T) {
	client, ctx := NewClient(Options{}), context.Background()
	face := ImageReference{MIME: "image/png", Data: testPicture}
	t.Run("KoboldCpp", func(t *testing.T) {
		var calls recorder
		url := calls.serve(t, func(w http.ResponseWriter, r *http.Request, _ map[string]any) {
			write(w, 200, `{"images":["`+testPicture+`"]}`)
		})
		req := pictureRequest(nil)
		req.References = []ImageReference{face, face}
		result, err := client.GenerateImage(ctx, localProtocol(t, ProtocolKoboldCpp), at(url), Auth{}, nil, req)
		picture(t, result, err)
		has(t, calls.body("/sdapi/v1/txt2img"), map[string]any{"extra_images": []string{face.DataURL(), face.DataURL()}})
	})
	t.Run("SwarmUI", func(t *testing.T) {
		var calls recorder
		url, asked := swarm(t, &calls, `{"image":"data:image/png;base64,`+testPicture+`"}`)
		req := pictureRequest(nil)
		req.References = []ImageReference{face, face}
		result, err := client.GenerateImage(ctx, localProtocol(t, ProtocolSwarmUI), at(url), Auth{}, nil, req)
		picture(t, result, err)
		has(t, <-asked, map[string]any{"promptimages": face.DataURL() + "|" + face.DataURL()})
	})
	t.Run("ComfyUI", func(t *testing.T) {
		workflow := map[string]any{}
		if err := json.Unmarshal([]byte(`{"1":{"class_type":"Any","inputs":{"text":"%prompt%"}},
			"2":{"class_type":"LoadImage","inputs":{"image":"a.png"},"_meta":{"title":"Reference 1"}},
			"3":{"class_type":"LoadImage","inputs":{"image":"pose.png"},"_meta":{"title":"Pose"}},
			"4":{"class_type":"LoadImage","inputs":{"image":"b.png"},"_meta":{"title":"My reference"}},
			"9":{"class_type":"SaveImage","inputs":{}}}`), &workflow); err != nil {
			t.Fatal(err)
		}
		if n := WorkflowReferences(workflow); n != 2 {
			t.Fatalf("references = %d", n)
		}
		c := &comfy{history: comfyDone}
		url := c.start(t)
		req := pictureRequest(map[string]any{"workflow": workflow})
		req.References = []ImageReference{face}
		// A content type of the user's own must not break the upload.
		result, err := client.GenerateImage(ctx, localProtocol(t, ProtocolComfyUI), at(url), Auth{}, map[string]string{"content-type": "application/json"}, req)
		picture(t, result, err)
		if !strings.HasPrefix(c.uploaded, "temp chronicles-") || !strings.HasSuffix(c.uploaded, ".png picture") {
			t.Fatalf("uploaded = %q", c.uploaded)
		}
		graph := c.body("/prompt")["prompt"].(map[string]any)
		for id, want := range map[string]string{"2": "up.png [temp]", "3": "pose.png", "4": "up.png [temp]"} {
			if got := graph[id].(map[string]any)["inputs"].(map[string]any)["image"]; got != want {
				t.Errorf("node %s = %v, want %s", id, got, want)
			}
		}
	})
	t.Run("which nodes", func(t *testing.T) {
		load := func(title string) map[string]any {
			return map[string]any{"class_type": "LoadImage", "inputs": map[string]any{"image": "a.png"}, "_meta": map[string]any{"title": title}}
		}
		for want, workflow := range map[int]map[string]any{0: {"1": load("Load Image"), "2": load("Pose")}, 1: {"1": load("Load Image")}} {
			if got := WorkflowReferences(workflow); got != want {
				t.Errorf("%d references, want %d", got, want)
			}
		}
		if WorkflowReferences(nil) != 0 {
			t.Error("the built-in workflow takes none")
		}
	})
}

// Pictures for the web UI go out one by one, so that a cancelled one that waits
// is never made and no other is stopped for it.
func TestSdapiTakesTurns(t *testing.T) {
	var calls recorder
	var mu sync.Mutex
	made, stopped := []string{}, 0
	first := make(chan struct{})
	url := calls.serve(t, func(w http.ResponseWriter, r *http.Request, body map[string]any) {
		switch r.URL.Path {
		case "/sdapi/v1/txt2img":
			prompt := body["prompt"].(string)
			mu.Lock()
			made = append(made, prompt)
			mu.Unlock()
			if prompt == "one" {
				close(first)
				<-r.Context().Done()
				return
			}
			write(w, 200, `{"images":["`+testPicture+`"]}`)
		case "/sdapi/v1/interrupt":
			mu.Lock()
			stopped++
			mu.Unlock()
			write(w, 200, `{}`)
		default:
			write(w, 200, `{}`)
		}
	})
	type run struct {
		cancel context.CancelFunc
		ahead  chan int
		done   chan error
	}
	start := func(prompt string) run {
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		one := run{cancel, make(chan int, 8), make(chan error, 1)}
		req := pictureRequest(nil)
		req.Typed["prompt"] = prompt
		delete(req.Typed, "style")
		req.OnProgress = func(p ImageProgress) { one.ahead <- p.Ahead }
		go func() {
			_, err := NewClient(Options{}).GenerateImage(ctx, localProtocol(t, ProtocolA1111), at(url), Auth{}, nil, req)
			one.done <- err
		}()
		return one
	}
	one := start("one")
	<-first
	two := start("two")
	if n := <-two.ahead; n != 1 {
		t.Fatalf("ahead of two = %d", n)
	}
	three := start("three")
	if n := <-three.ahead; n != 2 {
		t.Fatalf("ahead of three = %d", n)
	}
	two.cancel()
	isCancelled(t, <-two.done)
	if n := <-three.ahead; n != 1 {
		t.Fatalf("ahead of three = %d", n)
	}
	one.cancel()
	isCancelled(t, <-one.done)
	if err := <-three.done; err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(made, " ") != "one three" || stopped != 1 {
		t.Fatalf("made %v, stopped %d", made, stopped)
	}
}

func editModels() map[string]string {
	return map[string]string{
		"UNETLoader":                            `"unet_name":[["flux.safetensors","edit\\Flux1-dev-Kontext_fp8.safetensors","qwen_image_edit_2511_fp8.safetensors"]],"weight_dtype":[["default"]]`,
		"DualCLIPLoader":                        `"clip_name1":[["clip_l.safetensors","t5xxl_fp16.safetensors","t5xxl_fp8.safetensors"]],"clip_name2":[["clip_l.safetensors","t5xxl_fp16.safetensors","t5xxl_fp8.safetensors"]],"type":[["flux"]]`,
		"CLIPLoader":                            `"clip_name":[["qwen_2.5_vl_7b_fp8_scaled.safetensors"]],"type":[["qwen_image"]]`,
		"VAELoader":                             `"vae_name":[["ae.safetensors","qwen_image_vae.safetensors"]]`,
		"EmptySD3LatentImage":                   `"width":["INT",{}]`,
		"ConditioningZeroOut":                   `"conditioning":["CONDITIONING"]`,
		"FluxGuidance":                          `"guidance":["FLOAT",{}]`,
		"TextEncodeQwenImageEditPlus":           `"prompt":["STRING",{}]`,
		"ModelSamplingAuraFlow":                 `"shift":["FLOAT",{}]`,
		"CFGNorm":                               `"strength":["FLOAT",{}]`,
		"FluxKontextMultiReferenceLatentMethod": `"reference_latents_method":[["index_timestep_zero"]]`,
	}
}

func TestComfyEditModels(t *testing.T) {
	client, ctx := NewClient(Options{}), context.Background()
	const kontext, qwen = `edit\Flux1-dev-Kontext_fp8.safetensors`, "qwen_image_edit_2511_fp8.safetensors"
	face := ImageReference{MIME: "image/png", Data: testPicture}
	run := func(t *testing.T, model string, refs int) func(id string) map[string]any {
		t.Helper()
		c := &comfy{history: strings.Replace(comfyDone, `"9":`, `"picture":`, 1), files: editModels()}
		url := c.start(t)
		req := pictureRequest(nil)
		req.Model = model
		for range refs {
			req.References = append(req.References, face)
		}
		result, err := client.GenerateImage(ctx, localProtocol(t, ProtocolComfyUI), at(url), Auth{}, nil, req)
		picture(t, result, err)
		graph := c.body("/prompt")["prompt"].(map[string]any)
		for id, node := range graph {
			for input, value := range node.(map[string]any)["inputs"].(map[string]any) {
				if to, ok := value.([]any); ok && graph[to[0].(string)] == nil {
					t.Errorf("%s.%s leads to %v, which is not there", id, input, to[0])
				}
			}
		}
		return func(id string) map[string]any {
			node, _ := graph[id].(map[string]any)
			inputs, _ := node["inputs"].(map[string]any)
			return inputs
		}
	}
	t.Run("Kontext", func(t *testing.T) {
		node := run(t, kontext, 2)
		has(t, node("model"), map[string]any{"unet_name": kontext})
		has(t, node("clip"), map[string]any{"clip_name1": "clip_l.safetensors", "clip_name2": "t5xxl_fp8.safetensors", "type": "flux"})
		has(t, node("vae"), map[string]any{"vae_name": "ae.safetensors"})
		has(t, node("text"), map[string]any{"text": "a castle, ink drawing"})
		has(t, node("size"), map[string]any{"width": 832, "height": 1216})
		// The connection's CFG would burn the picture.
		has(t, node("sampler"), map[string]any{"cfg": 1, "steps": 20, "sampler_name": "euler"})
		has(t, node("reference1"), map[string]any{"image": "up.png [temp]"})
		if node("reference2") != nil {
			t.Error("Kontext takes one picture")
		}
	})
	t.Run("Kontext without avatars", func(t *testing.T) {
		if node := run(t, kontext, 0); node("shown") != nil || node("reference1") != nil {
			t.Error("a step for a reference is left")
		}
	})
	t.Run("Qwen", func(t *testing.T) {
		node := run(t, qwen, 2)
		has(t, node("positive_text"), map[string]any{"prompt": "a castle, ink drawing", "image1": []any{"reference1", 0}, "image2": []any{"reference2", 0}})
		has(t, node("negative_text"), map[string]any{"prompt": "blurry"})
		has(t, node("sampler"), map[string]any{"cfg": 5.5})
	})
	t.Run("list and check", func(t *testing.T) {
		c := &comfy{files: editModels()}
		url, p := c.start(t), localProtocol(t, ProtocolComfyUI)
		models, err := client.ListModelsFor(ctx, p, at(url), Auth{}, nil, "image")
		if err != nil {
			t.Fatal(err)
		}
		for _, model := range models {
			want := map[string]int{kontext: 1, qwen: 3}[model.ID]
			if got := model.ReferenceImages; (model.OwnedBy == ComfyEditModel) != (want > 0) || want > 0 && *got != want {
				t.Errorf("%s: %s, %v", model.ID, model.OwnedBy, got)
			}
		}
		for _, model := range []string{kontext, qwen} {
			req := pictureRequest(nil)
			req.Model = model
			if _, err := client.CheckImages(ctx, p, at(url), Auth{}, nil, req); err != nil {
				t.Errorf("%s: %v", model, err)
			}
		}
		c.files["VAELoader"] = `"vae_name":[["other.safetensors"]]`
		req := pictureRequest(nil)
		req.Model = qwen
		_, err = client.CheckImages(ctx, p, at(url), Auth{}, nil, req)
		failsWith(t, err, "Qwen Image Edit needs the VAE", "qwen_image_vae")
	})
}
