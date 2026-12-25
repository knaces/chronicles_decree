package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
)

// Speech that ends while a reply is regenerated keeps the audio of the rows the
// regenerate may still put back.
func TestSpeechKeepsAudioOfARowBeingRegenerated(t *testing.T) {
	f := newSpeechFixture(t)
	chatID := f.newChat(t, "beside")
	f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "First answer."}}})
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Hello."}, "s1")
	rows := f.dbRows(t, chatID)
	question, reply := rows[len(rows)-2], rows[len(rows)-1]
	if _, asked := f.speak(t, chatID, reply.ID, "a1"); len(asked) != 1 {
		t.Fatalf("asked %+v", asked)
	}

	gate := newE2EGate()
	defer gate.Close()
	f.fake.Queue(e2eReply{BeforeFirst: gate, Events: []e2eEvent{{Kind: "text", Text: "Second."}}})
	f.submitAction(t, chatID, "regenerate", map[string]any{}, "r1").expect(t, http.StatusAccepted)
	e2eWaitFor(t, 5*time.Second, "the old reply to make room", func() bool {
		return len(f.dbRows(t, chatID)) == len(rows)-1
	})
	f.speak(t, chatID, question.ID, "a2") // ends beside the running regenerate
	f.submitAction(t, chatID, "cancel", map[string]any{}, "c1").expect(t, http.StatusAccepted)
	e2eWaitFor(t, 5*time.Second, "the old reply to return", func() bool {
		got := f.dbRows(t, chatID)
		return len(got) == len(rows) && got[len(got)-1].ID == reply.ID
	})
	if _, asked := f.speak(t, chatID, reply.ID, "a3"); len(asked) != 0 {
		t.Fatalf("the restored reply was paid for again: %+v", asked)
	}
}

// Deleting a chat stops the call that reads it aloud and leaves no files.
func TestDeletingAChatStopsItsSpeech(t *testing.T) {
	f := newSpeechFixture(t)
	chatID := f.newChat(t, "gone")
	row := f.appendRow(t, chatID, chat.RowInput{Role: "assistant", Text: "Hello."})
	started, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	defer once.Do(func() { close(release) })
	f.answer = func(w http.ResponseWriter) {
		close(started)
		<-release
		_, _ = io.WriteString(w, "ID3 sound")
	}
	resp := f.submitAction(t, chatID, "speech", map[string]any{"row_id": row.ID}, "s1")
	resp.expect(t, http.StatusAccepted)
	var act httpapi.ActionResponse
	resp.decode(t, &act)
	<-started
	current, err := f.sp.Chat.Get(f.ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.sp.Chat.Delete(f.ctx, chatID, current.Revision); err != nil {
		t.Fatal(err)
	}
	e2eWaitFor(t, 5*time.Second, "the speech job to be cancelled", func() bool {
		job, err := f.sp.Generation.GetJob(f.ctx, act.JobID)
		return err == nil && job.State == "cancelled"
	})
	dir := filepath.Join(f.h.userDir(f.sp.AccountID), "media", "audio", chatID)
	if files, err := os.ReadDir(dir); err == nil && len(files) > 0 {
		t.Fatalf("files left: %v", files)
	}
}

func TestVoicePreview(t *testing.T) {
	f := newSpeechFixture(t)
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	connID := snap.Values["speech"].(map[string]any)["connection_id"].(string)
	submit := func(payload map[string]any, key string) *apiResponse {
		return f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions",
			map[string]any{"type": "speech.preview", "payload": payload}, map[string]string{"Idempotency-Key": key})
	}
	preview := func(payload map[string]any, key string) (httpapi.JobResponse, string) {
		resp := submit(payload, key)
		resp.expect(t, http.StatusAccepted)
		var act httpapi.ActionResponse
		resp.decode(t, &act)
		job := e2eWaitJobView(t, f.e2eFixture, act, 5*time.Second)
		done, err := f.sp.Generation.GetAction(f.ctx, generation.Owner{Kind: generation.OwnerGuided}, act.ID)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := done.Outcome["audio_id"].(string)
		return job, id
	}

	job, id := preview(map[string]any{"connection_id": connID, "voice": "bella", "text": "Good evening."}, "p1")
	bytes := f.h.jsonReq(t, f.client, http.MethodGet, "/speech/previews/"+id+"/bytes", nil, map[string]string{"Range": "bytes=4-"})
	if job.Kind != "tts" || bytes.Status != http.StatusPartialContent || string(bytes.Body) != "sound" || bytes.Header.Get("Content-Type") != "audio/mpeg" {
		t.Fatalf("job %+v, bytes %d %q", job, bytes.Status, bytes.Body)
	}
	// Every click is a call, and an empty voice is the connection's own.
	preview(map[string]any{"connection_id": connID}, "p2")
	if len(f.bodies) != 2 || f.bodies[0]["voice"] != "bella" || f.bodies[0]["input"] != "Good evening." || f.bodies[1]["voice"] != "default" || f.bodies[1]["input"] == "" {
		t.Fatalf("requests = %+v", f.bodies)
	}
	totals, err := f.sp.Usage.Totals(f.ctx, "")
	if err != nil || totals.Calls != 2 || totals.InputChars < len("Good evening.") {
		t.Fatalf("usage = %+v, %v", totals, err)
	}

	submit(map[string]any{}, "b1").expect(t, http.StatusBadRequest)
	submit(map[string]any{"connection_id": connID, "text": strings.Repeat("a", 301)}, "b2").expect(t, http.StatusBadRequest)
	submit(map[string]any{"connection_id": f.conn.ID}, "b3").expect(t, http.StatusBadRequest) // a chat model
	submit(map[string]any{"connection_id": "nope"}, "b4").expect(t, http.StatusNotFound)
	f.h.jsonReq(t, f.client, http.MethodGet, "/speech/previews/nope/bytes", nil).expect(t, http.StatusNotFound)
}

