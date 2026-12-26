package images

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func chatOwner(chatID string) generation.Owner {
	return generation.Owner{Kind: generation.OwnerChat, ID: chatID}
}

func entityOwner(id string) generation.Owner {
	return generation.Owner{Kind: generation.OwnerCharacter, ID: id}
}

func universeOwner(id string) generation.Owner {
	return generation.Owner{Kind: generation.OwnerUniverse, ID: id}
}

func waitSignal(t *testing.T, ch <-chan struct{}, label string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for %s", label)
	}
}

func TestExecutorChatRawExplicitPersistsBeforeProvider(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("raw")
	var persistedPrompt, persistedStatus string
	env.mu.Lock()
	env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
		img, err := env.mgr.Newest(context.WithoutCancel(ctx), ch.ID, 1)
		if err != nil || len(img) != 1 {
			t.Errorf("Newest during provider call = %+v, %v", img, err)
			return provider.GenerateImageResult{}, err
		}
		persistedPrompt = img[0].Prompt
		persistedStatus = img[0].Status
		// Mutate settings during the provider call; run must not re-read later.
		env.settings.mu.Lock()
		env.settings.profile.Width = 777
		env.settings.mu.Unlock()
		return provider.GenerateImageResult{
			Images:   []provider.GeneratedImage{{Data: testPNG, MIME: media.MIMEPNG}},
			Provider: "openai", Model: "img-model",
		}, nil
	}
	env.mu.Unlock()

	res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{
		"mode": "raw", "prompt": "a cat", "negative": "blur", "focus": "cat",
		"width": 512, "height": 768, "steps": 12, "cfg": 7.5, "seed": 42,
		"connection_id": "conn-image",
	}, "raw-1")
	collectCh := env.collect(chatOwner(ch.ID), res)
	env.releaseProvider()
	cr := <-collectCh
	if cr.Err != nil {
		t.Fatalf("collect: %v", cr.Err)
	}
	if len(env.texts()) != 0 {
		t.Fatalf("textgen called %d times for explicit prompt", len(env.texts()))
	}
	requests := env.requests()
	if len(requests) != 1 {
		t.Fatalf("image requests = %d, want 1", len(requests))
	}
	req := requests[0]
	if req.ConnectionID != "conn-image" || req.Prompt != "a cat" || req.Negative != "blur" ||
		req.Width != 512 || req.Height != 768 || req.Steps != 12 || floatPtrVal(req.CFG) != 7.5 || int64PtrVal(req.Seed) != 42 {
		t.Fatalf("image request = %+v", req)
	}
	if persistedPrompt != "a cat" || persistedStatus != StatusGenerating {
		t.Fatalf("row during provider call prompt=%q status=%q", persistedPrompt, persistedStatus)
	}
	arts := artifactImages(t, cr.Events)
	if len(arts) != 4 {
		t.Fatalf("image artifacts = %d (%v), want 4", len(arts), eventNames(cr.Events))
	}
	wantStatuses := []string{StatusQueued, StatusGenerating, StatusGenerating, StatusReady}
	for i, want := range wantStatuses {
		if arts[i].Status != want {
			t.Fatalf("artifact[%d] status = %q, want %q", i, arts[i].Status, want)
		}
	}
	last := arts[len(arts)-1]
	if last.Prompt != "a cat" || last.Origin != OriginRaw || last.Negative != "blur" ||
		last.Focus != "cat" || last.Width != 512 || last.Height != 768 || last.Steps != 12 ||
		last.Cfg != 7.5 || last.Seed != 42 || last.MIME != media.MIMEPNG ||
		last.Provider != "openai" || last.Model != "img-model" {
		t.Fatalf("ready artifact = %+v", last)
	}
	for _, raw := range artifactRows(t, cr.Events, "image") {
		if strings.Contains(string(raw), "storage_path") {
			t.Fatalf("image artifact leaked storage_path: %s", string(raw))
		}
	}
	if last.Revision != 4 {
		t.Fatalf("ready revision = %d, want 4", last.Revision)
	}
	act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
	if act.State != "done" || act.Outcome["image_id"] != last.ID || act.Outcome["status"] != StatusReady {
		t.Fatalf("terminal action = %+v", act)
	}
	got, err := env.mgr.Get(env.ctx, ch.ID, last.ID)
	if err != nil || got.Status != StatusReady || got.Width != 512 || got.Prompt != "a cat" ||
		got.StoragePath != "images/"+ch.ID+"/"+last.ID+".png" {
		t.Fatalf("final row = %+v, %v", got, err)
	}
	f, _, err := env.mgr.OpenBytes(env.ctx, ch.ID, last.ID)
	if err != nil {
		t.Fatalf("OpenBytes: %v", err)
	}
	data, _ := io.ReadAll(f)
	_ = f.Close()
	if string(data) != string(testPNG) {
		t.Fatalf("stored bytes = %q", data)
	}
}

