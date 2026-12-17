package images

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func TestAdmissionSnapshotFreezesSettingsBetweenSubmitAndRun(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("snapshot-freeze")
	r1 := env.appendRow(ch.ID, "user", "first anchor", posPtr(1000))
	r2 := env.appendRow(ch.ID, "user", "second anchor", posPtr(2000))
	env.settings.mu.Lock()
	env.settings.profile = ImageSettings{
		ConnectionID: "conn-image", MaxTokens: 900, MaxTurns: 2,
		Width: 640, Height: 480, Steps: 10, Cfg: 4.5,
	}
	env.settings.pieces = ImagePromptPieces{Style: "snap-style", TextgenPre: "snap-pre", TextgenPost: "snap-post"}
	env.settings.mu.Unlock()

	owner := chatOwner(ch.ID)
	first := env.mustSubmit(owner, "image", map[string]any{
		"mode": "raw", "prompt": "first", "anchor_turn_id": r1.ID,
	}, "snap-freeze-1")
	firstCh := env.collect(owner, first)
	waitSignal(t, env.providerStarted, "first provider start")

	second := env.mustSubmit(owner, "image", map[string]any{
		"mode": "raw", "prompt": "second", "anchor_turn_id": r2.ID,
	}, "snap-freeze-2")
	secondCh := env.collect(owner, second)
	stored, err := env.gen.GetAction(context.Background(), owner, second.Action.ID)
	if err != nil {
		t.Fatalf("GetAction second: %v", err)
	}
	snapMap, ok := stored.Payload["snapshot"].(map[string]any)
	if !ok {
		t.Fatalf("stored image action snapshot = %#v", stored.Payload["snapshot"])
	}
	if snapMap["connection_id"] != "conn-image" || snapMap["width"] != float64(640) ||
		snapMap["height"] != float64(480) || snapMap["steps"] != float64(10) ||
		snapMap["cfg"] != float64(4.5) || snapMap["style"] != "snap-style" {
		t.Fatalf("stored snapshot = %#v", snapMap)
	}

	// Edit profile settings while the second action is still queued.
	env.settings.mu.Lock()
	env.settings.profile = ImageSettings{
		ConnectionID: "conn-chat", MaxTokens: 5, MaxTurns: 1,
		Width: 999, Height: 999, Steps: 99, Cfg: 9.5,
	}
	env.settings.pieces = ImagePromptPieces{Style: "changed-style", TextgenPre: "changed-pre", TextgenPost: "changed-post"}
	env.settings.mu.Unlock()

	env.releaseProvider()
	if cr := <-firstCh; cr.Err != nil {
		t.Fatalf("first collect: %v", cr.Err)
	}
	if cr := <-secondCh; cr.Err != nil {
		t.Fatalf("second collect: %v", cr.Err)
	}
	if act := env.waitActionTerminal(owner, first.Action.ID); act.State != "done" {
		t.Fatalf("first action = %+v", act)
	}
	if act := env.waitActionTerminal(owner, second.Action.ID); act.State != "done" {
		t.Fatalf("second action = %+v", act)
	}
	var secondReq *provider.GenerateImageRequest
	for _, req := range env.requests() {
		if req.Prompt == "second" {
			copyReq := req
			secondReq = &copyReq
		}
	}
	if secondReq == nil {
		t.Fatalf("second request not found: %+v", env.requests())
	}
	if secondReq.ConnectionID != "conn-image" || secondReq.Width != 640 || secondReq.Height != 480 ||
		secondReq.Steps != 10 || floatPtrVal(secondReq.CFG) != 4.5 || secondReq.Style != "snap-style" {
		t.Fatalf("second request used mutated settings: %+v", *secondReq)
	}
}

