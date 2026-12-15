package chat_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// testPNG is a minimal valid 1x1 PNG used by image fixtures.
var testPNG = func() []byte {
	data, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=")
	return data
}()

// lockedTransport is safe for the concurrent text/image job calls.
type lockedTransport struct {
	mu         sync.Mutex
	reply      string
	responseID string
	calls      [][]api.Message
}

func (l *lockedTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	msgs []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	l.mu.Lock()
	l.calls = append(l.calls, msgs)
	reply := l.reply
	id := l.responseID
	l.mu.Unlock()
	if id != "" {
		if err := onDelta(api.Delta{ResponseID: id}); err != nil {
			return "", err
		}
	}
	if err := onDelta(api.Delta{Text: reply}); err != nil {
		return "", err
	}
	return reply, nil
}

func (l *lockedTransport) callCount() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.calls)
}

func (l *lockedTransport) call(i int) []api.Message {
	l.mu.Lock()
	defer l.mu.Unlock()
	if i >= len(l.calls) {
		return nil
	}
	return l.calls[i]
}

// mockImageProvider serves OpenAI-compatible /images/generations.
type mockImageProvider struct {
	srv      *httptest.Server
	mu       sync.Mutex
	requests []map[string]any
	payload  []byte
	status   int
	gate     chan struct{}
}

