package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/universe"
)

type promptProductionFixture struct {
	h            *testHarness
	client       *http.Client
	sp           *space.Space
	ctx          context.Context
	conn         provider.Connection
	chatID       string
	userRow      chat.Row
	assistantRow chat.Row
}

// setupPromptProductionFixture builds a real space with a provider connection,
// a universe card carrying a validated extension definition and schema-accepted
// init record, and a chat with committed rows. PromptDeps are the production
// closures from httpapi.DefaultPromptDeps.
func setupPromptProductionFixture(t *testing.T) *promptProductionFixture {
	t.Helper()
	h := newPromptHarness(t, httpapi.DefaultPromptDeps())
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	if _, err := sp.Secrets.Set(ctx, "prompt-secret", "sk-test", ""); err != nil {
		t.Fatalf("Secrets.Set: %v", err)
	}
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Prompt API",
		Protocol:       "openai",
		BaseURL:        "http://127.0.0.1:9999/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		SecretName:     "prompt-secret",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "prompt-conn",
		Type:           "chat",
		APIID:          apiRow.ID,
		Model:          "gpt-test",
		ContextSize:    8192,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	scrollConn, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	if scrollConn.ContextSize <= 0 || !scrollConn.IdentityResolved {
		t.Fatalf("connection snapshot context=%d identityResolved=%v",
			scrollConn.ContextSize, scrollConn.IdentityResolved)
	}

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Production Prompt World",
		Data: universe.CardData{
			Instructions: []universe.InstructionSet{{
				Name: "core", Instructions: "World rules for {{self}}.", DefaultToggle: true,
			}},
			Scenarios: []universe.Scenario{{
				Name: "start", Instruction: "Start scene instruction.",
				Greetings: []string{"Greeting from the world."},
			}},
			Extensions: []universe.ExtensionDefinition{{
				UID: "demo.stats",
				Raw: json.RawMessage(`{
					"ext_uid":"demo.stats","name":"Demo Stats",
					"namespaces":[{
						"name":"stats","label":"Stats",
						"fields":[{"name":"hp","type":"number"},{"name":"note","type":"string"}],
						"schema":{
							"type":"object",
							"properties":{"hp":{"type":"number","minimum":0},"note":{"type":"string"}},
							"required":["hp"],
							"additionalProperties":false
						}
					}],
					"init":{"stats":{"hero":{"hp":10}}}
				}`),
			}},
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}

	resp := h.jsonReq(t, client, http.MethodPost, "/chats", map[string]any{
		"name":            "Production Prompt Chat",
		"universe_id":     card.ID,
		"scenario":        "start",
		"connection_id":   conn.ID,
		"promptbook_refs": []string{},
	})
	resp.expect(t, http.StatusOK)
	var created httpapi.ChatResponse
	resp.decode(t, &created)
	chatID := created.Chat.ID
	if chatID == "" {
		t.Fatalf("created chat missing id: %s", string(resp.Body))
	}

	userRow, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{
		Role: "user", Text: "Hello from the user",
	})
	if err != nil {
		t.Fatalf("AppendRow user: %v", err)
	}
	assistantRow, err := sp.Chat.AppendRow(ctx, chatID, chat.RowInput{
		Role: "assistant", Text: "Assistant reply text", Author: "Production Prompt World",
		Meta: chat.RowMeta{Phase: "reply"},
	})
	if err != nil {
		t.Fatalf("AppendRow assistant: %v", err)
	}

	// The card's extension init record is accepted by schema and seeded on
	// chat creation.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/extensions", nil)
	resp.expect(t, http.StatusOK)
	var exts httpapi.ChatExtensionsResponse
	resp.decode(t, &exts)
	if len(exts.Definitions) != 1 || len(exts.Records) != 1 ||
		exts.Records[0].ExtUID != "demo.stats" || exts.Records[0].Namespace != "stats" ||
		exts.Records[0].Entry != "hero" || string(exts.Records[0].Value) != `{"hp":10}` ||
		exts.Records[0].Revision != 1 {
		t.Fatalf("extension init state = definitions %d records %+v", len(exts.Definitions), exts.Records)
	}

	return &promptProductionFixture{
		h: h, client: client, sp: sp, ctx: ctx, conn: conn, chatID: chatID,
		userRow: userRow, assistantRow: assistantRow,
	}
}

