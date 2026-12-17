package httpapi_test

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
)

// newPromptHarness builds the minimal edge stack with injectable PromptDeps.
func newPromptHarness(t *testing.T, prompt *httpapi.PromptDeps) *testHarness {
	t.Helper()
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	defaultsDir, err := filepath.Abs(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("abs defaults: %v", err)
	}
	defs, err := defaults.Load(defaultsDir)
	if err != nil {
		t.Fatalf("load defaults: %v", err)
	}
	sysDB, err := storage.Open(context.Background(), filepath.Join(dataDir, "App_Core.db"), storage.System)
	if err != nil {
		t.Fatalf("open system db: %v", err)
	}
	appCat, ok := defs.Catalog("app")
	if !ok {
		t.Fatalf("app catalog missing")
	}
	clock := time.Now
	sysCfg := config.NewSystemConfig(sysDB, clock, appCat.Schema)
	resolver := config.NewResolver(defs, sysCfg, nil)
	authMgr, err := auth.Open(sysDB, auth.Policy{PBKDF2Iterations: 1000}, clock, func(context.Context) (string, error) {
		return auth.ModeSingle, nil
	})
	if err != nil {
		t.Fatalf("open auth: %v", err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	spaces := space.NewManager(dataDir, defs, clock, space.Options{})
	edge := httpapi.NewServer(httpapi.Deps{
		Auth:         authMgr,
		Spaces:       spaces,
		SystemConfig: sysCfg,
		Resolver:     resolver,
		Defaults:     defs,
		Prompt:       prompt,
		Version:      "test-build",
		Clock:        clock,
		Logger:       logger,
	})
	ts := httptest.NewServer(edge.Handler())
	h := &testHarness{
		t:           t,
		dataDir:     dataDir,
		defaultsDir: defaultsDir,
		sysDB:       sysDB,
		defs:        defs,
		sysCfg:      sysCfg,
		resolver:    resolver,
		authMgr:     authMgr,
		spaces:      spaces,
		edge:        edge,
		ts:          ts,
	}
	t.Cleanup(func() {
		ts.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = spaces.Close(ctx)
		_ = sysDB.Close()
	})
	return h
}

func TestPromptRouteRegistrationMetadata(t *testing.T) {
	wantKeys := []string{
		"GET /chats/{id}/context",
		"POST /chats/{id}/payload",
		"POST /scroll/shares",
		"POST /prompting/tokens",
		"POST /chats/{id}/commands",
		"GET /profile/regex",
		"PUT /profile/regex",
		"POST /chats/{id}/turns/{turnID}/compression-lease",
		"DELETE /chats/{id}/turns/{turnID}/compression-lease",
		"PUT /chats/{id}/turns/{turnID}/compressed",
	}

	baseReg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(baseReg, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	baseCount := len(baseReg.Routes())
	httpapi.RegisterPromptRoutes(baseReg, httpapi.Deps{})
	baseRoutes := baseReg.Routes()
	if len(baseRoutes) != baseCount+len(wantKeys) {
		t.Fatalf("prompt routes = %d, want %d", len(baseRoutes)-baseCount, len(wantKeys))
	}

	// Default module registration mirrors NewServer/docsgen: prompt routes are
	// included through DefaultRouteModules with no duplicates.
	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	if len(full.Routes()) < baseCount+len(wantKeys) {
		t.Fatalf("default routes = %d, want at least %d", len(full.Routes()), baseCount+len(wantKeys))
	}
	seen := map[string]httpapi.Route{}
	for _, rt := range full.Routes() {
		key := rt.Method + " " + rt.Path
		if _, exists := seen[key]; exists {
			t.Fatalf("duplicate route %s", key)
		}
		seen[key] = rt
	}

	for _, key := range wantKeys {
		rt, ok := seen[key]
		if !ok {
			t.Fatalf("missing prompt route %s", key)
		}
		if rt.Access != httpapi.AccessSession {
			t.Fatalf("%s access = %q, want session", key, rt.Access)
		}
		if rt.Summary == "" {
			t.Fatalf("%s summary is empty", key)
		}
		if rt.Request == nil || rt.Response == nil {
			t.Fatalf("%s missing request/response type", key)
		}
	}
	if !httpapi.IsNoRequest(seen["GET /chats/{id}/context"].Request) {
		t.Fatal("GET /chats/{id}/context should use NoRequest")
	}
	if seen["PUT /chats/{id}/turns/{turnID}/compressed"].Response != reflect.TypeOf(httpapi.PromptNoContent{}) {
		t.Fatal("compressed write should respond with PromptNoContent")
	}
	var _ interface{ NoContent() bool } = httpapi.PromptNoContent{}
}

func TestPromptScrollSharesRoute(t *testing.T) {
	h := newPromptHarness(t, nil)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	before := getProfileConfig(t, h, client)

	resp := h.jsonReq(t, client, http.MethodPost, "/scroll/shares", map[string]any{"mcw": 16384})
	resp.expect(t, http.StatusOK)
	var got scroll.ShareDraftResponse
	resp.decode(t, &got)
	want, err := scroll.DraftShares(scroll.ShareDraftRequest{MCW: 16384})
	if err != nil {
		t.Fatalf("DraftShares: %v", err)
	}
	if got.MCW != want.MCW || got.Mode != want.Mode || got.Preset != want.Preset {
		t.Fatalf("shares metadata = %+v, want %+v", got, want)
	}
	if !reflect.DeepEqual(got.Targets, want.Targets) {
		t.Fatalf("shares targets = %+v, want %+v", got.Targets, want.Targets)
	}
	if len(got.Warnings) != len(want.Warnings) {
		t.Fatalf("shares warnings = %v, want %v", got.Warnings, want.Warnings)
	}
	total := got.Targets.Reserved + got.Targets.Verbatim + got.Targets.Compression + got.Targets.Summary
	if total != 16384 {
		t.Fatalf("targets sum = %d, want 16384", total)
	}

	after := getProfileConfig(t, h, client)
	if after.Revision != before.Revision {
		t.Fatalf("shares mutated profile revision: %d != %d", after.Revision, before.Revision)
	}

	for _, mcw := range []int{0, -10} {
		resp = h.jsonReq(t, client, http.MethodPost, "/scroll/shares", map[string]any{"mcw": mcw})
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("mcw=%d code = %q, want validation", mcw, e.Code)
		}
	}

	// Incomplete advanced shares fall back to Simple with a warning.
	resp = h.jsonReq(t, client, http.MethodPost, "/scroll/shares", map[string]any{
		"mcw":    16384,
		"mode":   "advanced",
		"shares": map[string]any{"verbatim": 50},
	})
	resp.expect(t, http.StatusOK)
	var adv scroll.ShareDraftResponse
	resp.decode(t, &adv)
	if len(adv.Warnings) == 0 {
		t.Fatalf("advanced fallback warnings = %v, want warning", adv.Warnings)
	}
}

type promptRegexSnapshot struct {
	Rules    regex.RuleSet `json:"rules"`
	Revision int64         `json:"revision"`
}

func storedProfileRegex(t *testing.T, values map[string]any) (map[string]any, []any, []any) {
	t.Helper()
	prompting, ok := values["prompting"].(map[string]any)
	if !ok {
		t.Fatalf("prompting section missing: %v", values)
	}
	regexMap, ok := prompting["regex"].(map[string]any)
	if !ok {
		t.Fatalf("prompting.regex missing: %v", prompting)
	}
	reqArr, ok := regexMap["request"].([]any)
	if !ok {
		t.Fatalf("stored prompting.regex.request is not an array: %#v", regexMap["request"])
	}
	respArr, ok := regexMap["response"].([]any)
	if !ok {
		t.Fatalf("stored prompting.regex.response is not an array: %#v", regexMap["response"])
	}
	return regexMap, reqArr, respArr
}

func TestPromptProfileRegexRoute(t *testing.T) {
	h := newPromptHarness(t, nil)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	// GET default rules: no request rules, shipped response rule seeds.
	resp := h.jsonReq(t, client, http.MethodGet, "/profile/regex", nil)
	resp.expect(t, http.StatusOK)
	var snap promptRegexSnapshot
	resp.decode(t, &snap)
	if snap.Revision < 1 {
		t.Fatalf("profile regex revision = %d, want >= 1", snap.Revision)
	}
	if len(snap.Rules.Request) != 0 {
		t.Fatalf("default profile regex request = %+v, want empty", snap.Rules.Request)
	}
	if len(snap.Rules.Response) != 2 ||
		snap.Rules.Response[0].ID != "image_tag" || snap.Rules.Response[1].ID != "preplan_summary" {
		t.Fatalf("default profile regex response = %+v, want shipped image_tag+preplan_summary", snap.Rules.Response)
	}
	if snap.Rules.Response[0].Command != "/image $1" || snap.Rules.Response[1].Command != "/lastreply self $1" {
		t.Fatalf("default response rule commands = %q / %q", snap.Rules.Response[0].Command, snap.Rules.Response[1].Command)
	}
	baseRev := snap.Revision

	validRules := regex.RuleSet{
		Request: []regex.Rule{{
			ID:      "r-1",
			Name:    "swap",
			Targets: []string{regex.TargetUserMessage},
			Find:    "foo",
			Replace: "bar",
			History: true,
		}},
		Response: []regex.Rule{},
	}
	resp = h.jsonReq(t, client, http.MethodPut, "/profile/regex", map[string]any{
		"expected_revision": baseRev,
		"rules":             validRules,
	})
	resp.expect(t, http.StatusOK)
	var putResp promptRegexSnapshot
	resp.decode(t, &putResp)
	if putResp.Revision != baseRev+1 {
		t.Fatalf("put revision = %d, want %d", putResp.Revision, baseRev+1)
	}
	if len(putResp.Rules.Request) != 1 {
		t.Fatalf("put returned rules = %+v, want 1 request rule", putResp.Rules)
	}
	rule := putResp.Rules.Request[0]
	if rule.ID != "r-1" || rule.Name != "swap" || rule.Find != "foo" || rule.Replace != "bar" ||
		!rule.History || len(rule.Targets) != 1 || rule.Targets[0] != regex.TargetUserMessage {
		t.Fatalf("put returned rule = %+v", rule)
	}
	if len(putResp.Rules.Response) != 0 {
		t.Fatalf("put returned response rules = %+v, want empty", putResp.Rules.Response)
	}

	// Stored shape keeps explicit request and response arrays.
	cfg := getProfileConfig(t, h, client)
	if cfg.Revision != baseRev+1 {
		t.Fatalf("profile revision = %d, want %d", cfg.Revision, baseRev+1)
	}
	_, reqArr, respArr := storedProfileRegex(t, cfg.Values)
	if len(reqArr) != 1 {
		t.Fatalf("stored request rules = %d, want 1", len(reqArr))
	}
	if len(respArr) != 0 {
		t.Fatalf("stored response rules = %d, want 0", len(respArr))
	}

	// GET returns the persisted rule and revision.
	resp = h.jsonReq(t, client, http.MethodGet, "/profile/regex", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &snap)
	if snap.Revision != baseRev+1 || len(snap.Rules.Request) != 1 || snap.Rules.Request[0].Find != "foo" {
		t.Fatalf("get after put = %+v", snap)
	}

	// Invalid rule sets -> 400 validation, no revision change.
	invalidCases := []struct {
		name  string
		rules regex.RuleSet
		want  string
	}{
		{
			name: "missing find",
			rules: regex.RuleSet{Request: []regex.Rule{{
				Name: "no-find", Targets: []string{regex.TargetUserMessage}, History: true,
			}}},
			want: "find is required",
		},
		{
			name: "unknown target",
			rules: regex.RuleSet{Request: []regex.Rule{{
				Name: "bad-target", Targets: []string{"bogus"}, Find: "a", Replace: "b",
			}}},
			want: "unknown target",
		},
		{
			name: "mixed targets",
			rules: regex.RuleSet{Request: []regex.Rule{{
				Name:    "mixed",
				Targets: []string{regex.TargetUserMessage, regex.TargetToUserResponse},
				Find:    "a",
				Replace: "b",
				History: true,
			}}},
			want: "mix request and response",
		},
	}
	for _, tc := range invalidCases {
		resp = h.jsonReq(t, client, http.MethodPut, "/profile/regex", map[string]any{
			"expected_revision": baseRev + 1,
			"rules":             tc.rules,
		})
		resp.expect(t, http.StatusBadRequest)
		e := resp.errorBody(t)
		if e.Code != "validation" {
			t.Fatalf("%s code = %q, want validation", tc.name, e.Code)
		}
		if !strings.Contains(e.Detail, tc.want) {
			t.Fatalf("%s detail = %q, want %q", tc.name, e.Detail, tc.want)
		}
		current := getProfileConfig(t, h, client)
		if current.Revision != baseRev+1 {
			t.Fatalf("%s mutated revision: %d != %d", tc.name, current.Revision, baseRev+1)
		}
	}

	// Stale expected_revision -> 409 conflict.
	resp = h.jsonReq(t, client, http.MethodPut, "/profile/regex", map[string]any{
		"expected_revision": baseRev,
		"rules":             validRules,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("stale put code = %q, want conflict", e.Code)
	}
	current := getProfileConfig(t, h, client)
	if current.Revision != baseRev+1 {
		t.Fatalf("stale put mutated revision: %d != %d", current.Revision, baseRev+1)
	}

	// Clearing rules stores explicit empty request and response arrays.
	resp = h.jsonReq(t, client, http.MethodPut, "/profile/regex", map[string]any{
		"expected_revision": baseRev + 1,
		"rules":             regex.RuleSet{Request: []regex.Rule{}, Response: []regex.Rule{}},
	})
	resp.expect(t, http.StatusOK)
	var cleared promptRegexSnapshot
	resp.decode(t, &cleared)
	if cleared.Revision != baseRev+2 || len(cleared.Rules.Request) != 0 || len(cleared.Rules.Response) != 0 {
		t.Fatalf("clear response = %+v", cleared)
	}
	cfg = getProfileConfig(t, h, client)
	if cfg.Revision != baseRev+2 {
		t.Fatalf("profile revision after clear = %d, want %d", cfg.Revision, baseRev+2)
	}
	_, reqArr, respArr = storedProfileRegex(t, cfg.Values)
	if len(reqArr) != 0 || len(respArr) != 0 {
		t.Fatalf("cleared stored rules = %d/%d, want 0/0", len(reqArr), len(respArr))
	}
}

func TestPromptTokensRoute(t *testing.T) {
	var gotConn string
	var gotTexts []string
	calls := 0
	deps := &httpapi.PromptDeps{
		CountTexts: func(_ context.Context, sp *space.Space, connectionID string, texts []string) ([]int, string, error) {
			calls++
			if sp == nil {
				t.Error("CountTexts received nil space")
			}
			gotConn = connectionID
			gotTexts = append([]string(nil), texts...)
			counts := make([]int, len(texts))
			for i, text := range texts {
				counts[i] = len(text)
			}
			return counts, "test-enc", nil
		},
	}
	h := newPromptHarness(t, deps)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPost, "/prompting/tokens", map[string]any{
		"connection_id": "conn-1",
		"texts":         []string{"a", "abc"},
	})
	resp.expect(t, http.StatusOK)
	var out struct {
		Counts   []int  `json:"counts"`
		Encoding string `json:"encoding"`
	}
	resp.decode(t, &out)
	if len(out.Counts) != 2 || out.Counts[0] != 1 || out.Counts[1] != 3 || out.Encoding != "test-enc" {
		t.Fatalf("tokens response = %+v", out)
	}
	if calls != 1 || gotConn != "conn-1" || len(gotTexts) != 2 || gotTexts[0] != "a" || gotTexts[1] != "abc" {
		t.Fatalf("CountTexts recorded calls=%d conn=%q texts=%v", calls, gotConn, gotTexts)
	}

	texts := make([]string, 1025)
	for i := range texts {
		texts[i] = "x"
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/prompting/tokens", map[string]any{"texts": texts})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("too many texts code = %q, want validation", e.Code)
	}
	if calls != 1 {
		t.Fatalf("CountTexts called %d times, want 1", calls)
	}
}

func TestPromptCommandsRoute(t *testing.T) {
	var gotChatID, gotText string
	calls := 0
	var failErr error
	deps := &httpapi.PromptDeps{
		Command: func(_ context.Context, sp *space.Space, chatID, text string) (commands.Result, error) {
			calls++
			if sp == nil {
				t.Error("Command received nil space")
			}
			gotChatID = chatID
			gotText = text
			if failErr != nil {
				return commands.Result{}, failErr
			}
			return commands.Result{
				Kind:    commands.ResultToast,
				Message: "done",
				Data:    map[string]any{"target": "summary"},
			}, nil
		},
	}
	h := newPromptHarness(t, deps)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	const commandText = "/db chat turn 1 summary hello world"
	resp := h.jsonReq(t, client, http.MethodPost, "/chats/chat-1/commands", map[string]any{"text": commandText})
	resp.expect(t, http.StatusOK)
	var result commands.Result
	resp.decode(t, &result)
	if result.Kind != commands.ResultToast || result.Message != "done" || result.Data["target"] != "summary" {
		t.Fatalf("command result = %+v", result)
	}
	if calls != 1 || gotChatID != "chat-1" || gotText != commandText {
		t.Fatalf("Command recorded calls=%d chat=%q text=%q", calls, gotChatID, gotText)
	}

	for _, text := range []string{"", "   "} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/chat-1/commands", map[string]any{"text": text})
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("empty text code = %q, want validation", e.Code)
		}
	}
	if calls != 1 {
		t.Fatalf("Command called %d times after empty text, want 1", calls)
	}

	// Provider typed errors pass through.
	failErr = apperr.Validation("unknown command", "nope")
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/chat-1/commands", map[string]any{"text": "/nope"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("provider error code = %q, want validation", e.Code)
	}
}