func newMockImageProvider(t *testing.T) *mockImageProvider {
	t.Helper()
	p := &mockImageProvider{payload: testPNG}
	p.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/images/generations" {
			http.NotFound(w, r)
			return
		}
		body, _ := io.ReadAll(r.Body)
		var decoded map[string]any
		_ = json.Unmarshal(body, &decoded)

		p.mu.Lock()
		p.requests = append(p.requests, decoded)
		status := p.status
		payload := p.payload
		gate := p.gate
		p.mu.Unlock()

		if gate != nil {
			<-gate
		}
		if status != 0 {
			w.WriteHeader(status)
			_, _ = io.WriteString(w, `{"error":"denied"}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(payload)}},
		})
	}))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *mockImageProvider) lastRequest() map[string]any {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.requests) == 0 {
		return nil
	}
	return p.requests[len(p.requests)-1]
}

func (p *mockImageProvider) requestCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.requests)
}

// setGate blocks provider responses until the returned channel is closed.
func (p *mockImageProvider) setGate() chan struct{} {
	p.mu.Lock()
	defer p.mu.Unlock()
	gate := make(chan struct{})
	p.gate = gate
	return gate
}

// newImageStack builds a chat with an image target connection and a
// text-generation transport.
func newImageStack(t *testing.T) (*chat.Manager, *fakeScroll, *storage.Manager, int64, *mockImageProvider) {
	t.Helper()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	m.SetCharacterDeps(nil, user.New(store))

	provider := newMockImageProvider(t)
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Name: "mock", Connection: provider.srv.URL, Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "image-target", APIID: apiRow.ID, Provider: "mock",
		Config: &api.ConnectionConfig{
			Model: "img-1",
			Params: map[string]any{
				api.SectionImage: map[string]any{"path": "/images/generations"},
			},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	id := conn.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &id},
	}); err != nil {
		t.Fatalf("image settings: %v", err)
	}
	return m, fs, store, chatID, provider
}

// TestEffectiveImageSettingsPrecedence pins defaults <- user <-
// active scenario style <- image target connection <- chat override.
func TestEffectiveImageSettingsPrecedence(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, provider := newImageStack(t)
	ctx := context.Background()

	// Style is scenario-scoped: select the scenario that carries it.
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("select scenario: %v", err)
	}

	// User defaults use the target connection and set a width.
	users := user.New(store)
	// find the image connection id created by the helper
	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "image")
	if err != nil || len(conns) != 1 {
		t.Fatalf("image connections = %d, err=%v", len(conns), err)
	}
	imgID := conns[0].ID
	conns[0].Config.ImageWidth = 832
	conns[0].Config.ImageTextgenPre = "CONN PRE"
	conns[0].Config.ImageTextgenPost = "CONN POST"
	conns[0].Config.ImageFocusInstructions = map[string]string{"npc": "CONN NPC"}
	if _, err := apis.UpdateConnection(ctx, imgID, conns[0]); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	if _, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"image": map[string]any{
				"image_connection":  float64(imgID),
				"image_width":       float64(640),
				"image_textgen_pre": "USER PRE",
			},
		},
	}); err != nil {
		t.Fatalf("user update: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	eff, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	// Scenario style beats the empty user style.
	if eff.Style != "SCENARIO STYLE" {
		t.Fatalf("style = %q, want scenario style", eff.Style)
	}
	// Connection model variables beat user defaults.
	if eff.Width != 832 || eff.TextgenPre != "CONN PRE" {
		t.Fatalf("connection should beat user: width=%d pre=%q", eff.Width, eff.TextgenPre)
	}
	if eff.TextgenPost != "CONN POST" {
		t.Fatalf("textgen post = %q", eff.TextgenPost)
	}
	if eff.FocusInstructions["npc"] != "CONN NPC" {
		t.Fatalf("connection focus override = %+v", eff.FocusInstructions)
	}
	if eff.FocusInstructions["user"] == "" {
		t.Fatalf("missing focus keys should inherit: %+v", eff.FocusInstructions)
	}
	if eff.ImageConnectionID != imgID {
		t.Fatalf("image connection = %d, want %d", eff.ImageConnectionID, imgID)
	}

	// Chat override wins over the connection and scenario.
	style := "CHAT STYLE"
	width := 512
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Image: &chat.ImageSettingsPatch{
		Style: &style, Width: &width,
	}}); err != nil {
		t.Fatalf("chat override: %v", err)
	}
	eff, err = m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after override: %v", err)
	}
	if eff.Style != "CHAT STYLE" || eff.Width != 512 {
		t.Fatalf("chat override should win: style=%q width=%d", eff.Style, eff.Width)
	}
	info, err := m.SessionInfo(ctx, chatID)
	if err != nil {
		t.Fatalf("session info: %v", err)
	}
	if info.ImageInherited == nil || info.ImageInherited.Width != 832 {
		t.Fatalf("image inherited layer = %+v", info.ImageInherited)
	}
	if provider.requestCount() != 0 {
		t.Fatal("settings resolution must not call the provider")
	}
}

// TestProfileImageDefaultsSkipsConnectionCustomization pins the profile image
// layer used for connection seeding: it resolves defaults -> profile only, so
// a target connection's model variables cannot leak into the default block.
func TestProfileImageDefaultsSkipsConnectionCustomization(t *testing.T) {
	t.Parallel()
	m, _, store, _, _ := newImageStack(t)
	ctx := context.Background()

	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "image")
	if err != nil || len(conns) != 1 {
		t.Fatalf("image connections = %d, err=%v", len(conns), err)
	}
	conns[0].Config.ImageWidth = 832
	if _, err := apis.UpdateConnection(ctx, conns[0].ID, conns[0]); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"image": map[string]any{
			"image_connection":         float64(conns[0].ID),
			"image_width":              float64(640),
			"image_textgen_pre":        "",
			"image_focus_instructions": map[string]any{"npc": "PROFILE NPC"},
		},
	}}); err != nil {
		t.Fatalf("profile image: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	defaults := m.ProfileImageDefaults(ctx)
	if defaults.Width != 640 {
		t.Fatalf("profile image default width = %d, want 640", defaults.Width)
	}
	if defaults.TextgenPre != "" {
		t.Fatalf("explicit empty profile text should disable: %q", defaults.TextgenPre)
	}
	if len(defaults.FocusInstructions) != 1 || defaults.FocusInstructions["npc"] != "PROFILE NPC" {
		t.Fatalf("profile focus map = %+v", defaults.FocusInstructions)
	}
	resolved := m.ProfileImageSettings(ctx)
	if resolved.Width != 832 {
		t.Fatalf("ProfileImageSettings should include connection defaults: width = %d", resolved.Width)
	}
}

// TestImageConnectionOverrideUsesThatConnectionsDefaults pins C-12: switching
// a chat's image target connection applies the new connection's model
// defaults, not the profile connection's.
func TestImageConnectionOverrideUsesThatConnectionsDefaults(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, _ := newImageStack(t)
	ctx := context.Background()
	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "image")
	if err != nil || len(conns) == 0 {
		t.Fatalf("image connections = %+v, err=%v", conns, err)
	}
	first := conns[0]
	second, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "image-b", APIID: first.APIID,
		Config: &api.ConnectionConfig{
			Model: "img-2", ImageWidth: 700, ImageCFG: 3.5,
			ImagePrompt: "B {{prompt}}", ImageTextgenPre: "B PRE",
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection B: %v", err)
	}
	bID := second.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &bID},
	}); err != nil {
		t.Fatalf("switch image connection: %v", err)
	}

	eff, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	if eff.ImageConnectionID != bID || eff.Width != 700 || eff.CFG != 3.5 {
		t.Fatalf("connection B defaults not applied: %+v", eff)
	}
	if eff.TextgenPre != "B PRE" || !strings.Contains(eff.Prompt, "B ") {
		t.Fatalf("connection B templates not applied: pre=%q prompt=%q", eff.TextgenPre, eff.Prompt)
	}

	// An explicit chat field still wins over the connection default.
	width := 900
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{Width: &width},
	}); err != nil {
		t.Fatalf("explicit width: %v", err)
	}
	eff, err = m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after width: %v", err)
	}
	if eff.Width != 900 {
		t.Fatalf("explicit width = %d, want 900", eff.Width)
	}
}

// TestEntityImageCapturesAdmissionSettings pins C-11: the queued job uses the
// image settings captured at submission, not whatever the profile says when
// the runner eventually starts.
func TestEntityImageCapturesAdmissionSettings(t *testing.T) {
	t.Parallel()
	m, _, store, _, _ := newImageStack(t)
	ctx := context.Background()
	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "image")
	if err != nil || len(conns) == 0 {
		t.Fatalf("image connections = %+v, err=%v", conns, err)
	}
	first := conns[0]
	second, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "image-b", APIID: first.APIID,
		Config: &api.ConnectionConfig{Model: "img-2"},
	})
	if err != nil {
		t.Fatalf("CreateConnection B: %v", err)
	}
	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	setProfile := func(id int64) {
		if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
			"image": map[string]any{"image_connection": float64(id)},
		}}); err != nil {
			t.Fatalf("profile image connection %d: %v", id, err)
		}
	}

	setProfile(first.ID)
	jobA, err := m.StartEntityImage(ctx, "character", 1, "Mira", chat.EntityImageRequest{Name: "Mira"}, nil)
	if err != nil {
		t.Fatalf("StartEntityImage A: %v", err)
	}
	if jobA.EntitySettings == nil || jobA.EntitySettings.ImageConnectionID != first.ID {
		t.Fatalf("job A settings = %+v, want connection %d", jobA.EntitySettings, first.ID)
	}

	setProfile(second.ID)
	jobB, err := m.StartEntityImage(ctx, "character", 2, "Jax", chat.EntityImageRequest{Name: "Jax"}, nil)
	if err != nil {
		t.Fatalf("StartEntityImage B: %v", err)
	}
	if jobB.EntitySettings == nil || jobB.EntitySettings.ImageConnectionID != second.ID {
		t.Fatalf("job B settings = %+v, want connection %d", jobB.EntitySettings, second.ID)
	}
	if jobA.EntitySettings.ImageConnectionID != first.ID {
		t.Fatal("job A's admission snapshot changed with the profile")
	}
}

// TestEntityImageUsesAdmittedGeneration pins B-201: a queued entity job keeps
// the connection admitted at submission even when the profile switches before
// the runner starts. The job must not retarget to the new provider.
func TestEntityImageUsesAdmittedGeneration(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, providerA := newImageStack(t)
	ctx := context.Background()
	apis := api.New(store)
	conns, err := apis.ListConnections(ctx, "image")
	if err != nil || len(conns) == 0 {
		t.Fatalf("image connections = %+v, err=%v", conns, err)
	}
	first := conns[0]

	providerB := newMockImageProvider(t)
	apiB, err := apis.CreateAPI(ctx, api.API{
		Name: "mock-b", Connection: providerB.srv.URL, Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI B: %v", err)
	}
	second, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "image-b", APIID: apiB.ID, Provider: "mock",
		Config: &api.ConnectionConfig{
			Model: "img-2",
			Params: map[string]any{
				api.SectionImage: map[string]any{"path": "/images/generations"},
			},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection B: %v", err)
	}

	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	setProfile := func(id int64) {
		if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
			"image": map[string]any{"image_connection": float64(id)},
		}}); err != nil {
			t.Fatalf("profile image connection %d: %v", id, err)
		}
	}
	setProfile(first.ID)

	// Occupy the connection's single image slot so the entity job queues.
	gate := providerA.setGate()
	_, blocker, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "blocker",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for providerA.requestCount() == 0 {
		if time.Now().After(deadline) {
			t.Fatal("blocker never reached provider A")
		}
		time.Sleep(10 * time.Millisecond)
	}

	entityJob, err := m.StartEntityImage(ctx, "character", 1, "Mira",
		chat.EntityImageRequest{Name: "Mira"}, nil)
	if err != nil {
		t.Fatalf("StartEntityImage: %v", err)
	}

	// The profile now points at B, but the queued entity job was admitted on A.
	setProfile(second.ID)
	close(gate)

	if view := waitJob(t, m, chatID, blocker.ID); view.State != chat.JobDone {
		t.Fatalf("blocker job = %+v", view)
	}
	entityView := waitJob(t, m, 0, entityJob.ID)
	if entityView.State != chat.JobDone && entityView.State != chat.JobError {
		t.Fatalf("entity job = %+v", entityView)
	}
	if providerA.requestCount() != 2 {
		t.Fatalf("provider A requests = %d, want 2", providerA.requestCount())
	}
	if providerB.requestCount() != 0 {
		t.Fatalf("entity job retargeted to provider B (%d requests)", providerB.requestCount())
	}
}

// TestScenarioScopedImageStyle pins the move from card scope to
// scenario scope: no active scenario means no style bias.
func TestScenarioScopedImageStyle(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, _ := newImageStack(t)
	ctx := context.Background()

	eff, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	if eff.Style != "" {
		t.Fatalf("style without a scenario = %q, want empty", eff.Style)
	}

	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("select scenario: %v", err)
	}
	eff, err = m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective with scenario: %v", err)
	}
	if eff.Style != "SCENARIO STYLE" {
		t.Fatalf("style with scenario = %q", eff.Style)
	}

	empty := ""
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &empty}); err != nil {
		t.Fatalf("clear scenario: %v", err)
	}
	eff, err = m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after clear: %v", err)
	}
	if eff.Style != "" {
		t.Fatalf("style after clearing scenario = %q, want empty", eff.Style)
	}
}

// TestImageTextgenScenarioScope pins D-127: image text generation reads the
// scenario instruction as the user surface, so a universe-scoped scenario is
// not injected into the image prompt.
func TestImageTextgenScenarioScope(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID, _ := newImageStack(t)
	ctx := context.Background()
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "assistant", &member, "the scene", ""); err != nil {
		t.Fatalf("append turn: %v", err)
	}
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
	}}
	tr := &lockedTransport{reply: "image prompt"}
	m.SetReplyDeps(tr, fakeSecrets{})

	pokemon := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &pokemon}); err != nil {
		t.Fatalf("select pokemon: %v", err)
	}
	if _, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{}, "manual"); err != nil {
		t.Fatalf("StartImage pokemon: %v", err)
	} else if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("pokemon job = %+v", view)
	}
	if !promptContains(tr.call(0), "Gyms and routes.") {
		t.Fatalf("user-scoped scenario missing from image textgen: %+v", tr.call(0))
	}

	universeOnly := "universe_only"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &universeOnly}); err != nil {
		t.Fatalf("select universe_only: %v", err)
	}
	if _, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{}, "manual"); err != nil {
		t.Fatalf("StartImage universe_only: %v", err)
	} else if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("universe_only job = %+v", view)
	}
	if promptContains(tr.call(1), "Universe-only scene.") {
		t.Fatalf("universe-scoped scenario leaked into image textgen: %+v", tr.call(1))
	}
}

// TestImageTextgenStoresOnlyItsOwnProfileID pins D-135 phase 4: the chat image
// prompt-writing call stores a response id on the image-textgen profile only,
// never on the scene entry even when it runs on the chat connection.
func TestImageTextgenStoresOnlyItsOwnProfileID(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID, _ := newImageStack(t)
	ctx := context.Background()
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "assistant", &member, "the scene", ""); err != nil {
		t.Fatalf("append turn: %v", err)
	}
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "assistant", Text: "the scene", Tokens: 10},
	}}
	tr := &lockedTransport{reply: "a knight in a moonlit forest", responseID: "resp-image"}
	m.SetReplyDeps(tr, fakeSecrets{})

	info, err := m.SessionInfo(ctx, chatID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if _, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{}, "manual"); err != nil {
		t.Fatalf("StartImage: %v", err)
	} else if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}

	if got := profileID(fs, info.ConnectionID, promptscope.User, "", scroll.ProfileImageTextgen); got != "resp-image" {
		t.Fatalf("image response id = %q, want resp-image", got)
	}
	if got := profileID(fs, 0, promptscope.User, "", scroll.ProfileScene); got != "" {
		t.Fatalf("scene entry overwritten: %q", got)
	}
	for key, id := range fs.responseIDs {
		if key.profile != scroll.ProfileImageTextgen && id != "" {
			t.Fatalf("unexpected cache entry: %v", fs.responseIDs)
		}
	}
}

func promptContains(msgs []api.Message, text string) bool {
	for _, msg := range msgs {
		if strings.Contains(msg.Content, text) {
			return true
		}
	}
	return false
}

// TestImageJobTwoStep pins the full two-step path: text generation for
// the prompt, provider request shape, asset write, and deletion.
func TestImageJobTwoStep(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID, provider := newImageStack(t)
	ctx := context.Background()

	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "assistant", &member, "the scene", ""); err != nil {
		t.Fatalf("append turn: %v", err)
	}
	tr := &lockedTransport{reply: "a knight in a moonlit forest"}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "assistant", Text: "the scene", Tokens: 10},
	}}

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	if job.Priority != chat.PriorityImage {
		t.Fatalf("image priority = %d, want %d", job.Priority, chat.PriorityImage)
	}
	if chat.PriorityText <= chat.PriorityImage || chat.PriorityTTS <= chat.PriorityImage {
		t.Fatal("image must be the lowest job priority")
	}
	if img.AnchorTurn == nil {
		t.Fatal("manual image should anchor to the latest assistant turn")
	}
	if img.Position <= 0 {
		t.Fatalf("start image response position = %v, want the allocated position", img.Position)
	}

	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	got, err := m.GetImageView(ctx, chatID, img.ID)
	if err != nil {
		t.Fatalf("GetImageView: %v", err)
	}
	if got.Status != "ready" || got.Error != "" {
		t.Fatalf("image row = %+v", got)
	}
	if got.Prompt != "a knight in a moonlit forest" {
		t.Fatalf("prompt = %q", got.Prompt)
	}
	if got.Width != 1024 || got.Height != 1024 || got.Provider != "mock" || got.Model != "img-1" {
		t.Fatalf("image metadata = %+v", got)
	}
	if got.Negative != "" {
		t.Fatalf("empty negative template should stay empty: %q", got.Negative)
	}
	if got.URL == "" || !strings.Contains(got.URL, "/images/") {
		t.Fatalf("image URL = %q", got.URL)
	}

	abs, mime, err := m.ImageAssetPath(ctx, chatID, img.ID)
	if err != nil {
		t.Fatalf("ImageAssetPath: %v", err)
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		t.Fatalf("read asset: %v", err)
	}
	if string(data) != string(testPNG) || mime != "image/png" {
		t.Fatalf("asset = %q mime=%q", data, mime)
	}

	req := provider.lastRequest()
	if req["model"] != "img-1" || req["size"] != "1024x1024" || req["prompt"] != "a knight in a moonlit forest" {
		t.Fatalf("provider request = %+v", req)
	}

	// Text generation received the pre instruction, the focus slot, and the
	// format tail.
	msgs := tr.call(0)
	if len(msgs) < 2 || msgs[0].Role != "system" || !strings.Contains(msgs[0].Content, "description for image generation") {
		t.Fatalf("textgen messages = %+v", msgs)
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" || !strings.Contains(last.Content, "Image focus:") ||
		!strings.Contains(last.Content, "Return only the comma-separated description") {
		t.Fatalf("focus tail = %+v", last)
	}

	list, err := m.ListImages(ctx, chatID, nil)
	if err != nil || len(list) != 1 || list[0].ID != img.ID {
		t.Fatalf("list = %+v, err=%v", list, err)
	}

	if err := m.DeleteImage(ctx, chatID, img.ID); err != nil {
		t.Fatalf("DeleteImage: %v", err)
	}
	if _, err := os.Stat(abs); !os.IsNotExist(err) {
		t.Fatalf("asset still on disk: %v", err)
	}
	list, err = m.ListImages(ctx, chatID, nil)
	if err != nil || len(list) != 0 {
		t.Fatalf("list after delete = %+v, err=%v", list, err)
	}
}

// TestImageRawPrompt pins the raw test mode: the prompt goes straight to the
// image driver and no text-generation call is made.
func TestImageRawPrompt(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, provider := newImageStack(t)
	ctx := context.Background()
	tr := &lockedTransport{reply: "unused"}
	m.SetReplyDeps(tr, fakeSecrets{})

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "a red fox in a snowy forest",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	got, err := m.GetImageView(ctx, chatID, img.ID)
	if err != nil || got.Status != "ready" {
		t.Fatalf("image = %+v %v", got, err)
	}
	if got.Origin != "manual-raw" || got.Prompt != "a red fox in a snowy forest" {
		t.Fatalf("image row = %+v", got)
	}
	req := provider.lastRequest()
	if req["prompt"] != "a red fox in a snowy forest" {
		t.Fatalf("provider prompt = %v", req["prompt"])
	}
	if tr.callCount() != 0 {
		t.Fatalf("textgen calls = %d, want 0", tr.callCount())
	}
}

func TestImageRawPromptRequired(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, _ := newImageStack(t)
	if _, _, err := m.StartImage(context.Background(), chatID, chat.ImagePromptRequest{Mode: "raw"}, "manual"); err == nil {
		t.Fatal("empty raw prompt should fail")
	}
}

// TestImageHistoryMinimums pins max(max_tokens, max_turns): history is
// included until BOTH minimums are satisfied.
func TestImageHistoryMinimums(t *testing.T) {
	t.Parallel()
	m, fs, _, chatID, _ := newImageStack(t)
	ctx := context.Background()

	tr := &lockedTransport{reply: "prompt"}
	m.SetReplyDeps(tr, fakeSecrets{})

	blocks := make([]scroll.Block, 0, 10)
	for i := 0; i < 10; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		blocks = append(blocks, scroll.Block{
			Section: scroll.SectionScroll, Source: scroll.SourceChatTurn,
			Role: role, Text: "history-" + string(rune('a'+i)), Tokens: 100,
		})
	}
	fs.payload = scroll.Payload{Blocks: blocks}

	run := func(maxTokens, maxTurns int) []api.Message {
		t.Helper()
		tokens, turns := maxTokens, maxTurns
		if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Image: &chat.ImageSettingsPatch{
			MaxTokens: &tokens, MaxTurns: &turns,
		}}); err != nil {
			t.Fatalf("settings: %v", err)
		}
		_, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{}, "manual")
		if err != nil {
			t.Fatalf("StartImage: %v", err)
		}
		if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
			t.Fatalf("job = %+v", view)
		}
		return tr.call(tr.callCount() - 1)
	}

	// Turns minimum dominates: tokens already exceed 250 after 3 turns,
	// but the turn minimum keeps going to 8. No scenario is active, so
	// there is no scenario image_style system message.
	msgs := run(250, 8)
	if len(msgs) != 10 { // system pre + 8 history + focus
		t.Fatalf("turn-min messages = %d, want 10: %+v", len(msgs), msgs)
	}
	joined := ""
	for _, msg := range msgs {
		joined += msg.Content
	}
	if strings.Contains(joined, "history-a") || strings.Contains(joined, "history-b") {
		t.Fatalf("oldest turns leaked: %q", joined)
	}

	// Token minimum dominates: 1000 tokens needs all 10 turns even
	// though only 2 turns were requested.
	msgs = run(1000, 2)
	if len(msgs) != 12 { // system pre + 10 history + focus
		t.Fatalf("token-min messages = %d, want 12: %+v", len(msgs), msgs)
	}
}

func waitForImageCount(t *testing.T, store *storage.Manager, chatID int64, want int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		imgs, err := store.ListImages(context.Background(), chatID, nil)
		if err != nil {
			t.Fatalf("ListImages: %v", err)
		}
		if len(imgs) >= want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("images = %d, want %d", len(imgs), want)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// TestImageConnectionValidation pins that the image target must be an
// image-capable connection and that text generation accepts
// image_textgen connections.
func TestImageConnectionValidation(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	apis := api.New(store)
	chatAPI, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	chatConn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "chat", APIID: chatAPI.ID,
		Config: &api.ConnectionConfig{Model: "chat"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	// A chat connection cannot be an image target.
	bad := chatConn.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &bad},
	}); err == nil {
		t.Fatal("chat connection accepted as image target")
	}

	// A multimodal connection without the image capability is rejected.
	mmAPI, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI mm: %v", err)
	}
	mmConn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "multimodal", Name: "mm", APIID: mmAPI.ID,
		Config: &api.ConnectionConfig{Model: "mm"},
	})
	if err != nil {
		t.Fatalf("CreateConnection mm: %v", err)
	}
	mm := mmConn.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &mm},
	}); err == nil {
		t.Fatal("multimodal without image capability accepted")
	}

	// Enabling the capability makes it a valid target.
	mmConn.Config.Multimodal.Image = true
	if _, err := apis.UpdateConnection(ctx, mm, mmConn); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &mm},
	}); err != nil {
		t.Fatalf("capable multimodal rejected: %v", err)
	}

	// Text generation accepts chat, multimodal, and image_textgen only.
	imgAPI, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI image: %v", err)
	}
	imgConn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "img", APIID: imgAPI.ID,
		Config: &api.ConnectionConfig{Model: "img"},
	})
	if err != nil {
		t.Fatalf("CreateConnection image: %v", err)
	}
	img := imgConn.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageTextConnection: &img},
	}); err == nil {
		t.Fatal("image connection accepted for text generation")
	}

	tgAPI, err := apis.CreateAPI(ctx, api.API{
		Connection: "http://127.0.0.1:9", Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI textgen: %v", err)
	}
	tgConn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image_textgen", Name: "textgen", APIID: tgAPI.ID,
		Config: &api.ConnectionConfig{Model: "textgen"},
	})
	if err != nil {
		t.Fatalf("CreateConnection textgen: %v", err)
	}
	tg := tgConn.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageTextConnection: &tg},
	}); err != nil {
		t.Fatalf("image_textgen text connection rejected: %v", err)
	}
}

// TestNativeImageGeneration pins the native multimodal dispatch: one
// chat-completions request with the image modality, no textgen prompt call.
func TestNativeImageGeneration(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	var mu sync.Mutex
	var paths []string
	var modalities []any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var decoded map[string]any
		_ = json.Unmarshal(body, &decoded)
		mu.Lock()
		paths = append(paths, r.URL.Path)
		modalities, _ = decoded["modalities"].([]any)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"images":[{"image_url":{"url":"data:image/png;base64,`+
			base64.StdEncoding.EncodeToString(testPNG)+`"}}]}}]}`)
	}))
	t.Cleanup(srv.Close)

	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: srv.URL, Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "multimodal", Name: "native", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{
			Model:      "native-1",
			Multimodal: api.MultimodalCapabilities{Image: true},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	id := conn.ID
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &id},
	}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
	}}

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	got, err := m.GetImageView(ctx, chatID, img.ID)
	if err != nil {
		t.Fatalf("GetImageView: %v", err)
	}
	if got.Status != "ready" || got.URL == "" || got.ID != img.ID {
		t.Fatalf("image row = %+v", got)
	}
	if got.Width != 1024 || got.Model != "native-1" {
		t.Fatalf("image metadata = %+v", got)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(paths) != 1 || paths[0] != "/chat/completions" {
		t.Fatalf("provider paths = %+v", paths)
	}
	if len(modalities) != 2 || modalities[0] != "image" || modalities[1] != "text" {
		t.Fatalf("modalities = %+v", modalities)
	}
}