func TestAdmissionSnapshotFreezesChatTextgenSettings(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("snapshot-textgen")
	r1 := env.appendRow(ch.ID, "user", "u1", posPtr(1000))
	env.appendRow(ch.ID, "user", "u2", posPtr(2000))
	env.settings.mu.Lock()
	env.settings.chatConn[ch.ID] = "conn-chat"
	env.settings.mu.Unlock()
	env.mu.Lock()
	env.promptSnap = scroll.Snapshot{
		Rows: []scroll.Row{
			{ID: r1.ID, Position: 1000, Role: "user", Text: "u1"},
			{ID: "r2", Position: 2000, Role: "user", Text: "u2"},
		},
		Settings: scroll.ChatSettings{},
		Scroll:   scroll.ScrollSettings{TurnGrouping: scroll.GroupingFullRound},
	}
	env.mu.Unlock()

	owner := chatOwner(ch.ID)
	first := env.mustSubmit(owner, "image", map[string]any{
		"mode": "raw", "prompt": "blocker", "anchor_turn_id": r1.ID,
	}, "snap-text-1")
	firstCh := env.collect(owner, first)
	waitSignal(t, env.providerStarted, "blocker provider start")

	second := env.mustSubmit(owner, "image", map[string]any{"mode": "scene"}, "snap-text-2")
	// Mutate the image-text connection and prompt pieces after admission; the
	// admitted job still uses the snapshot values.
	env.settings.mu.Lock()
	env.settings.chatConn[ch.ID] = "conn-other"
	env.settings.pieces.TextgenPre = "CHANGED PRE"
	env.settings.pieces.TextgenPost = "CHANGED POST"
	env.settings.chatLayers[ch.ID] = ImageStyleLayers{Profile: "CHANGED STYLE"}
	env.settings.mu.Unlock()
	env.releaseProvider()
	if cr := <-firstCh; cr.Err != nil {
		t.Fatalf("blocker collect: %v", cr.Err)
	}
	if act := env.waitActionTerminal(owner, second.Action.ID); act.State != "done" {
		t.Fatalf("second action = %+v", act)
	}
	texts := env.texts()
	if len(texts) != 1 {
		t.Fatalf("textgen calls = %d, want 1", len(texts))
	}
	if texts[0].ConnectionID != "conn-chat" {
		t.Fatalf("textgen connection = %q, want snapshot conn-chat", texts[0].ConnectionID)
	}
	for _, msg := range texts[0].Messages {
		if strings.Contains(msg.Content, "CHANGED") {
			t.Fatalf("textgen used mutated pieces: %s", msg.Content)
		}
	}
}

func TestLayeredImageStylePrecedence(t *testing.T) {
	if got := resolveImageStyle("built-in"); got != "built-in" {
		t.Fatalf("built-in style = %q", got)
	}
	if got := resolveImageStyle("built-in", "", "  ", "profile"); got != "profile" {
		t.Fatalf("empty layers should inherit: %q", got)
	}
	if got := resolveImageStyle("", "profile", "scenario", "conn", "chat"); got != "chat" {
		t.Fatalf("highest layer should win: %q", got)
	}
	if got := resolveImageStyle(""); got != "" {
		t.Fatalf("all-unset style = %q, want empty", got)
	}
}

func TestExecutorStyleLayerPrecedence(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("style-layers")
	owner := chatOwner(ch.ID)

	setLayers := func(l ImageStyleLayers) {
		env.settings.mu.Lock()
		env.settings.chatLayers[ch.ID] = l
		env.settings.mu.Unlock()
	}
	setConnStyle := func(style string) {
		env.mu.Lock()
		snap := env.conns["conn-image"]
		if style == "" {
			snap.Options = nil
		} else {
			snap.Options = map[string]any{"style": style}
		}
		env.conns["conn-image"] = snap
		env.mu.Unlock()
	}
	run := func(key string) string {
		t.Helper()
		res := env.mustSubmit(owner, "image", map[string]any{"mode": "raw", "prompt": "p", "connection_id": "conn-image"}, key)
		if act := env.waitActionTerminal(owner, res.Action.ID); act.State != "done" {
			t.Fatalf("action %s = %+v", key, act)
		}
		reqs := env.requests()
		return reqs[len(reqs)-1].Style
	}

	setLayers(ImageStyleLayers{Profile: "profile-style"})
	setConnStyle("")
	if got := run("style-profile"); got != "profile-style" {
		t.Fatalf("profile layer = %q", got)
	}
	setLayers(ImageStyleLayers{Profile: "profile-style", Scenario: "scenario-style"})
	if got := run("style-scenario"); got != "scenario-style" {
		t.Fatalf("scenario layer = %q", got)
	}
	setConnStyle("conn-style")
	if got := run("style-connection"); got != "conn-style" {
		t.Fatalf("connection layer = %q", got)
	}
	setLayers(ImageStyleLayers{Profile: "profile-style", Scenario: "scenario-style", ChatOverride: "chat-style"})
	if got := run("style-chat"); got != "chat-style" {
		t.Fatalf("chat override layer = %q", got)
	}
	// Clearing connection style and chat override restores scenario inheritance.
	setConnStyle("")
	setLayers(ImageStyleLayers{Profile: "profile-style", Scenario: "scenario-style"})
	if got := run("style-clear"); got != "scenario-style" {
		t.Fatalf("cleared layers style = %q", got)
	}
	setLayers(ImageStyleLayers{})
	if got := run("style-empty"); got != "" {
		t.Fatalf("all-empty style = %q, want empty", got)
	}
}