func TestPromptPreviewRoutes(t *testing.T) {
	var (
		ctxCalls     int
		ctxChatID    string
		ctxSpace     *space.Space
		payloadCalls int
		payloadChat  string
		payloadSpace *space.Space
		payloadReq   httpapi.PromptPayloadRequest
	)
	deps := &httpapi.PromptDeps{
		ContextPreview: func(_ context.Context, sp *space.Space, chatID string) (httpapi.PromptContextResponse, error) {
			ctxCalls++
			ctxChatID = chatID
			ctxSpace = sp
			return httpapi.PromptContextResponse{
				ChatID: chatID,
				Blocks: []scroll.Block{{
					Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction,
					Name: "sys", Role: "system", Tokens: 5, Text: "hello",
				}},
				Main: []scroll.Block{{
					Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
					Name: "main", Role: "user", Tokens: 2, Text: "hi",
				}},
				Budget: &scroll.BudgetReport{MCW: 8192, Mode: "simple", Preset: "balanced"},
				LoreActivation: &httpapi.PromptLoreActivation{
					Baked: []string{"l1"}, Transient: []string{}, Appends: []string{},
					Deferred: []string{}, Dropped: []string{},
					Budget: 100, Used: 10, Warnings: []string{"lore tuned"},
				},
				PrefixHash:         "prefix-hash-1",
				PromptCacheKey:     "cd-key-1",
				PreviousResponseID: "resp-prev-1",
				TokenEstimate:      42,
				Warnings:           []string{"tiny window"},
				PartyPrompts: map[string]scroll.Payload{
					"party:group": {Blocks: []scroll.Block{{Name: "party", Text: "p"}}, TotalTokens: 3},
				},
			}, nil
		},
		PayloadPreview: func(_ context.Context, sp *space.Space, chatID string, req httpapi.PromptPayloadRequest) (httpapi.PromptPayloadResponse, error) {
			payloadCalls++
			payloadChat = chatID
			payloadSpace = sp
			payloadReq = req
			return httpapi.PromptPayloadResponse{
				ChatID:   chatID,
				Profile:  req.Profile,
				Surface:  req.Surface,
				Grouping: req.Grouping,
				ScopeID:  req.ScopeID,
				Blocks: []scroll.Block{{
					Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction,
					Role: "system", Tokens: 4, Text: "pb",
				}},
				Main: []scroll.Block{{
					Section: scroll.SectionVolatile, Source: scroll.SourceTransientTurn,
					Role: "user", Text: "m",
				}},
				Budget:         &scroll.BudgetReport{MCW: 16384, Mode: "simple", Preset: "balanced"},
				PrefixHash:     "prefix-hash-2",
				PromptCacheKey: "cd-key-2",
				TokenEstimate:  55,
				TotalTokens:    65,
				MaxWindow:      16384,
				Warnings:       []string{"preview warning"},
				Cached:         true,
				Rebuilt:        true,
			}, nil
		},
	}
	h := newPromptHarness(t, deps)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	before := getProfileConfig(t, h, client)

	resp := h.jsonReq(t, client, http.MethodGet, "/chats/chat-1/context", nil)
	resp.expect(t, http.StatusOK)
	var ctxRaw map[string]any
	resp.decode(t, &ctxRaw)
	for _, key := range []string{
		"chat_id", "blocks", "main", "budget", "lore_activation", "prefix_hash",
		"prompt_cache_key", "previous_response_id", "token_estimate", "warnings", "party_prompts",
	} {
		if _, ok := ctxRaw[key]; !ok {
			t.Fatalf("context response missing %q: %s", key, string(resp.Body))
		}
	}
	var ctxResp httpapi.PromptContextResponse
	resp.decode(t, &ctxResp)
	if ctxResp.ChatID != "chat-1" || ctxResp.PrefixHash != "prefix-hash-1" ||
		ctxResp.PromptCacheKey != "cd-key-1" || ctxResp.PreviousResponseID != "resp-prev-1" ||
		ctxResp.TokenEstimate != 42 {
		t.Fatalf("context response = %+v", ctxResp)
	}
	if len(ctxResp.Blocks) != 1 || ctxResp.Blocks[0].Text != "hello" {
		t.Fatalf("context blocks = %+v", ctxResp.Blocks)
	}
	if ctxResp.Budget == nil || ctxResp.Budget.MCW != 8192 {
		t.Fatalf("context budget = %+v", ctxResp.Budget)
	}
	if ctxResp.LoreActivation == nil || len(ctxResp.LoreActivation.Baked) != 1 ||
		ctxResp.LoreActivation.Budget != 100 || ctxResp.LoreActivation.Used != 10 {
		t.Fatalf("context lore activation = %+v", ctxResp.LoreActivation)
	}
	if len(ctxResp.Warnings) != 1 || ctxResp.Warnings[0] != "tiny window" {
		t.Fatalf("context warnings = %v", ctxResp.Warnings)
	}
	if _, ok := ctxResp.PartyPrompts["party:group"]; !ok {
		t.Fatalf("context party prompts = %+v", ctxResp.PartyPrompts)
	}
	if ctxCalls != 1 || ctxChatID != "chat-1" || ctxSpace == nil {
		t.Fatalf("ContextPreview recorded calls=%d chat=%q space=%v", ctxCalls, ctxChatID, ctxSpace)
	}

	// Blank chat id path segment is rejected before the provider is called.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/%20/context", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank chat id code = %q, want validation", e.Code)
	}
	if ctxCalls != 1 {
		t.Fatalf("ContextPreview called %d times after blank chat id, want 1", ctxCalls)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/chats/chat-1/payload", map[string]any{
		"profile":  "scene",
		"surface":  "user",
		"grouping": "full_round",
		"scope_id": "main",
		"conn_id":  "conn-1",
		"main":     map[string]any{"kind": "text", "text": "hello main"},
	})
	resp.expect(t, http.StatusOK)
	var payloadRaw map[string]any
	resp.decode(t, &payloadRaw)
	for _, key := range []string{
		"chat_id", "profile", "surface", "grouping", "scope_id", "blocks", "main",
		"budget", "prefix_hash", "prompt_cache_key", "token_estimate", "total_tokens",
		"max_window", "warnings", "cached", "rebuilt",
	} {
		if _, ok := payloadRaw[key]; !ok {
			t.Fatalf("payload response missing %q: %s", key, string(resp.Body))
		}
	}
	var payloadResp httpapi.PromptPayloadResponse
	resp.decode(t, &payloadResp)
	if payloadResp.ChatID != "chat-1" || payloadResp.Profile != scroll.ProfileScene ||
		payloadResp.Surface != promptscope.User || payloadResp.Grouping != scroll.GroupingFullRound ||
		payloadResp.ScopeID != "main" || payloadResp.PrefixHash != "prefix-hash-2" ||
		payloadResp.PromptCacheKey != "cd-key-2" || payloadResp.TokenEstimate != 55 ||
		payloadResp.TotalTokens != 65 || payloadResp.MaxWindow != 16384 ||
		!payloadResp.Cached || !payloadResp.Rebuilt {
		t.Fatalf("payload response = %+v", payloadResp)
	}
	if len(payloadResp.Blocks) != 1 || len(payloadResp.Main) != 1 ||
		payloadResp.Budget == nil || payloadResp.Budget.MCW != 16384 ||
		len(payloadResp.Warnings) != 1 || payloadResp.Warnings[0] != "preview warning" {
		t.Fatalf("payload response content = %+v", payloadResp)
	}
	if payloadCalls != 1 || payloadChat != "chat-1" || payloadSpace == nil {
		t.Fatalf("PayloadPreview recorded calls=%d chat=%q space=%v", payloadCalls, payloadChat, payloadSpace)
	}
	if payloadReq.Profile != scroll.ProfileScene || payloadReq.Surface != promptscope.User ||
		payloadReq.Grouping != scroll.GroupingFullRound || payloadReq.ScopeID != "main" ||
		payloadReq.ConnID != "conn-1" {
		t.Fatalf("PayloadPreview request = %+v", payloadReq)
	}
	if payloadReq.Main == nil || payloadReq.Main.Kind != scroll.MainText || payloadReq.Main.Text != "hello main" {
		t.Fatalf("PayloadPreview main = %+v", payloadReq.Main)
	}

	after := getProfileConfig(t, h, client)
	if after.Revision != before.Revision {
		t.Fatalf("previews mutated profile revision: %d != %d", after.Revision, before.Revision)
	}
}