// TestImageOverrideClearAndNone pins sparse clearing and an explicit
// zero connection as the chat-level "none" override.
func TestImageOverrideClearAndNone(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, _ := newImageStack(t)
	ctx := context.Background()

	width := 640
	style := "CHAT STYLE"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{Width: &width, Style: &style},
	}); err != nil {
		t.Fatalf("image override: %v", err)
	}
	eff, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective: %v", err)
	}
	if eff.Width != 640 || eff.Style != "CHAT STYLE" {
		t.Fatalf("override did not apply: %+v", eff)
	}

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{Clear: []string{"image_width", "image_style"}},
	}); err != nil {
		t.Fatalf("clear image override: %v", err)
	}
	eff, err = m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after clear: %v", err)
	}
	if eff.Width == 640 || eff.Style == "CHAT STYLE" {
		t.Fatalf("clear did not restore inherited values: %+v", eff)
	}

	zero := int64(0)
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Image: &chat.ImageSettingsPatch{ImageConnectionID: &zero},
	}); err != nil {
		t.Fatalf("none override: %v", err)
	}
	eff, err = m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after none: %v", err)
	}
	if eff.ImageConnectionID != 0 {
		t.Fatalf("explicit zero connection = %d, want 0", eff.ImageConnectionID)
	}
}