func TestExecutorChatSceneTextgenAndExplicitSkip(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("scene")
	env.settings.mu.Lock()
	env.settings.chatConn[ch.ID] = "conn-chat"
	env.settings.pieces = ImagePromptPieces{Style: "IMG STYLE", TextgenPre: "IMG PRE", TextgenPost: "IMG POST"}
	env.settings.mu.Unlock()
	env.mu.Lock()
	env.promptSnap = scroll.Snapshot{
		Rows: []scroll.Row{
			{ID: "r1", Position: 1000, Role: "user", Text: "old turn one"},
			{ID: "r2", Position: 2000, Role: "assistant", Text: "old reply one"},
			{ID: "r3", Position: 3000, Role: "user", Text: "recent user"},
			{ID: "r4", Position: 4000, Role: "assistant", Text: "recent reply"},
			{ID: "r5", Position: 5000, Role: "user", Text: "third user"},
			{ID: "r6", Position: 6000, Role: "assistant", Text: "third reply"},
		},
		Settings: scroll.ChatSettings{UserDisplayName: "Hero"},
		Scroll:   scroll.ScrollSettings{TurnGrouping: scroll.GroupingFullRound},
		ImagePrompts: scroll.ImagePrompts{
			Pre: "IMG PRE", Style: "IMG STYLE", Post: "IMG POST",
		},
	}
	env.generateTextFn = func(ctx context.Context, connID string, msgs []api.Message) (string, string, error) {
		return "  painted scene  ", "resp-99", nil
	}
	env.mu.Unlock()

	res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "scene"}, "scene-1")
	collectCh := env.collect(chatOwner(ch.ID), res)
	env.releaseProvider()
	cr := <-collectCh
	if cr.Err != nil {
		t.Fatalf("collect: %v", cr.Err)
	}
	texts := env.texts()
	if len(texts) != 1 {
		t.Fatalf("textgen calls = %d, want 1", len(texts))
	}
	if texts[0].ConnectionID != "conn-chat" {
		t.Fatalf("textgen connection = %q", texts[0].ConnectionID)
	}
	var joined strings.Builder
	for _, msg := range texts[0].Messages {
		joined.WriteString(msg.Content)
		joined.WriteString("\n")
	}
	all := joined.String()
	for _, want := range []string{"IMG PRE", "IMG STYLE", "IMG POST", "recent user", "third user", "third reply"} {
		if !strings.Contains(all, want) {
			t.Fatalf("textgen messages missing %q: %s", want, all)
		}
	}
	for _, dropped := range []string{"old turn one", "old reply one"} {
		if strings.Contains(all, dropped) {
			t.Fatalf("textgen messages included capped turn %q: %s", dropped, all)
		}
	}
	arts := artifactImages(t, cr.Events)
	if len(arts) < 3 {
		t.Fatalf("artifacts = %v", eventNames(cr.Events))
	}
	last := arts[len(arts)-1]
	if last.Prompt != "painted scene" || last.Origin != OriginScene || last.Status != StatusReady {
		t.Fatalf("ready artifact = %+v", last)
	}
	if len(env.requests()) != 1 || env.requests()[0].Prompt != "painted scene" {
		t.Fatalf("provider requests = %+v", env.requests())
	}

	// Scene explicit prompt skips textgen; focus maps to manual origin.
	res2 := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "scene", "prompt": "explicit scene"}, "scene-2")
	act2 := env.waitActionTerminal(chatOwner(ch.ID), res2.Action.ID)
	if act2.State != "done" {
		t.Fatalf("explicit scene action = %+v", act2)
	}
	if len(env.texts()) != 1 {
		t.Fatalf("explicit prompt triggered textgen")
	}
	rowID2, _ := act2.Outcome["image_id"].(string)
	row2, err := env.mgr.Get(env.ctx, ch.ID, rowID2)
	if err != nil || row2.Prompt != "explicit scene" || row2.Origin != OriginScene {
		t.Fatalf("explicit scene row = %+v, %v", row2, err)
	}
	res3 := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "focus", "prompt": "focus scene"}, "scene-3")
	act3 := env.waitActionTerminal(chatOwner(ch.ID), res3.Action.ID)
	if act3.State != "done" {
		t.Fatalf("focus action = %+v", act3)
	}
	rowID3, _ := act3.Outcome["image_id"].(string)
	row3, _ := env.mgr.Get(env.ctx, ch.ID, rowID3)
	if row3.Origin != OriginManual || row3.Prompt != "focus scene" {
		t.Fatalf("focus row = %+v", row3)
	}
}

func TestCapTextgenSnapshot(t *testing.T) {
	snap := scroll.Snapshot{
		Rows: []scroll.Row{
			{ID: "a1", Position: 1000, Role: "user", Text: "a"},
			{ID: "a2", Position: 2000, Role: "user", Text: "b"},
			{ID: "a3", Position: 3000, Role: "user", Text: "c"},
		},
		Scroll: scroll.ScrollSettings{TurnGrouping: scroll.GroupingFullRound},
	}
	chatSize := 9000
	snap.Settings.MaxTokens = &chatSize
	capped, err := capTextgenSnapshot(snap, ImageSettings{MaxTokens: 321, MaxTurns: 2})
	if err != nil {
		t.Fatalf("capTextgenSnapshot: %v", err)
	}
	// The description limit is no context size, and neither is the chat's override.
	if capped.Settings.MaxTokens != nil {
		t.Fatalf("capped MaxTokens = %v", capped.Settings.MaxTokens)
	}
	if len(capped.Rows) != 2 || capped.Rows[0].ID != "a2" || capped.Rows[1].ID != "a3" {
		t.Fatalf("capped rows = %+v", capped.Rows)
	}
	// Source snapshot untouched (pointer not aliased).
	if snap.Settings.MaxTokens == nil || *snap.Settings.MaxTokens != 9000 {
		t.Fatalf("source snapshot mutated: %v", *snap.Settings.MaxTokens)
	}
}