func TestPromptPayloadPreviewRejectsInvalidInputs(t *testing.T) {
	var calls int
	deps := &httpapi.PromptDeps{
		PayloadPreview: func(context.Context, *space.Space, string, httpapi.PromptPayloadRequest) (httpapi.PromptPayloadResponse, error) {
			calls++
			return httpapi.PromptPayloadResponse{}, nil
		},
	}
	h := newPromptHarness(t, deps)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	bad := []map[string]any{
		{"profile": "bogus"},
		{"profile": "scene", "surface": "narrator"},
		{"profile": "scene", "main": map[string]any{"kind": "bogus"}},
		{"profile": "scene", "grouping": "bogus"},
	}
	for i, body := range bad {
		resp := h.jsonReq(t, client, http.MethodPost, "/chats/chat-1/payload", body)
		resp.expect(t, http.StatusBadRequest)
		e := resp.errorBody(t)
		if e.Code != "validation" {
			t.Fatalf("case %d: code = %q, want validation (%s)", i, e.Code, string(resp.Body))
		}
	}
	if calls != 0 {
		t.Fatalf("invalid payload previews reached deps %d times", calls)
	}
}

func TestPromptCompressionLeaseRoutes(t *testing.T) {
	type acquireCall struct {
		chatID, turnID, owner string
		ttl                   int64
	}
	type releaseCall struct {
		chatID, turnID, token string
	}
	var gotAcquire acquireCall
	var gotRelease releaseCall
	acquireCalls := 0
	releaseCalls := 0
	deps := &httpapi.PromptDeps{
		AcquireLease: func(_ context.Context, sp *space.Space, chatID, turnID, owner string, ttlMs int64) (compress.Lease, error) {
			acquireCalls++
			if sp == nil {
				t.Error("AcquireLease received nil space")
			}
			gotAcquire = acquireCall{chatID: chatID, turnID: turnID, owner: owner, ttl: ttlMs}
			return compress.Lease{
				TurnID: turnID, Owner: owner, Token: "tok-1", ExpiresAt: 123456789,
			}, nil
		},
		ReleaseLease: func(_ context.Context, sp *space.Space, chatID, turnID, token string) error {
			releaseCalls++
			if sp == nil {
				t.Error("ReleaseLease received nil space")
			}
			gotRelease = releaseCall{chatID: chatID, turnID: turnID, token: token}
			return nil
		},
	}
	h := newPromptHarness(t, deps)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPost,
		"/chats/chat-1/turns/turn-1/compression-lease", map[string]any{
			"owner":  "worker-a",
			"ttl_ms": 30000,
		})
	resp.expect(t, http.StatusOK)
	var leaseResp httpapi.PromptCompressionLeaseResponse
	resp.decode(t, &leaseResp)
	if leaseResp.Token != "tok-1" || leaseResp.ExpiresAt != 123456789 {
		t.Fatalf("lease response = %+v", leaseResp)
	}
	wantAcquire := acquireCall{chatID: "chat-1", turnID: "turn-1", owner: "worker-a", ttl: 30000}
	if acquireCalls != 1 || gotAcquire != wantAcquire {
		t.Fatalf("AcquireLease recorded calls=%d call=%+v", acquireCalls, gotAcquire)
	}

	for _, body := range []map[string]any{
		{"owner": "", "ttl_ms": 1000},
		{"owner": "   ", "ttl_ms": 1000},
		{"owner": "worker-a", "ttl_ms": 0},
		{"owner": "worker-a", "ttl_ms": -5},
	} {
		resp = h.jsonReq(t, client, http.MethodPost,
			"/chats/chat-1/turns/turn-1/compression-lease", body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("lease validation %v code = %q, want validation", body, e.Code)
		}
	}
	if acquireCalls != 1 {
		t.Fatalf("AcquireLease called %d times after validation errors, want 1", acquireCalls)
	}

	// Blank turn id path segment is rejected.
	resp = h.jsonReq(t, client, http.MethodPost,
		"/chats/chat-1/turns/%20/compression-lease", map[string]any{"owner": "worker-a", "ttl_ms": 1000})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("blank turn id code = %q, want validation", e.Code)
	}
	if acquireCalls != 1 {
		t.Fatalf("AcquireLease called %d times after blank turn id, want 1", acquireCalls)
	}

	resp = h.jsonReq(t, client, http.MethodDelete,
		"/chats/chat-1/turns/turn-1/compression-lease", map[string]any{"token": "tok-1"})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("release body = %q, want {}", string(resp.Body))
	}
	wantRelease := releaseCall{chatID: "chat-1", turnID: "turn-1", token: "tok-1"}
	if releaseCalls != 1 || gotRelease != wantRelease {
		t.Fatalf("ReleaseLease recorded calls=%d call=%+v", releaseCalls, gotRelease)
	}

	resp = h.jsonReq(t, client, http.MethodDelete,
		"/chats/chat-1/turns/turn-1/compression-lease", map[string]any{"token": ""})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("empty token code = %q, want validation", e.Code)
	}
	if releaseCalls != 1 {
		t.Fatalf("ReleaseLease called %d times after empty token, want 1", releaseCalls)
	}
}

