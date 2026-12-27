package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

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

func TestAutomaticPictureFollowsEveryNthReply(t *testing.T) {
	f := newAutoImageFixture(t, cachePrices(0.01))
	chatID := f.newChat(t, "auto")
	f.partyFlowJob(t, chatID, "send", map[string]any{"text": "One."}, "s1")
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

	// A new reply takes the old one's picture away and gets its own.
	resp, _ := f.openActionSSE(t, chatID, "regenerate", map[string]any{}, "r1")
	var deleted []string
	for _, fr := range readE2EFrames(t, resp, nil) {
		if fr.Event == "artifact" {
			if p := e2eFrameData[generation.ArtifactPayload](t, fr); p.Kind == "image_deleted" {
				deleted = append(deleted, p.Row.(map[string]any)["id"].(string))
			}
		}
	}
	if len(deleted) != 1 || deleted[0] != first.ID {
		t.Fatalf("pictures named as deleted = %v, want %s", deleted, first.ID)
	}
	e2eWaitFor(t, 5*time.Second, "the new picture", func() bool {
		images := f.httpState(t, chatID).Images
		return len(images) == 1 && images[0].ID != first.ID && images[0].Status == "ready"
	})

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