func TestExecutorRegenerateVariantsAndOverrides(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("variants")
	res1 := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{
		"mode": "raw", "prompt": "source prompt", "width": 640, "height": 480,
	}, "var-1")
	act1 := env.waitActionTerminal(chatOwner(ch.ID), res1.Action.ID)
	if act1.State != "done" {
		t.Fatalf("source action = %+v", act1)
	}
	id1, _ := act1.Outcome["image_id"].(string)
	src, err := env.mgr.Get(env.ctx, ch.ID, id1)
	if err != nil || src.Status != StatusReady {
		t.Fatalf("source row = %+v, %v", src, err)
	}

	res2 := env.mustSubmit(chatOwner(ch.ID), "image.regenerate", map[string]any{
		"image_id": id1,
		"overrides": map[string]any{
			"prompt": "variant prompt", "width": 800, "seed": 77, "negative": "n2",
		},
	}, "var-2")
	act2 := env.waitActionTerminal(chatOwner(ch.ID), res2.Action.ID)
	if act2.State != "done" {
		t.Fatalf("regenerate action = %+v", act2)
	}
	id2, _ := act2.Outcome["image_id"].(string)
	if id2 == id1 {
		t.Fatalf("regenerate reused source id")
	}
	variant, _ := env.mgr.Get(env.ctx, ch.ID, id2)
	if variant.VariantOf != id1 || variant.Prompt != "variant prompt" || variant.Width != 800 ||
		variant.Height != 480 || variant.Seed != 77 || variant.Negative != "n2" ||
		variant.Status != StatusReady || variant.Position <= src.Position {
		t.Fatalf("variant row = %+v", variant)
	}
	if len(env.requests()) < 2 || env.requests()[1].Prompt != "variant prompt" {
		t.Fatalf("variant provider request = %+v", env.requests())
	}
	srcAfter, _ := env.mgr.Get(env.ctx, ch.ID, id1)
	if !reflect.DeepEqual(src, srcAfter) {
		t.Fatalf("source row mutated:\nbefore=%+v\nafter=%+v", src, srcAfter)
	}

	// Regenerating a variant keeps the group root.
	res3 := env.mustSubmit(chatOwner(ch.ID), "image.regenerate", map[string]any{
		"image_id":  id2,
		"overrides": map[string]any{"prompt": "variant two"},
	}, "var-3")
	act3 := env.waitActionTerminal(chatOwner(ch.ID), res3.Action.ID)
	if act3.State != "done" {
		t.Fatalf("regenerate2 action = %+v", act3)
	}
	id3, _ := act3.Outcome["image_id"].(string)
	v3, _ := env.mgr.Get(env.ctx, ch.ID, id3)
	if v3.VariantOf != id1 {
		t.Fatalf("variant3 VariantOf = %q, want root %q", v3.VariantOf, id1)
	}

	rowsBefore := len(env.rawImages(ch.ID))
	if _, err := env.submit(chatOwner(ch.ID), "image.regenerate", map[string]any{
		"image_id": id1, "overrides": map[string]any{"bogus": 1},
	}, "var-bad-key"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown override err = %v, want validation", err)
	}
	if _, err := env.submit(chatOwner(ch.ID), "image.regenerate", map[string]any{
		"image_id": id1, "overrides": map[string]any{"width": -1},
	}, "var-bad-width"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative override err = %v, want validation", err)
	}
	if _, err := env.submit(chatOwner(ch.ID), "image.regenerate", map[string]any{
		"image_id": "missing-image",
	}, "var-missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing source err = %v, want not_found", err)
	}
	if got := len(env.rawImages(ch.ID)); got != rowsBefore {
		t.Fatalf("failed validations inserted rows: %d -> %d", rowsBefore, got)
	}
}

