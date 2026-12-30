package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/universe"
)

// referenceStudio is a simulated image provider that keeps what it was sent.
type referenceStudio struct {
	mu    sync.Mutex
	paths []string
	sent  []map[string]any
}

func (s *referenceStudio) last() (string, map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.sent) == 0 {
		return "", nil
	}
	return s.paths[len(s.paths)-1], s.sent[len(s.sent)-1]
}

// newReferenceStudio makes a connection of protocol the profile's image
// connection. models is what its image list answers.
func (f *e2eFixture) newReferenceStudio(t *testing.T, protocol, model, models, options string) (*referenceStudio, provider.Connection) {
	t.Helper()
	studio := &referenceStudio{}
	picture := base64.StdEncoding.EncodeToString(entityMediaTestPNG(t))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, models)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		studio.mu.Lock()
		studio.paths, studio.sent = append(studio.paths, r.URL.Path), append(studio.sent, body)
		studio.mu.Unlock()
		fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, picture)
	}))
	t.Cleanup(server.Close)
	api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "Studio " + protocol, Protocol: protocol, BaseURL: server.URL, EndpointMode: "api", AuthMode: "bearer"})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{Name: "studio " + protocol, Type: "image", APIID: api.ID, Model: model, ContextSize: 4096, Options: json.RawMessage(options)})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, snap.Revision, map[string]any{"image.connection_id": conn.ID}, nil); err != nil {
		t.Fatal(err)
	}
	return studio, conn
}

// harborChat is a party chat with Tom, a library character, in a universe that
// comes with Mira; both have an avatar. Ida has none.
func (f *e2eFixture) harborChat(t *testing.T) (chatID, cardID, tomID string) {
	t.Helper()
	card, err := f.sp.Universes.Create(f.ctx, universe.CardInput{Name: "Harbor", Data: universe.CardData{
		Scenarios:  []universe.Scenario{{Name: "night", Greetings: []string{"Hello."}}},
		Characters: []universe.Character{{Key: "mira", SheetInput: character.SheetInput{Name: "Mira"}}, {Key: "ida", SheetInput: character.SheetInput{Name: "Ida"}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	tom, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Tom"})
	if err != nil {
		t.Fatal(err)
	}
	for kind, id := range map[string]string{"character": tom.ID, "universe": card.ID + ".mira"} {
		if _, err := f.sp.Media.Add(f.ctx, kind, id, entityMediaTestPNG(t), nil, ""); err != nil {
			t.Fatal(err)
		}
	}
	chatID, _ = f.newPartyChatIn(t, "harbor", card.ID, "")
	f.putParty(t, chatID, "parallel", "grouped", []map[string]any{e2ePartyMember("Tom", tom.ID, true, []string{"probability:0"})})
	return chatID, card.ID, tom.ID
}

func (f *e2eFixture) pictureAvatars(t *testing.T, body map[string]any) string {
	t.Helper()
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/media/picture-avatars", body)
	resp.expect(t, http.StatusOK)
	var out httpapi.PictureAvatarsResponse
	resp.decode(t, &out)
	names := []string{}
	for _, avatar := range out.Avatars {
		names = append(names, avatar.Name)
	}
	return strings.Join(names, ",")
}

const whoIsWho = "\nThe attached pictures show how characters look: picture 1 is Tom, picture 2 is Mira."

func TestAvatarsGoAlongAsReferences(t *testing.T) {
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(entityMediaTestPNG(t))
	for _, tc := range []struct {
		protocol, model, models, path string
		urls                          func(body map[string]any) []any
	}{
		{"openrouter", "pic", `{"data":[{"id":"pic","architecture":{"input_modalities":["text","image"]},"supported_parameters":{"input_references":{"type":"range","min":0,"max":3}}}]}`,
			"/images/generations", func(body map[string]any) []any {
				var urls []any
				for _, part := range body["input_references"].([]any) {
					urls = append(urls, part.(map[string]any)["image_url"].(map[string]any)["url"])
				}
				return urls
			}},
		{"nanogpt", "pic", `{"data":[{"id":"pic","category":"image","architecture":{"input_modalities":["text","image"]},"capabilities":{"image_to_image":true},"supported_parameters":{"max_input_images":4}}]}`,
			"/api/v1/images/generations", func(body map[string]any) []any { return body["imageDataUrls"].([]any) }},
		{"openai", "gpt-image-2", `{"data":[{"id":"gpt-image-2"}]}`,
			"/images/edits", func(body map[string]any) []any {
				if body["response_format"] != nil || body["style"] != nil {
					t.Errorf("a GPT image model refuses these: %v", body)
				}
				var urls []any
				for _, part := range body["images"].([]any) {
					urls = append(urls, part.(map[string]any)["image_url"])
				}
				return urls
			}},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			f := newPictureFixture(t, nil)
			studio, _ := f.newReferenceStudio(t, tc.protocol, tc.model, tc.models, `{"send_avatars":true}`)
			chatID, _, _ := f.harborChat(t)
			f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "Mira and Tom and Ida on the pier"}, "both")
			img := f.readyImages(t, chatID, 1)[0]
			path, body := studio.last()
			if !strings.HasSuffix(path, tc.path) || !strings.HasSuffix(body["prompt"].(string), whoIsWho) {
				t.Fatalf("%s %v", path, body)
			}
			urls := tc.urls(body)
			if len(urls) != 2 || urls[0] != dataURL || urls[1] != dataURL {
				t.Fatalf("references = %v", urls)
			}
			// The kept prompt is the user's, and the call record has no picture data.
			if strings.Contains(img.Prompt, "attached") {
				t.Fatalf("kept prompt = %q", img.Prompt)
			}
			usage, err := f.sp.Usage.Overview(f.ctx, chatID)
			if err != nil || len(usage.Calls) == 0 {
				t.Fatalf("calls = %+v, %v", usage, err)
			}
			call, err := f.sp.Usage.Detail(f.ctx, chatID, usage.Calls[0].ID)
			if request := string(call.Request); err != nil || !strings.Contains(request, ";base64,...") || strings.Contains(request, dataURL) {
				t.Fatalf("kept request = %s, %v", request, err)
			}
		})
	}
}

func TestAvatarsStayUnlessSwitchedOn(t *testing.T) {
	f := newPictureFixture(t, nil)
	studio, _ := f.newReferenceStudio(t, "openai", "pic", `{"data":[]}`, `{}`)
	chatID, _, _ := f.harborChat(t)
	if got := f.pictureAvatars(t, map[string]any{"chat_id": chatID, "prompt": "Tom and Mira"}); got != "" {
		t.Fatalf("would send %q", got)
	}
	f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "Tom and Mira"}, "off")
	if path, body := studio.last(); path != "/images/generations" || body["images"] != nil || body["prompt"] != "Tom and Mira" {
		t.Fatalf("%s %v", path, body)
	}
}