func chatRowByID(t *testing.T, sp *space.Space, chatID, rowID string) chat.Row {
	t.Helper()
	state, err := sp.Chat.State(context.Background(), chatID, 0)
	if err != nil {
		t.Fatalf("Chat.State: %v", err)
	}
	for _, row := range state.Rows {
		if row.ID == rowID {
			return row
		}
	}
	t.Fatalf("chat row %s not found in %+v", rowID, state.Rows)
	return chat.Row{}
}

func TestDefaultPromptDepsPreviewRoutes(t *testing.T) {
	fx := setupPromptProductionFixture(t)
	h, client, sp, ctx, chatID := fx.h, fx.client, fx.sp, fx.ctx, fx.chatID

	profileBefore, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get before: %v", err)
	}
	if sp.Scroll.EntryCount() != 0 {
		t.Fatalf("scroll entries before preview = %d, want 0", sp.Scroll.EntryCount())
	}

	// GET /chats/{id}/context returns the production preview, never
	// not_configured, with present non-null arrays/objects.
	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/context", nil)
	resp.expect(t, http.StatusOK)
	ctxRaw := resp.mapBody(t)
	for _, key := range []string{
		"chat_id", "blocks", "main", "budget", "lore_activation", "prefix_hash",
		"prompt_cache_key", "previous_response_id", "token_estimate", "warnings", "party_prompts",
	} {
		if _, ok := ctxRaw[key]; !ok {
			t.Fatalf("context response missing %q: %s", key, string(resp.Body))
		}
	}
	if _, ok := ctxRaw["blocks"].([]any); !ok {
		t.Fatalf("context blocks is not a JSON array: %s", string(resp.Body))
	}
	if _, ok := ctxRaw["main"].([]any); !ok {
		t.Fatalf("context main is not a JSON array: %s", string(resp.Body))
	}
	if _, ok := ctxRaw["warnings"].([]any); !ok {
		t.Fatalf("context warnings is not a JSON array: %s", string(resp.Body))
	}
	if _, ok := ctxRaw["party_prompts"].(map[string]any); !ok {
		t.Fatalf("context party_prompts is not a JSON object: %s", string(resp.Body))
	}
	loreRaw, ok := ctxRaw["lore_activation"].(map[string]any)
	if !ok {
		t.Fatalf("context lore_activation is not a JSON object: %s", string(resp.Body))
	}
	for _, key := range []string{"baked", "transient", "appends", "deferred", "dropped", "warnings"} {
		if _, ok := loreRaw[key].([]any); !ok {
			t.Fatalf("context lore_activation.%s is not a JSON array: %s", key, string(resp.Body))
		}
	}
	var ctxResp httpapi.PromptContextResponse
	resp.decode(t, &ctxResp)
	if ctxResp.ChatID != chatID || len(ctxResp.Blocks) == 0 || ctxResp.Main == nil ||
		ctxResp.Budget == nil || ctxResp.Budget.MCW <= 0 ||
		ctxResp.PrefixHash == "" || ctxResp.PromptCacheKey == "" ||
		ctxResp.TokenEstimate <= 0 || ctxResp.Warnings == nil || ctxResp.PartyPrompts == nil ||
		ctxResp.LoreActivation == nil || ctxResp.LoreActivation.Warnings == nil {
		t.Fatalf("context response = %+v", ctxResp)
	}

	// POST /chats/{id}/payload previews one profile pull with overrides.
	resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/payload", map[string]any{
		"profile":  "scene",
		"surface":  "user",
		"grouping": "full_round",
		"scope_id": "main",
		"main":     map[string]any{"kind": "text", "text": "Fresh user line"},
	})
	resp.expect(t, http.StatusOK)
	payloadRaw := resp.mapBody(t)
	for _, key := range []string{
		"chat_id", "profile", "surface", "grouping", "scope_id", "blocks", "main",
		"budget", "lore_activation", "prefix_hash", "prompt_cache_key",
		"previous_response_id", "main_key", "token_estimate", "total_tokens",
		"context_size", "rebuild_turns", "turns_since_rebuild", "warnings", "cached", "rebuilt",
	} {
		if _, ok := payloadRaw[key]; !ok {
			t.Fatalf("payload response missing %q: %s", key, string(resp.Body))
		}
	}
	payloadLore, ok := payloadRaw["lore_activation"].(map[string]any)
	if !ok {
		t.Fatalf("payload lore_activation is not a JSON object: %s", string(resp.Body))
	}
	for _, key := range []string{"baked", "transient", "appends", "deferred", "dropped", "warnings"} {
		if _, ok := payloadLore[key].([]any); !ok {
			t.Fatalf("payload lore_activation.%s is not a JSON array: %s", key, string(resp.Body))
		}
	}
	if _, ok := payloadRaw["blocks"].([]any); !ok {
		t.Fatalf("payload blocks is not a JSON array: %s", string(resp.Body))
	}
	if _, ok := payloadRaw["main"].([]any); !ok {
		t.Fatalf("payload main is not a JSON array: %s", string(resp.Body))
	}
	if _, ok := payloadRaw["warnings"].([]any); !ok {
		t.Fatalf("payload warnings is not a JSON array: %s", string(resp.Body))
	}
	var payloadResp httpapi.PromptPayloadResponse
	resp.decode(t, &payloadResp)
	if payloadResp.ChatID != chatID || payloadResp.Profile != scroll.ProfileScene ||
		payloadResp.Surface != promptscope.User || payloadResp.Grouping != scroll.GroupingFullRound ||
		payloadResp.ScopeID != "main" || len(payloadResp.Blocks) == 0 ||
		len(payloadResp.Main) == 0 || payloadResp.Budget == nil ||
		payloadResp.PrefixHash == "" || payloadResp.PromptCacheKey == "" ||
		payloadResp.MainKey == "" || payloadResp.LoreActivation == nil ||
		payloadResp.LoreActivation.Warnings == nil || payloadResp.RebuildTurns <= 0 ||
		payloadResp.TotalTokens <= 0 || payloadResp.TokenEstimate != payloadResp.TotalTokens ||
		payloadResp.ContextSize <= 0 || payloadResp.Warnings == nil {
		t.Fatalf("payload response = %+v", payloadResp)
	}
	if !strings.Contains(payloadResp.Main[0].Text, "Fresh user line") {
		t.Fatalf("payload main override missing: %+v", payloadResp.Main)
	}

	// Both previews are read-only.
	if sp.Scroll.EntryCount() != 0 {
		t.Fatalf("previews created %d scroll entries", sp.Scroll.EntryCount())
	}
	profileAfter, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get after: %v", err)
	}
	if profileAfter.Revision != profileBefore.Revision {
		t.Fatalf("previews mutated profile revision: %d != %d",
			profileAfter.Revision, profileBefore.Revision)
	}
}