func TestValidateActionTypedAndBackendSelection(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("validate")
	owner := chatOwner(ch.ID)
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"mode": "raw", "prompt": "  "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("raw missing prompt err = %v, want validation", err)
	}
	if _, err := env.submit(owner, "image", map[string]any{"mode": "raw", "prompt": ""}, "val-raw"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("submit raw missing prompt err = %v", err)
	}
	// Missing profile/chat connection -> NotConfigured.
	env.settings.mu.Lock()
	env.settings.profile.ConnectionID = ""
	env.settings.mu.Unlock()
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x"}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("missing connection err = %v, want not_configured", err)
	}
	env.settings.mu.Lock()
	env.settings.profile.ConnectionID = "conn-image"
	env.settings.mu.Unlock()
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x", "connection_id": "missing"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing connection id err = %v, want not_found", err)
	}
	// Unsupported connection type / protocol -> typed errors.
	env.settings.mu.Lock()
	env.settings.profile.ConnectionID = "conn-bad"
	env.settings.mu.Unlock()
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad connection type err = %v, want validation", err)
	}
	env.settings.mu.Lock()
	env.settings.profile.ConnectionID = "conn-proto"
	env.settings.mu.Unlock()
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x"}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("bad protocol err = %v, want not_configured", err)
	}
	env.settings.mu.Lock()
	env.settings.profile.ConnectionID = "conn-image"
	env.settings.mu.Unlock()
	// Chat-type native connection is selectable through action override.
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x", "connection_id": "conn-chat"}); err != nil {
		t.Fatalf("native chat connection override rejected: %v", err)
	}
	res := env.mustSubmit(owner, "image", map[string]any{"prompt": "native", "connection_id": "conn-chat"}, "val-native")
	act := env.waitActionTerminal(owner, res.Action.ID)
	if act.State != "done" {
		t.Fatalf("native action = %+v", act)
	}
	if len(env.requests()) == 0 || env.requests()[len(env.requests())-1].ConnectionID != "conn-chat" {
		t.Fatalf("native connection request = %+v", env.requests())
	}
	// Anchor and variant validation.
	assistant := env.appendRow(ch.ID, "assistant", "a", posPtr(1000))
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x", "anchor_turn_id": "nope"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing anchor err = %v, want not_found", err)
	}
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x", "anchor_turn_id": assistant.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("non-boundary anchor err = %v, want validation", err)
	}
	if err := env.mgr.ValidateAction(env.ctx, owner, "image", map[string]any{"prompt": "x", "variant_of": "missing"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing variant err = %v, want not_found", err)
	}
	// Non-image actions are ignored.
	if err := env.mgr.ValidateAction(env.ctx, owner, "send", map[string]any{}); err != nil {
		t.Fatalf("send validate err = %v", err)
	}
	if err := env.mgr.ValidateAction(env.ctx, owner, "cancel", map[string]any{}); err != nil {
		t.Fatalf("cancel validate err = %v", err)
	}
}

func TestAnchorDefaultsNoBoundaryRowsIsNull(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("no-boundary")
	env.appendRow(ch.ID, "assistant", "orphan reply", posPtr(1000))
	res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "no-boundary-1")
	act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
	if act.State != "done" {
		t.Fatalf("no-boundary action = %+v", act)
	}
	id, _ := act.Outcome["image_id"].(string)
	row, err := env.mgr.Get(env.ctx, ch.ID, id)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if row.AnchorTurnID != nil {
		t.Fatalf("non-boundary chat anchor = %v, want nil", *row.AnchorTurnID)
	}
}

func TestExecutorUnsupportedProviderImageTypesRejectedTyped(t *testing.T) {
	cases := []struct {
		name string
		data []byte
	}{
		{"bmp", append([]byte("BM"), make([]byte, 64)...)},
		{"svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>`)},
	}
	for _, tc := range cases {
		t.Run("chat "+tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			ch := env.createChat("unsupported-chat-" + tc.name)
			env.mu.Lock()
			env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
				return provider.GenerateImageResult{Images: []provider.GeneratedImage{{Data: tc.data, MIME: "image/bmp"}}}, nil
			}
			env.mu.Unlock()
			res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "unsupported-"+tc.name)
			act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
			if act.State != "error" || act.Outcome["code"] != string(apperr.CodeUpstream) {
				t.Fatalf("unsupported action = %+v, want upstream error", act)
			}
			rows := env.rawImages(ch.ID)
			if len(rows) != 1 || rows[0].Status != StatusError || rows[0].StoragePath != "" ||
				!strings.Contains(rows[0].Error, "unsupported image type") {
				t.Fatalf("unsupported row = %+v", rows)
			}
			entries, err := os.ReadDir(filepath.Join(env.dir, "media", "images", ch.ID))
			if err == nil && len(entries) != 0 {
				t.Fatalf("unsupported chat image persisted bytes: %v", entries)
			}
			if err != nil && !os.IsNotExist(err) {
				t.Fatalf("read chat media dir: %v", err)
			}
		})
		t.Run("entity "+tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			env.mu.Lock()
			env.entities["char1"] = EntityDetails{Name: "Mira"}
			env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
				return provider.GenerateImageResult{Images: []provider.GeneratedImage{{Data: tc.data, MIME: "image/bmp"}}}, nil
			}
			env.mu.Unlock()
			res := env.mustSubmit(entityOwner("char1"), "image.generate", map[string]any{"mode": "raw", "prompt": "p"}, "unsupported-entity-"+tc.name)
			act := env.waitActionTerminal(entityOwner("char1"), res.Action.ID)
			if act.State != "error" || act.Outcome["code"] != string(apperr.CodeUpstream) {
				t.Fatalf("unsupported entity action = %+v, want upstream error", act)
			}
			assets, err := env.mediaMgr.List(env.ctx, "character", "char1")
			if err != nil || len(assets) != 0 {
				t.Fatalf("unsupported entity assets = %+v, %v", assets, err)
			}
			entries, err := os.ReadDir(filepath.Join(env.dir, "media", "gallery", "character", "char1"))
			if err == nil && len(entries) != 0 {
				t.Fatalf("unsupported entity persisted bytes: %v", entries)
			}
			if err != nil && !os.IsNotExist(err) {
				t.Fatalf("read entity media dir: %v", err)
			}
		})
	}
}

