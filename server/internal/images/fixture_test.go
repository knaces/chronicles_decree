package images

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

var testPNG = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01")

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.UnixMilli(1700000000000)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type fakeSettings struct {
	mu             sync.Mutex
	profile        ImageSettings
	chats          map[string]ImageSettings
	pieces         ImagePromptPieces
	layers         ImageStyleLayers
	chatLayers     map[string]ImageStyleLayers
	chatConn       map[string]string
	effectiveCalls int
}

func (f *fakeSettings) EffectiveImageSettings(ctx context.Context, chatID string) (ImageSettings, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.effectiveCalls++
	if chatID != "" {
		if s, ok := f.chats[chatID]; ok {
			return s, nil
		}
	}
	return f.profile, nil
}

func (f *fakeSettings) PromptPieces(ctx context.Context) (ImagePromptPieces, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.pieces, nil
}

func (f *fakeSettings) ImageTextConnectionID(ctx context.Context, chatID string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.chatConn[chatID], nil
}

func (f *fakeSettings) StyleLayers(ctx context.Context, chatID string) (ImageStyleLayers, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if chatID != "" {
		if l, ok := f.chatLayers[chatID]; ok {
			return l, nil
		}
	}
	out := f.layers
	if out.Profile == "" {
		out.Profile = f.pieces.Style
	}
	return out, nil
}

type promptSourceFunc func(ctx context.Context, chatID string) (scroll.Snapshot, error)

func (f promptSourceFunc) Snapshot(ctx context.Context, chatID string) (scroll.Snapshot, error) {
	return f(ctx, chatID)
}

type textCall struct {
	ConnectionID string
	Messages     []api.Message
}