// TestHistorySettingsLayers pins profile defaults <- chat override and
// sparse clearing back to the profile values.
func TestHistorySettingsLayers(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, _ := newImageStack(t)
	ctx := context.Background()

	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Tester",
		Config: map[string]any{
			"history": map[string]any{
				"main_turns":     float64(300),
				"older_turns":    float64(75),
				"default_filter": "party",
			},
		},
	}); err != nil {
		t.Fatalf("user history: %v", err)
	}

	eff, err := m.EffectiveHistorySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective history: %v", err)
	}
	if eff.MainTurns != 300 || eff.OlderTurns != 75 || eff.DefaultFilter != "party" {
		t.Fatalf("profile history not applied: %+v", eff)
	}

	main := 120
	olderImages := 80
	filter := "user"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		History: &chat.HistorySettingsPatch{
			MainTurns: &main, OlderImages: &olderImages, DefaultFilter: filter,
		},
	}); err != nil {
		t.Fatalf("history override: %v", err)
	}
	eff, err = m.EffectiveHistorySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after override: %v", err)
	}
	if eff.MainTurns != 120 || eff.OlderImages != 80 || eff.DefaultFilter != "user" {
		t.Fatalf("chat history override not applied: %+v", eff)
	}

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		History: &chat.HistorySettingsPatch{Clear: []string{"main_turns", "default_filter"}},
	}); err != nil {
		t.Fatalf("clear history override: %v", err)
	}
	eff, err = m.EffectiveHistorySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("effective after clear: %v", err)
	}
	if eff.MainTurns != 300 || eff.DefaultFilter != "party" {
		t.Fatalf("clear did not restore profile history: %+v", eff)
	}

	info, err := m.SessionInfo(ctx, chatID)
	if err != nil {
		t.Fatalf("session info: %v", err)
	}
	if info.History == nil || info.HistoryInherited == nil || info.HistoryOverrides == nil {
		t.Fatalf("history layers missing from session: %+v", info)
	}
}