func TestCleanupCanceledEntityAssetSurfacesFailure(t *testing.T) {
	env := newTestEnv(t)
	env.mu.Lock()
	env.entities["char1"] = EntityDetails{Name: "Mira"}
	env.mu.Unlock()
	asset, err := env.mediaMgr.Add(env.ctx, "character", "char1", testPNG, []string{"generated"}, "prompt")
	if err != nil {
		t.Fatalf("Add: %v", err)
	}
	// Replace the stored file with a directory so Media.Delete's byte removal
	// fails after its row CAS delete.
	full := filepath.Join(env.dir, "media", filepath.FromSlash(asset.StoragePath))
	if err := os.Remove(full); err != nil {
		t.Fatalf("remove asset file: %v", err)
	}
	if err := os.Mkdir(full, 0o755); err != nil {
		t.Fatalf("mkdir asset path: %v", err)
	}
	var buf strings.Builder
	env.mgr.logger = slog.New(slog.NewTextHandler(&buf, nil))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err = env.mgr.cleanupCanceledEntityAsset(ctx, "character", "char1", asset)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cleanup err = %v, want join with context.Canceled", err)
	}
	if !strings.Contains(err.Error(), "cleanup canceled entity asset") {
		t.Fatalf("cleanup err missing cleanup context: %v", err)
	}
	if !strings.Contains(buf.String(), "entity asset cleanup after cancel failed") {
		t.Fatalf("cleanup failure not logged: %q", buf.String())
	}
}

func TestAnchorDefaultsAndExplicit(t *testing.T) {
	env := newTestEnv(t)
	empty := env.createChat("anchor-empty")
	res := env.mustSubmit(chatOwner(empty.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "anchor-empty-1")
	act := env.waitActionTerminal(chatOwner(empty.ID), res.Action.ID)
	if act.State != "done" {
		t.Fatalf("empty chat action = %+v", act)
	}
	emptyID, _ := act.Outcome["image_id"].(string)
	emptyRow, _ := env.mgr.Get(env.ctx, empty.ID, emptyID)
	if emptyRow.AnchorTurnID != nil {
		t.Fatalf("empty chat anchor = %v, want nil", *emptyRow.AnchorTurnID)
	}

	ch := env.createChat("anchor-latest")
	r1 := env.appendRow(ch.ID, "user", "u1", posPtr(1000))
	env.appendRow(ch.ID, "assistant", "a1", posPtr(2000))
	r3 := env.appendRow(ch.ID, "user", "u3", posPtr(3000))
	env.appendRow(ch.ID, "assistant", "a3", posPtr(4000))
	res2 := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "anchor-latest-1")
	act2 := env.waitActionTerminal(chatOwner(ch.ID), res2.Action.ID)
	id2, _ := act2.Outcome["image_id"].(string)
	row2, _ := env.mgr.Get(env.ctx, ch.ID, id2)
	if row2.AnchorTurnID == nil || *row2.AnchorTurnID != r3.ID {
		t.Fatalf("default anchor = %v, want %q", row2.AnchorTurnID, r3.ID)
	}
	res3 := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{
		"mode": "raw", "prompt": "p2", "anchor_turn_id": r1.ID,
	}, "anchor-latest-2")
	act3 := env.waitActionTerminal(chatOwner(ch.ID), res3.Action.ID)
	id3, _ := act3.Outcome["image_id"].(string)
	row3, _ := env.mgr.Get(env.ctx, ch.ID, id3)
	if row3.AnchorTurnID == nil || *row3.AnchorTurnID != r1.ID {
		t.Fatalf("explicit anchor = %v, want %q", row3.AnchorTurnID, r1.ID)
	}
}

