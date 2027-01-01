package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
)

// newAutoImageFixture answers every text call with a numbered reply and every
// image call with a picture. The chat connection knows its cache prices.
func newAutoImageFixture(t *testing.T, scroll map[string]any) *e2eFixture {
	f := newPictureFixture(t, scroll)
	for i := range 20 {
		f.queueTexts(fmt.Sprintf("Answer %d.", i+1))
	}
	return f
}

// newPictureFixture is newAutoImageFixture without any replies in store.
func newPictureFixture(t *testing.T, scroll map[string]any) *e2eFixture {
	f := newE2EFixture(t)
	png := base64.StdEncoding.EncodeToString([]byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"))
	pictures := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[{"b64_json":%q}],"usage":{"input_tokens":7,"output_tokens":90,"total_tokens":97}}`, png)
	}))
	t.Cleanup(pictures.Close)
	api, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "Pictures", Protocol: "openai", BaseURL: pictures.URL, EndpointMode: "api", AuthMode: "bearer"})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{Name: "pictures", Type: "image", APIID: api.ID, Model: "img", ContextSize: 4096})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := f.sp.Profile.Get(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Profile.Patch(f.ctx, snap.Revision, map[string]any{
		"image.connection_id": conn.ID, "image.text_connection_id": f.conn.ID, "image.auto_every": 2,
	}, nil); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(scroll)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.sp.Providers.UpdateConnection(f.ctx, f.conn.ID, f.conn.Revision, provider.ConnectionPatch{Scroll: raw}); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *e2eFixture) readyImages(t *testing.T, chatID string, n int) []httpapi.ChatImageResponse {
	t.Helper()
	var images []httpapi.ChatImageResponse
	defer func() {
		if t.Failed() {
			t.Logf("images: %+v", images)
		}
	}()
	e2eWaitFor(t, 5*time.Second, fmt.Sprintf("%d ready images", n), func() bool {
		images = f.httpState(t, chatID).Images
		for _, img := range images {
			if img.Status != "ready" {
				return false
			}
		}
		return len(images) == n
	})
	return images
}

func (f *e2eFixture) messages(i int) string {
	var out strings.Builder
	raw, _ := f.fake.RequestAt(i).Body["messages"].([]any)
	for _, m := range raw {
		msg := m.(map[string]any)
		fmt.Fprintf(&out, "%v: %v\n", msg["role"], msg["content"])
	}
	return out.String()
}

func cachePrices(read float64) map[string]any {
	return map[string]any{"cache": map[string]any{"billing_mode": "payg", "override": map[string]any{
		"pricing": map[string]any{"input_cost_per_token": 1.0, "cache_read_input_cost_per_token": read},
	}}}
}

func (f *e2eFixture) newestReply(t *testing.T, chatID string) chat.Row {
	t.Helper()
	rows := f.dbRows(t, chatID)
	return rows[len(rows)-1]
}

func TestAutomaticPictureFollowsEveryNthReply(t *testing.T) {
	f := newAutoImageFixture(t, cachePrices(0.01))
	chatID := f.newChat(t, "auto")
	// Long enough for a provider to cache it.
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "One." + strings.Repeat(" The road goes on.", 400)}, "s1")
	if got := f.fake.RequestCount(); got != 1 {
		t.Fatalf("requests after the first reply = %d, want no picture yet", got)
	}
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Two."}, "s2")
	first := f.readyImages(t, chatID, 1)[0]
	rows := f.dbRows(t, chatID)
	reply := rows[len(rows)-1]
	if first.ReplyRowID != reply.ID || first.Origin != "scene" || first.Prompt != "Answer 3." ||
		first.AnchorTurnID == nil || *first.AnchorTurnID != rows[len(rows)-2].ID {
		t.Fatalf("picture = %+v, reply %s", first, reply.ID)
	}

	// The picture is in the usage list beside the call that wrote its prompt.
	overview, err := f.sp.Usage.Overview(f.ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if call := overview.Calls[0]; overview.Totals.Images != 1 || call.Purpose != "image" || call.Images != 1 || call.JobID == "" || call.PromptTokens != 7 {
		t.Fatalf("usage = %+v", overview)
	}

	// The prompt writer starts with what the reply already sent.
	sent, asked := f.messages(1), f.messages(2)
	prefix := sent[:strings.Index(sent, "One.")] + "One."
	if !strings.HasPrefix(asked, prefix) || !strings.Contains(asked, "Answer 2.") || !strings.Contains(asked[len(prefix):], "image generation") {
		t.Fatalf("prompt request does not extend the reply's\nreply: %s\npicture: %s", sent, asked)
	}

	// A new version of the reply gets its own picture and the old one keeps its.
	f.partyFlowJob(t, chatID, "regenerate", map[string]any{}, "r1")
	pair := f.readyImages(t, chatID, 2)
	second := pair[0]
	if second.ID == first.ID {
		second = pair[1]
	}
	reply = f.newestReply(t, chatID)
	if len(reply.Variants) != 2 || !slices.Equal(reply.Meta.Pictures, []string{second.ID}) {
		t.Fatalf("new version = %+v, want picture %s", reply, second.ID)
	}
	old, err := f.sp.Chat.SelectVariant(f.ctx, chatID, reply.ID, reply.Revision, 0)
	if err != nil || !slices.Equal(old.Meta.Pictures, []string{first.ID}) {
		t.Fatalf("old version = %+v (%v), want picture %s", old, err, first.ID)
	}

	// A continued or edited text keeps the picture.
	edited, err := f.sp.Chat.EditRow(f.ctx, chatID, old.ID, old.Revision, "Answer 2, edited.")
	if err != nil || !slices.Equal(edited.Meta.Pictures, []string{first.ID}) {
		t.Fatalf("edited = %+v (%v)", edited, err)
	}

	// The picture of a deleted version leaves the story with the next reply; the
	// gallery keeps it.
	if _, err := f.sp.Chat.RemoveVariant(f.ctx, chatID, edited.ID, edited.Revision, 0); err != nil {
		t.Fatal(err)
	}
	resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{}, "r2")
	var removed, queued []string
	for _, fr := range readE2EFrames(t, resp, nil) {
		if fr.Event == "artifact" {
			if p := e2eFrameData[generation.ArtifactPayload](t, fr); p.Kind == "image" && p.Row.(map[string]any)["removed"] == true {
				removed = append(removed, p.Row.(map[string]any)["id"].(string))
			} else if p.Kind == "action" {
				queued = append(queued, p.Row.(map[string]any)["type"].(string))
			}
		}
	}
	if !slices.Equal(removed, []string{first.ID}) {
		t.Fatalf("pictures named as removed = %v, want %s", removed, first.ID)
	}
	// The stream names the picture's action, which nobody posted.
	if !slices.Equal(queued, []string{"image"}) {
		t.Fatalf("actions named = %v", queued)
	}
	f.readyImages(t, chatID, 3)

	// A chat can switch the profile's rule off.
	f.patchSettings(t, chatID, map[string]any{"image.auto_every": 0})
	before := f.fake.RequestCount()
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Three."}, "s3")
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Four."}, "s4")
	if got := f.fake.RequestCount() - before; got != 2 {
		t.Fatalf("requests = %d, want two replies and no picture", got)
	}
}

func TestPicturePromptStaysSeparateWhenSharingCostsMoreOrIsUnknown(t *testing.T) {
	for name, scroll := range map[string]map[string]any{
		"no discount":    cachePrices(1),
		"unknown prices": {"cache": map[string]any{"billing_mode": "payg"}},
		"subscription": {"cache": map[string]any{"billing_mode": "subscription", "override": map[string]any{
			"pricing": map[string]any{"input_cost_per_token": 1.0, "cache_read_input_cost_per_token": 0.01}}}},
	} {
		t.Run(name, func(t *testing.T) {
			f := newAutoImageFixture(t, scroll)
			chatID := f.newChat(t, "separate")
			f.partyFlowJob(t, chatID, "send", map[string]any{"text": "One."}, "s1")
			f.partyFlowJob(t, chatID, "send", map[string]any{"text": "Two."}, "s2")
			f.readyImages(t, chatID, 1)
			if asked := f.messages(2); strings.Contains(asked, "World rules") || !strings.Contains(asked, "Answer 2.") {
				t.Fatalf("picture prompt = %s", asked)
			}
		})
	}
}

// A chat picture goes into a gallery with its tags and how it was made.
func TestSaveChatPictureToGallery(t *testing.T) {
	f := newAutoImageFixture(t, cachePrices(1))
	chatID := f.newChat(t, "save")
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "One."}, "s1")
	prompt := strings.Repeat("a long view of the harbor ", 40)
	f.partyFlowJob(t, chatID, "image", map[string]any{"mode": "raw", "prompt": prompt, "tags": []string{"harbor"}, "seed": 7}, "i1")
	made := f.readyImages(t, chatID, 1)[0]
	if made.ShortID != "harbor-1" {
		t.Fatalf("picture = %+v", made)
	}
	sheet, err := f.sp.Characters.Create(f.ctx, character.SheetInput{Name: "Mara"})
	if err != nil {
		t.Fatal(err)
	}
	asset, err := f.sp.Images.SaveToGallery(f.ctx, chatID, made.ID, "character", sheet.ID, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if asset.ShortID != "harbor-1" || !slices.Equal(asset.Tags, []string{"harbor"}) || asset.Made == nil ||
		asset.Made.Prompt != strings.TrimSpace(prompt) || asset.Made.Seed != 7 || asset.Made.Model != "img" {
		t.Fatalf("asset = %+v, made %+v", asset, asset.Made)
	}
	// An archive keeps it.
	files, err := f.sp.Media.ExportAssets(f.ctx, "character", sheet.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	if manifest := string(files[len(files)-1].Data); !strings.Contains(manifest, `"seed": 7`) {
		t.Fatalf("manifest = %s", manifest)
	}
	// With tags of its own, in front of the others.
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/chats/"+chatID+"/images/"+made.ID+"/gallery",
		map[string]any{"entity_kind": "character", "entity_id": sheet.ID, "tags": []string{"expression:joy"}, "avatar": true})
	resp.expect(t, http.StatusOK)
	all, err := f.sp.Media.List(f.ctx, "character", sheet.ID)
	if err != nil || len(all) != 2 || !slices.Equal(all[0].Tags, []string{"expression:joy"}) || all[1].ID != asset.ID {
		t.Fatalf("gallery = %+v, %v", all, err)
	}
}