// TestImageFocusSlot pins the focus slot: a term uses its reference string and
// explicit text replaces it, both prefixed and placed before the post tail.
func TestImageFocusSlot(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID, _ := newImageStack(t)
	ctx := context.Background()
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "assistant", &member, "the scene", ""); err != nil {
		t.Fatalf("append turn: %v", err)
	}
	tr := &lockedTransport{reply: "image prompt"}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
	}}

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{Focus: "npc"}, "manual")
	if err != nil {
		t.Fatalf("StartImage npc: %v", err)
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("npc job = %+v", view)
	}
	_ = img
	msgs := tr.call(0)
	last := msgs[len(msgs)-1]
	if !strings.Contains(last.Content, "Image focus: the active NPC or party member") ||
		!strings.Contains(last.Content, "Return only the comma-separated description") {
		t.Fatalf("npc focus slot = %q", last.Content)
	}
	if strings.Index(last.Content, "Image focus:") > strings.Index(last.Content, "Return only") {
		t.Fatalf("focus slot must precede the post tail: %q", last.Content)
	}

	if _, job, err = m.StartImage(ctx, chatID, chat.ImagePromptRequest{FocusText: "a quiet harbor at night"}, "manual"); err != nil {
		t.Fatalf("StartImage custom: %v", err)
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("custom job = %+v", view)
	}
	msgs = tr.call(1)
	last = msgs[len(msgs)-1]
	if !strings.Contains(last.Content, "Image focus: a quiet harbor at night") {
		t.Fatalf("custom focus slot = %q", last.Content)
	}
}