func TestExecutorChatFailureCancelAndLateTransitions(t *testing.T) {
	t.Run("provider failure", func(t *testing.T) {
		env := newTestEnv(t)
		ch := env.createChat("fail")
		env.mu.Lock()
		env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
			return provider.GenerateImageResult{}, apperr.New(apperr.CodeUpstream, "boom", nil)
		}
		env.mu.Unlock()
		res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "fail-1")
		collectCh := env.collect(chatOwner(ch.ID), res)
		env.releaseProvider()
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		arts := artifactImages(t, cr.Events)
		if len(arts) < 4 {
			t.Fatalf("artifacts = %v", eventNames(cr.Events))
		}
		last := arts[len(arts)-1]
		if last.Status != StatusError || last.Error != "boom" {
			t.Fatalf("error artifact = %+v", last)
		}
		for _, raw := range artifactRows(t, cr.Events, "image") {
			if strings.Contains(string(raw), "storage_path") {
				t.Fatalf("error artifact leaked storage_path: %s", string(raw))
			}
		}
		act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
		if act.State != "error" || act.Outcome["code"] != string(apperr.CodeUpstream) {
			t.Fatalf("failure action = %+v", act)
		}
		_, hasAttempt := act.Outcome["attempt_errors"]
		if !hasAttempt {
			t.Fatalf("failure outcome missing attempt_errors: %+v", act.Outcome)
		}
	})

	t.Run("cancel mid provider", func(t *testing.T) {
		env := newTestEnv(t)
		ch := env.createChat("cancel")
		res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "cancel-1")
		collectCh := env.collect(chatOwner(ch.ID), res)
		waitSignal(t, env.providerStarted, "provider start")
		cancelRes := env.mustSubmit(chatOwner(ch.ID), "cancel", map[string]any{}, "cancel-action")
		_ = cancelRes
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		arts := artifactImages(t, cr.Events)
		if len(arts) == 0 || arts[len(arts)-1].Status != StatusCancelled || arts[len(arts)-1].Error != "" {
			t.Fatalf("cancel artifacts = %+v", arts)
		}
		act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
		if act.State != "cancelled" {
			t.Fatalf("cancel action = %+v", act)
		}
		row, err := env.mgr.Get(env.ctx, ch.ID, arts[len(arts)-1].ID)
		if err != nil || row.Status != StatusCancelled || row.Error != "" || row.StoragePath != "" {
			t.Fatalf("cancelled row = %+v, %v", row, err)
		}
		rel, _ := media.ChatImageRelPath(ch.ID, row.ID, "png")
		if _, _, err := env.mediaStore.Open(env.ctx, rel); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("cancelled bytes exist: %v", err)
		}
	})

	t.Run("late finish after cancel row", func(t *testing.T) {
		env := newTestEnv(t)
		ch := env.createChat("late-finish")
		res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "late-1")
		collectCh := env.collect(chatOwner(ch.ID), res)
		waitSignal(t, env.providerStarted, "provider start")
		rows := env.rawImages(ch.ID)
		if len(rows) != 1 {
			t.Fatalf("rows = %+v", rows)
		}
		imageID := rows[0].ID
		env.rawUpdateStatus(ch.ID, imageID, StatusCancelled)
		env.releaseProvider()
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		for _, img := range artifactImages(t, cr.Events) {
			if img.Status == StatusReady || img.Status == StatusError {
				t.Fatalf("late finish emitted overwrite artifact: %+v", img)
			}
		}
		act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
		if act.State != "cancelled" {
			t.Fatalf("late finish action = %+v", act)
		}
		row, _ := env.mgr.Get(env.ctx, ch.ID, imageID)
		if row.Status != StatusCancelled || row.StoragePath != "" {
			t.Fatalf("late finish row = %+v", row)
		}
		rel, _ := media.ChatImageRelPath(ch.ID, imageID, "png")
		if _, _, err := env.mediaStore.Open(env.ctx, rel); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("late finish orphan bytes exist: %v", err)
		}
	})

	t.Run("late error after cancel row", func(t *testing.T) {
		env := newTestEnv(t)
		ch := env.createChat("late-error")
		env.mu.Lock()
		env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
			return provider.GenerateImageResult{}, apperr.New(apperr.CodeUpstream, "late", nil)
		}
		env.mu.Unlock()
		res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "raw", "prompt": "p"}, "late-err-1")
		collectCh := env.collect(chatOwner(ch.ID), res)
		waitSignal(t, env.providerStarted, "provider start")
		rows := env.rawImages(ch.ID)
		imageID := rows[0].ID
		env.rawUpdateStatus(ch.ID, imageID, StatusCancelled)
		env.releaseProvider()
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		for _, img := range artifactImages(t, cr.Events) {
			if img.Status == StatusError || img.Status == StatusReady {
				t.Fatalf("late error emitted overwrite artifact: %+v", img)
			}
		}
		act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
		if act.State != "cancelled" {
			t.Fatalf("late error action = %+v", act)
		}
		row, _ := env.mgr.Get(env.ctx, ch.ID, imageID)
		if row.Status != StatusCancelled || row.Error != "" {
			t.Fatalf("late error row = %+v", row)
		}
	})

	t.Run("empty textgen text errors", func(t *testing.T) {
		env := newTestEnv(t)
		ch := env.createChat("empty-text")
		env.settings.mu.Lock()
		env.settings.chatConn[ch.ID] = "conn-chat"
		env.settings.mu.Unlock()
		env.mu.Lock()
		env.promptSnap = scroll.Snapshot{
			Rows:     []scroll.Row{{ID: "r1", Position: 1000, Role: "user", Text: "hello"}},
			Settings: scroll.ChatSettings{},
			Scroll:   scroll.ScrollSettings{TurnGrouping: scroll.GroupingFullRound},
		}
		env.generateTextFn = func(ctx context.Context, connID string, msgs []api.Message) (string, string, error) {
			return "   ", "resp-empty", nil
		}
		env.mu.Unlock()
		res := env.mustSubmit(chatOwner(ch.ID), "image", map[string]any{"mode": "scene"}, "empty-text-1")
		act := env.waitActionTerminal(chatOwner(ch.ID), res.Action.ID)
		if act.State != "error" || act.Outcome["code"] != string(apperr.CodeUpstream) {
			t.Fatalf("empty textgen action = %+v", act)
		}
		if len(env.requests()) != 0 {
			t.Fatalf("provider called after empty textgen")
		}
		rows := env.rawImages(ch.ID)
		if len(rows) != 1 || rows[0].Status != StatusError || !strings.Contains(rows[0].Error, "empty text") {
			t.Fatalf("empty textgen row = %+v", rows)
		}
	})
}