type testEnv struct {
	t            *testing.T
	ctx          context.Context
	dir          string
	clock        *fakeClock
	profileDB    *storage.DB
	store        *chat.Store
	bus          *notify.Bus
	chat         *chat.Manager
	mediaStore   *media.Store
	mediaMgr     *media.Manager
	scrollEngine *scroll.ScrollEngine
	settings     *fakeSettings
	mgr          *Manager
	gen          *generation.Manager

	mu         sync.Mutex
	conns      map[string]provider.ConnectionSnapshot
	scrollConn map[string]scroll.ConnectionSnapshot
	entities   map[string]EntityDetails
	promptSnap scroll.Snapshot
	promptErr  error

	imageRequests   []provider.GenerateImageRequest
	generateImageFn func(context.Context, provider.GenerateImageRequest) (provider.GenerateImageResult, error)
	providerStarted chan struct{}
	providerRelease chan struct{}
	startOnce       sync.Once
	releaseOnce     sync.Once

	textCalls      []textCall
	generateTextFn func(context.Context, string, []api.Message) (string, string, error)
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	profileDB, err := storage.Open(ctx, filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	clk := newFakeClock()
	bus := notify.New()
	store := chat.NewStore(filepath.Join(dir, "chats"), chat.StoreOptions{IdleTTL: time.Hour, Clock: clk.Now})
	chatMgr := chat.NewManager(profileDB, store, bus, clk.Now, chat.Options{})
	chatMgr.RegisterPositionSource(PositionSource{})
	mediaStore := media.NewStore(filepath.Join(dir, "media"))
	env := &testEnv{
		t:               t,
		ctx:             ctx,
		dir:             dir,
		clock:           clk,
		profileDB:       profileDB,
		store:           store,
		bus:             bus,
		chat:            chatMgr,
		mediaStore:      mediaStore,
		scrollEngine:    scroll.NewEngine(scroll.EngineOptions{Clock: clk.Now}),
		providerStarted: make(chan struct{}),
		providerRelease: make(chan struct{}),
		conns: map[string]provider.ConnectionSnapshot{
			"conn-image": {ID: "conn-image", Type: "image", Protocol: "koboldcpp", Model: "img-model"},
			"conn-chat":  {ID: "conn-chat", Type: "chat", Protocol: "openai", Model: "chat-model"},
			"conn-bad":   {ID: "conn-bad", Type: "koboldcpp", Protocol: "koboldcpp", Model: "bad"},
			"conn-proto": {ID: "conn-proto", Type: "chat", Protocol: "koboldcpp", Model: "proto"},
		},
		scrollConn: map[string]scroll.ConnectionSnapshot{
			"conn-chat": {ID: "conn-chat", ProviderIdentity: "ident-chat", IdentityResolved: true, ContextSize: 8000},
		},
		entities: map[string]EntityDetails{},
	}
	env.settings = &fakeSettings{
		profile: ImageSettings{
			ConnectionID: "conn-image", MaxTokens: 1000, MaxTurns: 2,
			Width: 1024, Height: 1024, Steps: 28, Cfg: 6.5,
		},
		chats:      map[string]ImageSettings{},
		pieces:     ImagePromptPieces{Style: "watercolor", TextgenPre: "pre", TextgenPost: "post"},
		chatLayers: map[string]ImageStyleLayers{},
		chatConn:   map[string]string{},
	}
	env.mediaMgr = media.NewManager(profileDB, mediaStore, clk.Now, media.Hooks{
		EntityExists: func(ctx context.Context, kind, id string) error {
			if kind != "character" {
				return nil
			}
			env.mu.Lock()
			_, ok := env.entities[id]
			env.mu.Unlock()
			if !ok {
				return apperr.NotFound("character not found")
			}
			return nil
		},
	})
	promptSource := promptSourceFunc(func(ctx context.Context, chatID string) (scroll.Snapshot, error) {
		env.mu.Lock()
		defer env.mu.Unlock()
		if env.promptErr != nil {
			return scroll.Snapshot{}, env.promptErr
		}
		return env.promptSnap, nil
	})
	imgMgr, err := NewManager(Deps{
		DB:    profileDB,
		Chat:  chatMgr,
		Chats: store,
		Store: mediaStore,
		Media: env.mediaMgr,
		GenerateImage: func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
			return env.generateImage(ctx, req)
		},
		GenerateText: func(ctx context.Context, req provider.OpenChatRequest) (provider.ChatResult, error) {
			text, responseID, err := env.generateText(ctx, req.ConnectionID, req.Messages)
			return provider.ChatResult{Text: text, ResponseID: responseID}, err
		},
		ResolveConnection: func(ctx context.Context, id string) (provider.ConnectionSnapshot, error) {
			return env.resolveConnection(ctx, id)
		},
		ScrollConnection: func(ctx context.Context, id string) (scroll.ConnectionSnapshot, error) {
			return env.resolveScrollConnection(ctx, id)
		},
		Scroll:       env.scrollEngine,
		PromptSource: promptSource,
		Settings:     env.settings,
		EntityInfo: func(ctx context.Context, kind, id string) (EntityDetails, error) {
			return env.entityInfo(ctx, kind, id)
		},
		Clock: clk.Now,
	})
	if err != nil {
		t.Fatalf("images.NewManager: %v", err)
	}
	env.mgr = imgMgr
	genMgr, err := generation.New(generation.Options{
		Clock: clk.Now,
		DB:    profileDB,
		Chats: store,
		Chat:  chatMgr,
		ProfileSettings: func(ctx context.Context) (generation.ProfileSettings, error) {
			return generation.ProfileSettings{
				APISlots: 2, ConnectionSlots: 1, MaxGlobalJobs: 32, MaxChatJobs: 32,
				Adaptive: generation.AdaptiveSettings{MinConcurrency: 1, PoolMax: 32, MaxAttempts: 2},
			}, nil
		},
		ValidateAction:     imgMgr.ValidateAction,
		PrepareAction:      imgMgr.PrepareAction,
		TargetLockResolver: imgMgr.ResolveTargetLock,
	})
	if err != nil {
		t.Fatalf("generation.New: %v", err)
	}
	if err := genMgr.RegisterExecutor(generation.KindImage, imgMgr); err != nil {
		t.Fatalf("RegisterExecutor image: %v", err)
	}
	if err := genMgr.RegisterExecutor(generation.KindEntityImage, imgMgr); err != nil {
		t.Fatalf("RegisterExecutor entity image: %v", err)
	}
	env.gen = genMgr
	t.Cleanup(func() {
		_ = genMgr.Close()
		_ = chatMgr.Close()
		_ = store.Close()
		_ = profileDB.Close()
		bus.Close()
	})
	return env
}

func (e *testEnv) resolveConnection(ctx context.Context, id string) (provider.ConnectionSnapshot, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	snap, ok := e.conns[id]
	if !ok {
		return provider.ConnectionSnapshot{}, apperr.NotFound("connection not found")
	}
	return snap, nil
}