// assertImageCancelHistory pins the cancel event contract: no image_error on
// a cancelled job, cancelled before job_done, and the terminal view carries
// the image id.
func assertImageCancelHistory(t *testing.T, history []chat.JobEvent, imageID int64) {
	t.Helper()
	cancelledAt, doneAt := -1, -1
	for i, ev := range history {
		if ev.Name == "image_error" {
			t.Fatalf("cancelled image job emitted image_error: %+v", history)
		}
		if ev.Name == "cancelled" && cancelledAt < 0 {
			cancelledAt = i
		}
		if ev.Name == "job_done" {
			doneAt = i
			if ev.Job == nil || ev.Job.ImageID != imageID {
				t.Fatalf("job_done view = %+v, want image_id %d", ev.Job, imageID)
			}
		}
	}
	if cancelledAt < 0 || doneAt < 0 || cancelledAt > doneAt {
		t.Fatalf("cancel event order = cancelled@%d job_done@%d in %+v", cancelledAt, doneAt, history)
	}
}

// TestImageJobCancelRunningNoImageError pins a running cancel: the aborted
// provider call is not a failure, so the row ends cancelled with an empty
// error and the event log has cancelled then job_done with no image_error.
func TestImageJobCancelRunningNoImageError(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, provider := newImageStack(t)
	ctx := context.Background()
	gate := provider.setGate()
	defer close(gate)

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "cancel while running",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	deadline := time.Now().Add(30 * time.Second)
	for provider.requestCount() == 0 {
		if time.Now().After(deadline) {
			t.Fatal("image job never reached the provider")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !m.CancelJob(chatID, job.ID) {
		t.Fatal("CancelJob refused a running image job")
	}
	waitCtx, cancelWait := context.WithTimeout(ctx, 30*time.Second)
	defer cancelWait()
	view, err := m.WaitJob(waitCtx, job.ID)
	if err != nil {
		t.Fatalf("WaitJob: %v", err)
	}
	if view.State != chat.JobCancelled {
		t.Fatalf("job = %+v, want cancelled", view)
	}
	if view.ImageID != img.ID {
		t.Fatalf("job image_id = %d, want %d", view.ImageID, img.ID)
	}
	rec, err := store.GetImage(ctx, chatID, img.ID)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if rec.Status != "cancelled" || rec.Error != "" {
		t.Fatalf("cancelled row = status %q error %q, want cancelled with empty error", rec.Status, rec.Error)
	}
	history, _, _, cancelSub := m.SubscribeJob(chatID, job.ID, 0)
	cancelSub()
	assertImageCancelHistory(t, history, img.ID)
}

// TestImageJobCancelQueuedNoImageError pins the queued-cancel path unchanged:
// a queued image job cancelled behind a gated blocker marks its row cancelled
// and emits cancelled then job_done with no image_error.
func TestImageJobCancelQueuedNoImageError(t *testing.T) {
	t.Parallel()
	m, _, store, chatID, provider := newImageStack(t)
	ctx := context.Background()
	gate := provider.setGate()
	defer close(gate)

	_, blocker, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "blocker",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage blocker: %v", err)
	}
	deadline := time.Now().Add(30 * time.Second)
	for provider.requestCount() == 0 {
		if time.Now().After(deadline) {
			t.Fatal("blocker image job never reached the provider")
		}
		time.Sleep(10 * time.Millisecond)
	}

	img, job, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "cancel while queued",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage queued: %v", err)
	}
	if current, ok := m.GetJob(chatID, job.ID); !ok || current.State != chat.JobQueued {
		t.Fatalf("second image job = %+v ok=%v, want queued behind the blocker", current, ok)
	}
	if !m.CancelJob(chatID, job.ID) {
		t.Fatal("CancelJob refused a queued image job")
	}
	waitCtx, cancelWait := context.WithTimeout(ctx, 30*time.Second)
	defer cancelWait()
	view, err := m.WaitJob(waitCtx, job.ID)
	if err != nil {
		t.Fatalf("WaitJob queued: %v", err)
	}
	if view.State != chat.JobCancelled || view.ImageID != img.ID {
		t.Fatalf("queued job = %+v, want cancelled with image_id %d", view, img.ID)
	}
	rec, err := store.GetImage(ctx, chatID, img.ID)
	if err != nil {
		t.Fatalf("GetImage queued: %v", err)
	}
	if rec.Status != "cancelled" || rec.Error != "" {
		t.Fatalf("queued cancel row = status %q error %q, want cancelled with empty error", rec.Status, rec.Error)
	}
	history, _, _, cancelSub := m.SubscribeJob(chatID, job.ID, 0)
	cancelSub()
	assertImageCancelHistory(t, history, img.ID)

	if !m.CancelJob(chatID, blocker.ID) {
		t.Fatal("CancelJob refused the running blocker")
	}
	if _, err := m.WaitJob(waitCtx, blocker.ID); err != nil {
		t.Fatalf("WaitJob blocker: %v", err)
	}
}