func TestDefaultPromptDepsCommandRoutes(t *testing.T) {
	fx := setupPromptProductionFixture(t)
	h, client, sp, chatID := fx.h, fx.client, fx.sp, fx.chatID
	imageConn := configureTestImageConnection(t, sp)
	if own, err := sp.Chat.GetSettings(context.Background(), chatID); err != nil {
		t.Fatal(err)
	} else if _, err := sp.Chat.PatchSettings(context.Background(), chatID, own.Revision,
		map[string]any{"image.connection_id": imageConn.ID}, nil); err != nil {
		t.Fatal(err)
	}
	base := "/chats/" + chatID + "/commands"

	// /summary updates a committed row's summary.
	resp := h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/summary " + fx.userRow.ID + " condensed summary",
	})
	resp.expect(t, http.StatusOK)
	var summaryRes commands.Result
	resp.decode(t, &summaryRes)
	if summaryRes.Kind != commands.ResultSummaryWrite || summaryRes.Data["row_id"] != fx.userRow.ID {
		t.Fatalf("/summary result = %+v", summaryRes)
	}
	if row := chatRowByID(t, sp, chatID, fx.userRow.ID); row.Summary != "condensed summary" {
		t.Fatalf("committed row summary = %q", row.Summary)
	}

	// Owner action commands route through the wired space generation queue.
	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{"text": "/image scene"})
	resp.expect(t, http.StatusOK)
	var imageRes commands.Result
	resp.decode(t, &imageRes)
	if imageRes.Kind != commands.ResultJobStart || imageRes.Data["type"] != "image" {
		t.Fatalf("/image result = %+v, want job_start image", imageRes)
	}
	if actionID, _ := imageRes.Data["action_id"].(string); actionID == "" {
		t.Fatalf("/image result missing action_id: %+v", imageRes)
	}

	// /store get -> set -> get -> delete over the production registry.
	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero get",
	})
	resp.expect(t, http.StatusOK)
	var getRes commands.Result
	resp.decode(t, &getRes)
	if getRes.Kind != commands.ResultToast || getRes.Data["revision"] != float64(1) {
		t.Fatalf("/store get = %+v", getRes)
	}
	if value, ok := getRes.Data["value"].(map[string]any); !ok || value["hp"] != float64(10) {
		t.Fatalf("/store get value = %#v", getRes.Data["value"])
	}

	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": `/store demo.stats stats hero set {"hp":12}`,
	})
	resp.expect(t, http.StatusOK)
	var setRes commands.Result
	resp.decode(t, &setRes)
	if setRes.Kind != commands.ResultToast || setRes.Data["revision"] != float64(2) {
		t.Fatalf("/store set = %+v", setRes)
	}

	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero get",
	})
	resp.expect(t, http.StatusOK)
	var regot commands.Result
	resp.decode(t, &regot)
	if value, ok := regot.Data["value"].(map[string]any); !ok || value["hp"] != float64(12) {
		t.Fatalf("/store get after set value = %#v", regot.Data["value"])
	}

	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero delete --rev 2",
	})
	resp.expect(t, http.StatusOK)
	var deleteRes commands.Result
	resp.decode(t, &deleteRes)
	if deleteRes.Kind != commands.ResultToast || deleteRes.Data["revision"] != float64(2) {
		t.Fatalf("/store delete = %+v", deleteRes)
	}
	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero get",
	})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("/store get after delete code = %q", e.Code)
	}

	// The /store set value is bounded by the extension store caps, not by the
	// 2048-rune command text cap: a near-64KiB canonical JSON value succeeds
	// through the HTTP command route and roundtrips through the extension read.
	const rowBytesCap = 65536
	emptyValue := `{"hp":10,"note":""}`
	noteFor := func(total int) string {
		return strings.Repeat("x", total-len(emptyValue))
	}
	nearValue := `{"hp":10,"note":"` + noteFor(rowBytesCap) + `"}`
	if len(nearValue) != rowBytesCap {
		t.Fatalf("near-cap value len = %d, want %d", len(nearValue), rowBytesCap)
	}
	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero set " + nearValue,
	})
	resp.expect(t, http.StatusOK)
	var nearRes commands.Result
	resp.decode(t, &nearRes)
	if nearRes.Kind != commands.ResultToast || nearRes.Data["revision"] != float64(1) {
		t.Fatalf("/store near-cap set = %+v", nearRes)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/extensions", nil)
	resp.expect(t, http.StatusOK)
	var extAfterNear httpapi.ChatExtensionsResponse
	resp.decode(t, &extAfterNear)
	if len(extAfterNear.Records) != 1 || extAfterNear.Records[0].Entry != "hero" ||
		len(extAfterNear.Records[0].Value) != rowBytesCap {
		t.Fatalf("near-cap stored record = %+v", extAfterNear.Records)
	}

	// One canonical byte over the 64 KiB row cap returns 413 with {limit, cap}
	// details and leaves the prior record untouched.
	overValue := `{"hp":10,"note":"` + noteFor(rowBytesCap+1) + `"}`
	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero set " + overValue,
	})
	resp.expect(t, http.StatusRequestEntityTooLarge)
	body := resp.mapBody(t)
	if body["code"] != "extension_too_large" {
		t.Fatalf("oversize code = %v, want extension_too_large; body=%s", body["code"], string(resp.Body))
	}
	if body["error"] == "" || body["error"] == nil {
		t.Fatalf("oversize envelope missing error: %s", string(resp.Body))
	}
	if body["limit"] != "row_bytes" || body["cap"] != float64(rowBytesCap) {
		t.Fatalf("oversize envelope limit=%v cap=%v; body=%s", body["limit"], body["cap"], string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodPost, base, map[string]any{
		"text": "/store demo.stats stats hero get",
	})
	resp.expect(t, http.StatusOK)
	var afterOversize commands.Result
	resp.decode(t, &afterOversize)
	if afterOversize.Data["revision"] != float64(1) {
		t.Fatalf("/store get after rejected oversize = %+v", afterOversize)
	}
}