// An avatar taken out stays out when the picture is made again, a raw prompt
// takes none, and the model's own maximum holds.
func TestAvatarsLeftOut(t *testing.T) {
	f := newPictureFixture(t, nil)
	studio, _ := f.newReferenceStudio(t, "openrouter", "one", `{"data":[
		{"id":"one","architecture":{"input_modalities":["text","image"]},"supported_parameters":{"input_references":{"min":0,"max":1}}},
		{"id":"none","architecture":{"input_modalities":["text"]},"supported_parameters":{"size":{"type":"boolean"}}}]}`, `{"send_avatars":true}`)
	chatID, cardID, tomID := f.harborChat(t)
	ask := map[string]any{"chat_id": chatID, "prompt": "Tom and Mira"}
	if got := f.pictureAvatars(t, ask); got != "Tom" {
		t.Fatalf("would send %q", got)
	}
	without := []string{"character:" + tomID}
	ask["without_avatars"] = without
	if got := f.pictureAvatars(t, ask); got != "Mira" {
		t.Fatalf("without Tom it would send %q", got)
	}
	f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "Tom and Mira", "without_avatars": without}, "1")
	img := f.readyImages(t, chatID, 1)[0]
	f.partyFlowJob(t, chatID, "image.regenerate", map[string]any{"image_id": img.ID, "overrides": map[string]any{}}, "2")
	f.readyImages(t, chatID, 2)
	studio.mu.Lock()
	for i, body := range studio.sent {
		if !strings.HasSuffix(body["prompt"].(string), "look: picture 1 is Mira.") {
			t.Errorf("request %d: %v", i, body["prompt"])
		}
	}
	studio.mu.Unlock()
	f.partyFlowJob(t, chatID, "image", map[string]any{"prompt": "Tom", "mode": "raw"}, "3")
	if _, body := studio.last(); body["prompt"] != "Tom" || body["input_references"] != nil {
		t.Fatalf("raw = %v", body)
	}
	f.submitAction(t, chatID, "image", map[string]any{"prompt": "Tom", "without_avatars": []string{"Tom"}}, "4").expect(t, http.StatusBadRequest)

	// A card's picture takes its own avatar, a universe's those of the
	// characters its prompt names.
	for _, one := range []struct{ kind, id, prompt, want string }{
		{"character", tomID, "a smile", "Tom"},
		{"universe", cardID + ".mira", "a smile", "Mira"},
		{"universe", cardID, "the pier", ""},
		{"universe", cardID, "Mira on the pier", "Mira"},
	} {
		if got := f.pictureAvatars(t, map[string]any{"entity_kind": one.kind, "entity_id": one.id, "prompt": one.prompt}); got != one.want {
			t.Errorf("%+v: would send %q", one, got)
		}
	}
	f.h.jsonReq(t, f.client, http.MethodPost, "/characters/"+tomID+"/actions",
		map[string]any{"type": "image.generate", "payload": map[string]any{"prompt": "a smile", "mode": "raw"}}, map[string]string{"Idempotency-Key": "card"}).expect(t, http.StatusAccepted)
	e2eWaitFor(t, 5*time.Second, "the card's picture", func() bool {
		assets, err := f.sp.Media.List(f.ctx, "character", tomID)
		return err == nil && len(assets) == 2
	})
	if _, body := studio.last(); body["prompt"] != "a smile\nThe attached pictures show how characters look: picture 1 is Tom." || len(body["input_references"].([]any)) != 1 {
		t.Fatalf("card = %v", body)
	}

	_, none := f.newReferenceStudio(t, "nanogpt", "none", `{"data":[{"id":"none","architecture":{"input_modalities":["text"]},"supported_parameters":{"max_images":4}}]}`, `{"send_avatars":true}`)
	if limit, err := f.sp.Providers.ReferenceLimit(f.ctx, none.ID); err != nil || limit != 0 {
		t.Fatalf("a model without references: %d, %v", limit, err)
	}
}