// TestJobViewImageIDCarrier pins image_id on job views, polls, terminal views,
// and events, and its omission for text jobs.
func TestJobViewImageIDCarrier(t *testing.T) {
	t.Parallel()
	m, _, _, chatID, _ := newImageStack(t)
	ctx := context.Background()
	img, imageJob, err := m.StartImage(ctx, chatID, chat.ImagePromptRequest{
		Mode: "raw", Prompt: "carrier",
	}, "manual")
	if err != nil {
		t.Fatalf("StartImage: %v", err)
	}
	if polled, ok := m.GetJob(chatID, imageJob.ID); !ok || polled.ImageID != img.ID {
		t.Fatalf("image job poll = %+v ok=%v, want image_id %d", polled, ok, img.ID)
	}
	listed := false
	for _, view := range m.ListJobs(chatID, false) {
		if view.ID == imageJob.ID {
			listed = true
			if view.ImageID != img.ID {
				t.Fatalf("listed image job = %+v, want image_id %d", view, img.ID)
			}
		}
	}
	if !listed {
		t.Fatal("image job missing from ListJobs")
	}
	waitCtx, cancelWait := context.WithTimeout(ctx, 30*time.Second)
	defer cancelWait()
	view, err := m.WaitJob(waitCtx, imageJob.ID)
	if err != nil {
		t.Fatalf("WaitJob image: %v", err)
	}
	if view.State != chat.JobDone || view.ImageID != img.ID {
		t.Fatalf("image view = %+v, want done with image_id %d", view, img.ID)
	}
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal image view: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal image view: %v", err)
	}
	if decoded["image_id"] != float64(img.ID) {
		t.Fatalf("image view json = %s, want image_id %d", raw, img.ID)
	}
	history, _, _, cancelSub := m.SubscribeJob(chatID, imageJob.ID, 0)
	cancelSub()
	terminalCarried := false
	for _, ev := range history {
		if ev.Name == "job_done" && ev.Job != nil {
			terminalCarried = ev.Job.ImageID == img.ID
		}
	}
	if !terminalCarried {
		t.Fatalf("job_done event did not carry image_id %d: %+v", img.ID, history)
	}

	m.SetReplyDeps(&lockedTransport{reply: "text ok"}, fakeSecrets{})
	textJob, err := m.StartReply(ctx, chatID, "hello", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	textView, err := m.WaitJob(waitCtx, textJob.ID)
	if err != nil {
		t.Fatalf("WaitJob text: %v", err)
	}
	if textView.State != chat.JobDone || textView.ImageID != 0 {
		t.Fatalf("text view = %+v, want done with zero image_id", textView)
	}
	raw, err = json.Marshal(textView)
	if err != nil {
		t.Fatalf("marshal text view: %v", err)
	}
	if strings.Contains(string(raw), `"image_id"`) {
		t.Fatalf("text job view serialized image_id: %s", raw)
	}
}