func TestDefaultPromptDepsCompressionClearPath(t *testing.T) {
	fx := setupPromptProductionFixture(t)
	h, client, sp, ctx, chatID := fx.h, fx.client, fx.sp, fx.ctx, fx.chatID

	// No command writes compressed text; only the compression engines do.
	for _, text := range []string{
		"/compress " + fx.assistantRow.ID + " Compressed assistant reply",
		"/db chat turn " + fx.assistantRow.ID + " compressed_text Compressed assistant reply",
	} {
		h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/commands", map[string]any{"text": text}).
			expect(t, http.StatusBadRequest)
	}
	if written, err := sp.Chat.WriteCompressed(ctx, chatID, fx.assistantRow.ID, fx.assistantRow.Text,
		"Compressed assistant reply", "", "model"); err != nil || !written {
		t.Fatalf("WriteCompressed = %v, %v; want true, nil", written, err)
	}

	// Clear path works through the chat manager owner wrappers without a
	// provider call and leaves the row uncompressed.
	cleared, err := sp.ClearCompressionTurn(ctx, chatID, fx.assistantRow.ID)
	if err != nil || !cleared {
		t.Fatalf("ClearCompressionTurn = %v, %v; want true, nil", cleared, err)
	}
	if row := chatRowByID(t, sp, chatID, fx.assistantRow.ID); row.CompressedText != "" ||
		row.CompressedAt != 0 || row.CompressedModel != "" {
		t.Fatalf("cleared row = %+v", row)
	}
}