func TestExecutorEntityImageFlow(t *testing.T) {
	t.Run("deterministic prompt and asset", func(t *testing.T) {
		env := newTestEnv(t)
		details := EntityDetails{
			Name: "Mira", Description: "A tall ranger", Note: "Likes rain",
			Tags: []string{"ranger", "calm"},
		}
		env.mu.Lock()
		env.entities["char1"] = details
		env.mu.Unlock()
		res := env.mustSubmit(entityOwner("char1"), "image.generate", map[string]any{
			"width": 512, "seed": 5, "negative": "blurry",
		}, "entity-1")
		collectCh := env.collect(entityOwner("char1"), res)
		env.releaseProvider()
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		if len(env.texts()) != 0 {
			t.Fatalf("entity prompt used textgen")
		}
		requests := env.requests()
		if len(requests) != 1 {
			t.Fatalf("requests = %d", len(requests))
		}
		req := requests[0]
		wantPrompt := buildEntityPrompt("character", details, env.settings.pieces)
		if req.Prompt != wantPrompt {
			t.Fatalf("entity prompt = %q, want %q", req.Prompt, wantPrompt)
		}
		for _, want := range []string{"Portrait of Mira", "A tall ranger", "Likes rain", "ranger, calm", "watercolor", "post"} {
			if !strings.Contains(req.Prompt, want) {
				t.Fatalf("entity prompt missing %q: %s", want, req.Prompt)
			}
		}
		if req.Width != 512 || req.Height != 1024 || req.Steps != 28 || floatPtrVal(req.CFG) != 6.5 ||
			int64PtrVal(req.Seed) != 5 || req.Negative != "blurry" || req.ConnectionID != "conn-image" {
			t.Fatalf("entity request = %+v", req)
		}
		act := env.waitActionTerminal(entityOwner("char1"), res.Action.ID)
		if act.State != "done" {
			t.Fatalf("entity action = %+v", act)
		}
		assetID, _ := act.Outcome["asset_id"].(string)
		if assetID == "" || act.Outcome["entity_kind"] != "character" || act.Outcome["entity_id"] != "char1" ||
			act.Outcome["prompt"] != wantPrompt {
			t.Fatalf("entity outcome = %+v", act.Outcome)
		}
		rows := artifactRows(t, cr.Events, "entity_image")
		if len(rows) != 1 {
			t.Fatalf("entity_image artifacts = %d", len(rows))
		}
		if strings.Contains(string(rows[0]), "storage_path") {
			t.Fatalf("entity_image artifact leaked storage_path: %s", string(rows[0]))
		}
		var asset media.Asset
		if err := json.Unmarshal(rows[0], &asset); err != nil {
			t.Fatalf("decode asset artifact: %v", err)
		}
		if asset.ID != assetID || asset.EntityKind != "character" || asset.EntityID != "char1" ||
			asset.Note != wantPrompt || !reflect.DeepEqual(asset.Tags, []string{"generated"}) ||
			asset.SizeBytes != int64(len(testPNG)) || asset.StoragePath != "" {
			t.Fatalf("asset artifact = %+v", asset)
		}
		assets, err := env.mediaMgr.List(env.ctx, "character", "char1")
		if err != nil || len(assets) != 1 || assets[0].ID != assetID {
			t.Fatalf("media list = %+v, %v", assets, err)
		}
		f, _, err := env.mediaStore.Open(env.ctx, assets[0].StoragePath)
		if err != nil {
			t.Fatalf("open asset bytes: %v", err)
		}
		data, _ := io.ReadAll(f)
		_ = f.Close()
		if string(data) != string(testPNG) {
			t.Fatalf("asset bytes mismatch")
		}
	})

	t.Run("explicit prompt skips deterministic metadata", func(t *testing.T) {
		env := newTestEnv(t)
		env.mu.Lock()
		env.entities["char1"] = EntityDetails{Name: "Mira"}
		env.mu.Unlock()
		res := env.mustSubmit(entityOwner("char1"), "image.generate", map[string]any{
			"mode": "raw", "prompt": "explicit portrait",
		}, "entity-explicit")
		act := env.waitActionTerminal(entityOwner("char1"), res.Action.ID)
		if act.State != "done" {
			t.Fatalf("explicit entity action = %+v", act)
		}
		requests := env.requests()
		if len(requests) != 1 || requests[0].Prompt != "explicit portrait" {
			t.Fatalf("explicit entity requests = %+v", requests)
		}
	})

	t.Run("provider failure leaves no asset", func(t *testing.T) {
		env := newTestEnv(t)
		env.mu.Lock()
		env.entities["char1"] = EntityDetails{Name: "Mira"}
		env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
			return provider.GenerateImageResult{}, apperr.New(apperr.CodeUpstream, "entity boom", nil)
		}
		env.mu.Unlock()
		res := env.mustSubmit(entityOwner("char1"), "image.generate", map[string]any{}, "entity-fail")
		collectCh := env.collect(entityOwner("char1"), res)
		env.releaseProvider()
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		if len(artifactRows(t, cr.Events, "entity_image")) != 0 {
			t.Fatalf("failure emitted entity_image artifact")
		}
		act := env.waitActionTerminal(entityOwner("char1"), res.Action.ID)
		if act.State != "error" || act.Outcome["code"] != string(apperr.CodeUpstream) {
			t.Fatalf("entity failure action = %+v", act)
		}
		assets, err := env.mediaMgr.List(env.ctx, "character", "char1")
		if err != nil || len(assets) != 0 {
			t.Fatalf("assets after failure = %+v, %v", assets, err)
		}
	})

	t.Run("cancel mid provider leaves no asset", func(t *testing.T) {
		env := newTestEnv(t)
		env.mu.Lock()
		env.entities["char1"] = EntityDetails{Name: "Mira"}
		env.mu.Unlock()
		res := env.mustSubmit(entityOwner("char1"), "image.generate", map[string]any{}, "entity-cancel")
		collectCh := env.collect(entityOwner("char1"), res)
		waitSignal(t, env.providerStarted, "entity provider start")
		env.mustSubmit(entityOwner("char1"), "cancel", map[string]any{}, "entity-cancel-action")
		cr := <-collectCh
		if cr.Err != nil {
			t.Fatalf("collect: %v", cr.Err)
		}
		if len(artifactRows(t, cr.Events, "entity_image")) != 0 {
			t.Fatalf("cancel emitted entity_image artifact")
		}
		act := env.waitActionTerminal(entityOwner("char1"), res.Action.ID)
		if act.State != "cancelled" {
			t.Fatalf("entity cancel action = %+v", act)
		}
		assets, err := env.mediaMgr.List(env.ctx, "character", "char1")
		if err != nil || len(assets) != 0 {
			t.Fatalf("assets after cancel = %+v, %v", assets, err)
		}
	})

	t.Run("raw prompt required", func(t *testing.T) {
		env := newTestEnv(t)
		env.mu.Lock()
		env.entities["char1"] = EntityDetails{Name: "Mira"}
		env.mu.Unlock()
		if _, err := env.submit(entityOwner("char1"), "image.generate", map[string]any{"mode": "raw", "prompt": ""}, "entity-raw"); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("entity raw missing prompt err = %v, want validation", err)
		}
	})
}