func TestPromptCompressedWriteRoute(t *testing.T) {
	type writeCall struct {
		chatID, turnID, source, text, leaseToken, model string
	}
	var got writeCall
	calls := 0
	written := true
	var writeErr error
	deps := &httpapi.PromptDeps{
		WriteCompressed: func(_ context.Context, sp *space.Space, chatID, turnID, source, text, leaseToken, model string) (bool, error) {
			calls++
			if sp == nil {
				t.Error("WriteCompressed received nil space")
			}
			got = writeCall{chatID: chatID, turnID: turnID, source: source, text: text, leaseToken: leaseToken, model: model}
			return written, writeErr
		},
	}
	h := newPromptHarness(t, deps)
	client := newJarClient(t)
	h.setupAdmin(t, client)

	resp := h.jsonReq(t, client, http.MethodPut,
		"/chats/chat-1/turns/turn-1/compressed", map[string]any{
			"source":      "original",
			"text":        "compressed",
			"lease_token": "tok-1",
			"model":       "provider-model",
		})
	resp.expect(t, http.StatusNoContent)
	if len(resp.Body) != 0 {
		t.Fatalf("204 body = %q, want empty", string(resp.Body))
	}
	if strings.Contains(resp.Header.Get("Content-Type"), "application/json") {
		t.Fatalf("204 Content-Type = %q", resp.Header.Get("Content-Type"))
	}
	wantWrite := writeCall{chatID: "chat-1", turnID: "turn-1", source: "original", text: "compressed", leaseToken: "tok-1", model: "provider-model"}
	if calls != 1 || got != wantWrite {
		t.Fatalf("WriteCompressed recorded calls=%d call=%+v", calls, got)
	}

	// Stale/already-compressed write returns (false, nil) -> still 204 empty.
	written = false
	resp = h.jsonReq(t, client, http.MethodPut,
		"/chats/chat-1/turns/turn-1/compressed", map[string]any{
			"source": "original",
			"text":   "compressed",
		})
	resp.expect(t, http.StatusNoContent)
	if len(resp.Body) != 0 {
		t.Fatalf("stale 204 body = %q, want empty", string(resp.Body))
	}
	if calls != 2 || got.leaseToken != "" || got.model != "" {
		t.Fatalf("stale WriteCompressed calls=%d call=%+v", calls, got)
	}

	// Provider apperr.NotFound passes through.
	writeErr = apperr.NotFound("turn not found")
	resp = h.jsonReq(t, client, http.MethodPut,
		"/chats/chat-1/turns/turn-1/compressed", map[string]any{
			"source":      "original",
			"text":        "compressed",
			"lease_token": "tok-1",
		})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("not found code = %q, want not_found", e.Code)
	}
	if calls != 3 {
		t.Fatalf("WriteCompressed called %d times, want 3", calls)
	}
}