func TestDefaultPromptDepsTokensRoute(t *testing.T) {
	fx := setupPromptProductionFixture(t)
	resp := fx.h.jsonReq(t, fx.client, http.MethodPost, "/prompting/tokens", map[string]any{
		"connection_id": fx.conn.ID,
		"texts":         []string{"hello world", "second text"},
	})
	resp.expect(t, http.StatusOK)
	var out httpapi.PromptTokensResponse
	resp.decode(t, &out)
	if len(out.Counts) != 2 || out.Counts[0] <= 0 || out.Counts[1] <= 0 || out.Encoding == "" {
		t.Fatalf("tokens response = %+v", out)
	}
}

func TestCommandExpressionsReadExtensionRecords(t *testing.T) {
	fx := setupPromptProductionFixture(t)
	run := func(text string, status int) map[string]any {
		t.Helper()
		resp := fx.h.jsonReq(t, fx.client, http.MethodPost, "/chats/"+fx.chatID+"/commands", map[string]any{"text": text})
		resp.expect(t, status)
		var out map[string]any
		resp.decode(t, &out)
		return out
	}
	message := func(text, want string) {
		t.Helper()
		if got := run(text, http.StatusOK)["message"]; got != want {
			t.Errorf("%s = %v, want %s", text, got, want)
		}
	}
	message("/calc stats.hero.hp * 2", "20")
	run(`/if stats.hero.hp >= 5 :: /store demo.stats stats hero set {{= with(stats.hero, "hp", max(0, stats.hero.hp - 12)) }}`, http.StatusOK)
	message(`/calc store["demo.stats"].stats.hero.hp`, "0")
	message(`/if stats.hero.hp > 0 :: /party`, "condition not met")
	message(`/calc stats.nobody`, "null")
	run("/calc stats.nobody.hp + 1", http.StatusBadRequest)
	// The record's schema still applies to a computed value.
	run(`/store demo.stats stats hero set {{= with(null, "hp", -1) }}`, http.StatusBadRequest)
	run(`/store demo.stats stats hero set {{= with(null, "mana", 1) }}`, http.StatusBadRequest)
}

func TestDefaultPromptDepsDisplayRoute(t *testing.T) {
	fx := setupPromptProductionFixture(t)
	resp := fx.h.jsonReq(t, fx.client, http.MethodGet, "/profile/regex", nil)
	resp.expect(t, http.StatusOK)
	var snap httpapi.ProfileRegexResponse
	resp.decode(t, &snap)

	rules := snap.Rules
	rules.Display = []regex.Rule{
		{Name: "hide notes", Targets: []string{regex.TargetShownReply}, Find: `\s*\[note:[^\]]*\]`},
		{Name: "name", Targets: []string{regex.TargetShownUser}, Find: "me", Replace: "{{user}}"},
	}
	fx.h.jsonReq(t, fx.client, http.MethodPut, "/profile/regex", map[string]any{
		"expected_revision": snap.Revision,
		"rules":             rules,
	}).expect(t, http.StatusOK)

	resp = fx.h.jsonReq(t, fx.client, http.MethodPost, "/chats/"+fx.chatID+"/display", map[string]any{
		"items": []regex.DisplayText{
			{Target: regex.TargetShownReply, Text: "Hello [note: secret] there me"},
			{Target: regex.TargetShownUser, Text: "it is me [note: kept]"},
		},
	})
	resp.expect(t, http.StatusOK)
	var out httpapi.PromptDisplayResponse
	resp.decode(t, &out)
	if len(out.Texts) != 2 || out.Texts[0] != "Hello there me" {
		t.Fatalf("display texts = %q", out.Texts)
	}
	if strings.Contains(out.Texts[1], "it is me ") || !strings.HasSuffix(out.Texts[1], "[note: kept]") {
		t.Fatalf("user display text = %q", out.Texts[1])
	}
}