func TestExecutorUniverseEntityImageGenerate(t *testing.T) {
	env := newTestEnv(t)
	env.mu.Lock()
	env.entities["world1"] = EntityDetails{
		Name: "Eldoria", Description: "A sunken realm", Tags: []string{"fantasy", "ruins"},
	}
	env.generateImageFn = func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
		return provider.GenerateImageResult{
			Images:   []provider.GeneratedImage{{Data: testPNG, MIME: "image/png"}},
			Provider: "openai", Model: "img-model",
		}, nil
	}
	env.mu.Unlock()
	res := env.mustSubmit(universeOwner("world1"), "image.generate", map[string]any{
		"width": 512, "seed": 9, "negative": "blurry",
	}, "universe-image-1")
	act := env.waitActionTerminal(universeOwner("world1"), res.Action.ID)
	if act.State != "done" {
		t.Fatalf("universe image action = %+v", act)
	}
	if act.Outcome["entity_kind"] != "universe" || act.Outcome["entity_id"] != "world1" {
		t.Fatalf("universe image outcome = %+v", act.Outcome)
	}
	reqs := env.requests()
	if len(reqs) != 1 {
		t.Fatalf("universe image requests = %+v", reqs)
	}
	req := reqs[0]
	for _, want := range []string{"Illustration of Eldoria", "A sunken realm", "fantasy, ruins", "watercolor", "post"} {
		if !strings.Contains(req.Prompt, want) {
			t.Fatalf("universe prompt missing %q: %s", want, req.Prompt)
		}
	}
	if req.Width != 512 || int64PtrVal(req.Seed) != 9 || req.Negative != "blurry" || req.Style != "watercolor" {
		t.Fatalf("universe request = %+v", req)
	}
	assets, err := env.mediaMgr.List(env.ctx, "universe", "world1")
	if err != nil || len(assets) != 1 || assets[0].EntityKind != "universe" || assets[0].EntityID != "world1" {
		t.Fatalf("universe gallery assets = %+v, %v", assets, err)
	}
	if assets[0].Note != req.Prompt {
		t.Fatalf("universe asset note = %q, want prompt", assets[0].Note)
	}
}

func TestUniverseEntityImageValidationAndTargetLock(t *testing.T) {
	env := newTestEnv(t)
	env.mu.Lock()
	env.entities["world1"] = EntityDetails{Name: "Eldoria"}
	env.mu.Unlock()
	owner := universeOwner("world1")
	if err := env.mgr.ValidateAction(env.ctx, owner, "image.generate", map[string]any{"mode": "raw", "prompt": "p"}); err != nil {
		t.Fatalf("universe validate err = %v", err)
	}
	if _, err := env.submit(owner, "image.generate", map[string]any{"mode": "raw", "prompt": ""}, "universe-invalid"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("universe raw invalid err = %v, want validation", err)
	}
	lock, handled, err := env.mgr.ResolveTargetLock(env.ctx, nil, owner, "image.generate", map[string]any{"mode": "raw", "prompt": "p"})
	if err != nil || !handled || lock.ChatID != "universe:world1" || lock.Type != "entity_image" {
		t.Fatalf("universe target lock = %+v handled=%v err=%v", lock, handled, err)
	}
}