func (e *testEnv) resolveScrollConnection(ctx context.Context, id string) (scroll.ConnectionSnapshot, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if snap, ok := e.scrollConn[id]; ok {
		return snap, nil
	}
	return scroll.ConnectionSnapshot{ID: id, ProviderIdentity: "ident-" + id, IdentityResolved: true, ContextSize: 8000}, nil
}

func (e *testEnv) entityInfo(ctx context.Context, kind, id string) (EntityDetails, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	info, ok := e.entities[id]
	if !ok {
		return EntityDetails{}, apperr.NotFound("character not found")
	}
	return info, nil
}

func (e *testEnv) generateImage(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
	e.mu.Lock()
	e.imageRequests = append(e.imageRequests, req)
	fn := e.generateImageFn
	started := e.providerStarted
	release := e.providerRelease
	e.mu.Unlock()
	if started != nil {
		e.startOnce.Do(func() { close(started) })
	}
	if release != nil {
		select {
		case <-ctx.Done():
			return provider.GenerateImageResult{}, ctx.Err()
		case <-release:
		}
	}
	if fn != nil {
		return fn(ctx, req)
	}
	return provider.GenerateImageResult{
		Images:   []provider.GeneratedImage{{Data: testPNG, MIME: media.MIMEPNG}},
		Provider: "openai", Model: "img-model",
	}, nil
}

func (e *testEnv) generateText(ctx context.Context, connID string, msgs []api.Message) (string, string, error) {
	e.mu.Lock()
	e.textCalls = append(e.textCalls, textCall{ConnectionID: connID, Messages: msgs})
	fn := e.generateTextFn
	e.mu.Unlock()
	if fn != nil {
		return fn(ctx, connID, msgs)
	}
	return "generated scene prompt", "resp-1", nil
}

func (e *testEnv) releaseProvider() {
	e.releaseOnce.Do(func() { close(e.providerRelease) })
}

func (e *testEnv) requests() []provider.GenerateImageRequest {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]provider.GenerateImageRequest(nil), e.imageRequests...)
}

func (e *testEnv) texts() []textCall {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]textCall(nil), e.textCalls...)
}

func (e *testEnv) createChat(name string) chat.Chat {
	e.t.Helper()
	c, err := e.chat.Create(e.ctx, chat.CreateInput{Name: name})
	if err != nil {
		e.t.Fatalf("create chat %q: %v", name, err)
	}
	return c
}

func (e *testEnv) appendRow(chatID, role, text string, pos *int64) chat.Row {
	e.t.Helper()
	row, err := e.chat.AppendRow(e.ctx, chatID, chat.RowInput{Role: role, Text: text, Position: pos})
	if err != nil {
		e.t.Fatalf("append row: %v", err)
	}
	return row
}

func posPtr(v int64) *int64 { return &v }

func floatPtrVal(p *float64) float64 {
	if p == nil {
		return 0
	}
	return *p
}

func int64PtrVal(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

func (e *testEnv) seedImage(chatID string, img Image, data []byte) Image {
	e.t.Helper()
	if img.ID == "" {
		img.ID = "img1"
	}
	if img.Status == "" {
		img.Status = StatusReady
	}
	if img.Origin == "" {
		img.Origin = OriginManual
	}
	if img.CreatedAt == 0 {
		img.CreatedAt = e.clock.Now().UnixMilli()
	}
	if img.UpdatedAt == 0 {
		img.UpdatedAt = img.CreatedAt
	}
	if img.Revision == 0 {
		img.Revision = 1
	}
	if len(data) > 0 {
		rel, err := media.ChatImageRelPath(chatID, img.ID, "png")
		if err != nil {
			e.t.Fatalf("rel path: %v", err)
		}
		if err := e.mediaStore.Write(e.ctx, rel, data); err != nil {
			e.t.Fatalf("write image bytes: %v", err)
		}
		img.StoragePath = rel
		if img.MIME == "" {
			img.MIME = media.MIMEPNG
		}
	}
	if err := e.chat.WriteTx(e.ctx, chatID, func(tx storage.Tx) error {
		return insertImageTx(e.ctx, tx, &img)
	}); err != nil {
		e.t.Fatalf("seed image: %v", err)
	}
	return img
}

func (e *testEnv) rawImages(chatID string) []Image {
	e.t.Helper()
	sess, err := e.store.Acquire(e.ctx, chatID)
	if err != nil {
		e.t.Fatalf("Acquire %q: %v", chatID, err)
	}
	defer sess.Release()
	var out []Image
	err = sess.DB.Read(e.ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(e.ctx, imageColumns+` ORDER BY position ASC, id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			img, serr := scanImage(rows)
			if serr != nil {
				return serr
			}
			out = append(out, img)
		}
		return rows.Err()
	})
	if err != nil {
		e.t.Fatalf("read images %q: %v", chatID, err)
	}
	return out
}

func (e *testEnv) rawUpdateStatus(chatID, imageID, status string) {
	e.t.Helper()
	if err := e.chat.WriteTx(e.ctx, chatID, func(tx storage.Tx) error {
		_, err := tx.Exec(e.ctx, `UPDATE chat_image SET status = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
			status, e.clock.Now().UnixMilli(), imageID)
		return err
	}); err != nil {
		e.t.Fatalf("raw update status: %v", err)
	}
}