func TestModelListFollowsTheConnectionType(t *testing.T) {
	f := newE2EFixture(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, map[string]string{
			"/r/models":                          `{"data":[{"id":"chat"}]}`,
			"/r/models?output_modalities=image":  `{"data":[{"id":"picture","architecture":{"output_modalities":["image"]}}]}`,
			"/r/models?output_modalities=speech": `{"data":[{"id":"voice","architecture":{"output_modalities":["speech"]},"pricing":{"prompt":"0.000001"}}]}`,
			"/n/api/v1/models?detailed=true":     `{"data":[{"id":"chat"}]}`,
			"/n/api/v1/image-models":             `{"data":[{"id":"picture","category":"image","pricing":{"per_image":{"1k":0.1}}}]}`,
			"/n/api/v1/audio-models?type=tts":    `{"data":[{"id":"song","category":"audio_music"},{"id":"voice","category":"audio_tts","capabilities":{"text_to_speech":true}}]}`,
			"/o/models":                          `{"data":[{"id":"kokoro"}]}`,
		}[r.URL.RequestURI()])
	}))
	t.Cleanup(server.Close)
	for base, protocol := range map[string]string{"/r": "openrouter", "/n": "nanogpt", "/o": "openai"} {
		api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "m" + protocol, Protocol: protocol, BaseURL: server.URL + base, EndpointMode: "api", AuthMode: "bearer"})
		if err != nil {
			t.Fatal(err)
		}
		for typ, want := range map[string]string{"": "chat", "chat": "chat", "image": "picture", "tts": "voice"} {
			if protocol == "openai" {
				want = "kokoro"
			}
			resp := f.h.jsonReq(t, f.client, http.MethodGet, "/apis/"+api.ID+"/models?type="+typ, nil)
			resp.expect(t, http.StatusOK)
			var got httpapi.ModelsResponse
			resp.decode(t, &got)
			if len(got.Models) != 1 || got.Models[0].ID != want || got.Models[0].InputCostPerMillion != 0 ||
				(want == "voice") != (got.Models[0].Mode == "audio_speech") {
				t.Fatalf("%s %q models = %+v, want %s", protocol, typ, got.Models, want)
			}
		}
		f.h.jsonReq(t, f.client, http.MethodGet, "/apis/"+api.ID+"/models?type=video", nil).expect(t, http.StatusBadRequest)
	}
}

func TestVoiceListReadsEveryProviderShape(t *testing.T) {
	f := newE2EFixture(t)
	status, body, asked := http.StatusOK, "", ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.RequestURI()
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(server.Close)
	list := func(protocol, base string) *apiResponse {
		t.Helper()
		api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "v", Protocol: protocol, BaseURL: server.URL + base, EndpointMode: "api", AuthMode: "bearer"})
		if err != nil {
			t.Fatal(err)
		}
		return f.h.jsonReq(t, f.client, http.MethodGet, "/apis/"+api.ID+"/voices?model=m%2F1", nil)
	}
	for name, tc := range map[string]struct {
		protocol, base, body, path string
		status                     int
		want                       []httpapi.VoiceDTO
	}{
		"names":      {"openai", "/v1", `{"voices":["a","b","a",""]}`, "/v1/audio/voices", 200, []httpapi.VoiceDTO{{ID: "a"}, {ID: "b"}}},
		"objects":    {"openai", "/v1", `{"voices":[{"id":"a","name":"a","overall_grade":"A"},{"id":"x1","name":"Ann"}]}`, "/v1/audio/voices", 200, []httpapi.VoiceDTO{{ID: "a"}, {ID: "x1", Name: "Ann"}}},
		"openrouter": {"openrouter", "/api/v1", `{"data":[{"id":"m/0","supported_voices":["no"]},{"id":"m/1","supported_parameters":["speed"],"supported_voices":["nova"]}]}`, "/api/v1/models?output_modalities=speech", 200, []httpapi.VoiceDTO{{ID: "nova"}}},
		"no voices":  {"openrouter", "/api/v1", `{"data":[{"id":"m/1","supported_parameters":[],"supported_voices":null}]}`, "/api/v1/models?output_modalities=speech", 200, []httpapi.VoiceDTO{}},
		"nanogpt":    {"nanogpt", "", `{"data":[{"id":"m/1","supported_parameters":{"max_chars":9,"voices":["Eve"]}}]}`, "/api/v1/audio-models?type=tts", 200, []httpapi.VoiceDTO{{ID: "Eve"}}},
		"no list":    {"openai", "/v1", `{"detail":"Not Found"}`, "/v1/audio/voices", 404, []httpapi.VoiceDTO{}},
	} {
		t.Run(name, func(t *testing.T) {
			status, body = tc.status, tc.body
			resp := list(tc.protocol, tc.base)
			resp.expect(t, http.StatusOK)
			var got httpapi.VoicesResponse
			resp.decode(t, &got)
			if asked != tc.path || !reflect.DeepEqual(got.Voices, tc.want) {
				t.Fatalf("asked %s, voices %+v, want %s %+v", asked, got.Voices, tc.path, tc.want)
			}
		})
	}
	status, body = http.StatusUnauthorized, `{"error":"bad key"}`
	if resp := list("openai", "/v1"); resp.Status < 400 {
		t.Fatalf("a refused key gave %d", resp.Status)
	}
}