// TestRefusedImageCallsAreRetried proves the prompt writer and the image call
// both go through the shared retry, which reports each refusal on the job.
func TestRefusedImageCallsAreRetried(t *testing.T) {
	env := newTestEnv(t)
	env.releaseProvider()
	ch := env.createChat("refused")
	owner := chatOwner(ch.ID)
	env.settings.chatConn[ch.ID] = "conn-chat"
	refusal := &api.UpstreamError{Status: 429, Message: "slow down"}
	textCalls, imageCalls := 0, 0
	env.mu.Lock()
	env.generateTextFn = func(context.Context, string, []api.Message) (string, string, error) {
		if textCalls++; textCalls == 1 {
			return "", "", refusal
		}
		return "a scene", "", nil
	}
	env.generateImageFn = func(context.Context, provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
		if imageCalls++; imageCalls == 1 {
			return provider.GenerateImageResult{}, refusal
		}
		return provider.GenerateImageResult{Images: []provider.GeneratedImage{{Data: testPNG, MIME: media.MIMEPNG}}}, nil
	}
	env.mu.Unlock()
	res := env.mustSubmit(owner, "image", map[string]any{"mode": "scene"}, "refused-1")
	cr := <-env.collect(owner, res)
	if cr.Err != nil {
		t.Fatalf("collect: %v", cr.Err)
	}
	if act := env.waitActionTerminal(owner, res.Action.ID); act.State != "done" {
		t.Fatalf("action = %+v, want done after the retries", act)
	}
	if textCalls != 2 || imageCalls != 2 {
		t.Fatalf("text calls = %d, image calls = %d, want 2 and 2", textCalls, imageCalls)
	}
}

func TestQueuedRegenerateOfDeletedSourceExplainsItself(t *testing.T) {
	env := newTestEnv(t)
	defer env.releaseProvider()
	ch := env.createChat("regen-deleted-source")
	owner := chatOwner(ch.ID)
	src := env.seedImage(ch.ID, Image{ID: "srcimg", Position: 5000, Status: StatusReady, Prompt: "src"}, nil)

	env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "blocker"}, "blocker")
	queued := env.mustSubmit(owner, "image.regenerate", map[string]any{"image_id": src.ID}, "queued-regen")
	if err := env.mgr.Delete(env.ctx, ch.ID, src.ID, src.Revision); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	act := env.waitActionTerminal(owner, queued.Action.ID)
	msg, _ := act.Outcome["error"].(string)
	if act.State != "error" || !strings.Contains(msg, "was deleted") {
		t.Fatalf("queued regenerate = %+v", act)
	}
}