func (e *testEnv) submit(owner generation.Owner, typ string, payload map[string]any, key string) (generation.SubmitResult, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		e.t.Fatalf("marshal payload: %v", err)
	}
	return e.gen.Submit(context.Background(), generation.SubmitRequest{
		Owner: owner, Type: typ, Payload: raw, IdempotencyKey: key,
	})
}

func (e *testEnv) mustSubmit(owner generation.Owner, typ string, payload map[string]any, key string) generation.SubmitResult {
	e.t.Helper()
	res, err := e.submit(owner, typ, payload, key)
	if err != nil {
		e.t.Fatalf("Submit(%s): %v", typ, err)
	}
	return res
}

func (e *testEnv) waitActionTerminal(owner generation.Owner, actionID string) generation.Action {
	e.t.Helper()
	e.releaseProvider()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		act, err := e.gen.GetAction(context.Background(), owner, actionID)
		if err != nil {
			e.t.Fatalf("GetAction: %v", err)
		}
		if act.State == "done" || act.State == "cancelled" || act.State == "error" {
			return act
		}
		time.Sleep(2 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for action %s terminal", actionID)
	return generation.Action{}
}

type jobEvent struct {
	Seq   int64
	Event string
	Data  json.RawMessage
}

type collectResult struct {
	Events []jobEvent
	Err    error
}

func readEvents(stream *generation.EventStream) ([]jobEvent, error) {
	defer stream.Close()
	var out []jobEvent
	for {
		seq, event, data, err := stream.Next(context.Background())
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return out, err
		}
		out = append(out, jobEvent{Seq: seq, Event: event, Data: json.RawMessage(append([]byte(nil), data...))})
	}
}

func (e *testEnv) collect(owner generation.Owner, res generation.SubmitResult) <-chan collectResult {
	e.t.Helper()
	stream, err := e.gen.OpenActionStream(context.Background(), owner, res.Action.ID, 0)
	if err != nil {
		e.t.Fatalf("OpenActionStream: %v", err)
	}
	ch := make(chan collectResult, 1)
	go func() {
		evs, rerr := readEvents(stream)
		ch <- collectResult{Events: evs, Err: rerr}
	}()
	return ch
}

func artifactRows(t *testing.T, events []jobEvent, kind string) []json.RawMessage {
	t.Helper()
	var out []json.RawMessage
	for _, ev := range events {
		if ev.Event != "artifact" {
			continue
		}
		var payload struct {
			Kind string          `json:"kind"`
			Row  json.RawMessage `json:"row"`
		}
		if err := json.Unmarshal(ev.Data, &payload); err != nil {
			t.Fatalf("decode artifact: %v", err)
		}
		if payload.Kind == kind {
			out = append(out, payload.Row)
		}
	}
	return out
}

func artifactImages(t *testing.T, events []jobEvent) []Image {
	t.Helper()
	rows := artifactRows(t, events, "image")
	out := make([]Image, 0, len(rows))
	for _, raw := range rows {
		var img Image
		if err := json.Unmarshal(raw, &img); err != nil {
			t.Fatalf("decode image artifact: %v", err)
		}
		out = append(out, img)
	}
	return out
}

func eventNames(events []jobEvent) []string {
	out := make([]string, 0, len(events))
	for _, ev := range events {
		out = append(out, ev.Event)
	}
	return out
}