func TestPromptRoutesNotConfigured(t *testing.T) {
	h := newPromptHarness(t, &httpapi.PromptDeps{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	cases := []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, "/chats/chat-1/context", nil},
		{http.MethodPost, "/chats/chat-1/payload", map[string]any{"profile": "scene"}},
		{http.MethodPost, "/prompting/tokens", map[string]any{"connection_id": "conn-1", "texts": []string{"x"}}},
		{http.MethodPost, "/chats/chat-1/commands", map[string]any{"text": "/roll 1d6"}},
		{http.MethodPost, "/chats/chat-1/turns/turn-1/compression-lease", map[string]any{"owner": "w", "ttl_ms": 1000}},
		{http.MethodDelete, "/chats/chat-1/turns/turn-1/compression-lease", map[string]any{"token": "t"}},
		{http.MethodPut, "/chats/chat-1/turns/turn-1/compressed", map[string]any{"source": "s", "text": "t"}},
	}
	for _, tc := range cases {
		resp := h.jsonReq(t, client, tc.method, tc.path, tc.body)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "not_configured" {
			t.Fatalf("%s %s code = %q, want not_configured", tc.method, tc.path, e.Code)
		}
	}

	// A nil PromptDeps pointer must not panic.
	hNil := newPromptHarness(t, nil)
	clientNil := newJarClient(t)
	hNil.setupAdmin(t, clientNil)
	resp := hNil.jsonReq(t, clientNil, http.MethodGet, "/chats/chat-1/context", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "not_configured" {
		t.Fatalf("nil prompt deps code = %q, want not_configured", e.Code)
	}
	resp = hNil.jsonReq(t, clientNil, http.MethodPost, "/chats/chat-1/payload", map[string]any{})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "not_configured" {
		t.Fatalf("nil prompt deps payload code = %q, want not_configured", e.Code)
	}

	// Stateless routes work with zero Prompt deps.
	resp = hNil.jsonReq(t, clientNil, http.MethodPost, "/scroll/shares", map[string]any{"mcw": 8192})
	resp.expect(t, http.StatusOK)
	resp = hNil.jsonReq(t, clientNil, http.MethodGet, "/profile/regex", nil)
	resp.expect(t, http.StatusOK)
}
