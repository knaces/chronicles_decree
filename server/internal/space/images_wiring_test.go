package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
)

// seedInternalImageConnection creates an image-type connection and selects it
// as the profile image.connection_id default so internal space command and
// admission tests pass production image action validation.
func seedInternalImageConnection(t *testing.T, sp *Space) provider.Connection {
	t.Helper()
	ctx := context.Background()
	apiID := seedProviderAPIInternal(t, sp)
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "internal-image-conn",
		Type:           "image",
		APIID:          apiID,
		Model:          "img-test-model",
		ContextSize:    4096,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection image: %v", err)
	}
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get image connection: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{
		"image.connection_id": conn.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch image connection: %v", err)
	}
	return conn
}

func TestInternalSpaceImagesWiringAndSettings(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	if sp.Media == nil {
		t.Fatal("space Media manager not wired")
	}
	if sp.Images == nil {
		t.Fatal("space Images manager not wired")
	}

	settingsProv := imageSettingsProvider{profile: sp.Profile, defs: sp.defs, chat: sp.Chat, universes: sp.Universes}
	profileSettings, err := settingsProv.EffectiveImageSettings(ctx, "")
	if err != nil {
		t.Fatalf("EffectiveImageSettings profile: %v", err)
	}
	if profileSettings.ConnectionID != "" || profileSettings.MaxTokens != 4000 ||
		profileSettings.MaxTurns != 8 || profileSettings.Width != 1024 ||
		profileSettings.Height != 1024 || profileSettings.Steps != 28 ||
		profileSettings.Cfg != 6.5 {
		t.Fatalf("shipped image settings = %+v", profileSettings)
	}

	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"image.width":                  640,
		"image.cfg":                    5.25,
		"history.main_images":          12,
		"history.older_images":         9,
		"prompting.image.style":        "oil painting",
		"prompting.image.textgen_pre":  "pre prompt",
		"prompting.image.textgen_post": "post prompt",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch image settings: %v", err)
	}
	profileSettings, err = settingsProv.EffectiveImageSettings(ctx, "")
	if err != nil {
		t.Fatalf("EffectiveImageSettings profile patched: %v", err)
	}
	if profileSettings.Width != 640 || profileSettings.Height != 1024 ||
		profileSettings.Cfg != 5.25 || profileSettings.MaxTokens != 4000 ||
		profileSettings.Steps != 28 {
		t.Fatalf("patched profile image settings = %+v", profileSettings)
	}
	history, err := sp.HistorySettings(ctx, "")
	if err != nil {
		t.Fatalf("HistorySettings profile: %v", err)
	}
	if history.MainImages != 12 || history.OlderImages != 9 {
		t.Fatalf("profile history image limits = %d/%d, want 12/9", history.MainImages, history.OlderImages)
	}
	pieces, err := settingsProv.PromptPieces(ctx)
	if err != nil {
		t.Fatalf("PromptPieces: %v", err)
	}
	if pieces.Style != "oil painting" || pieces.TextgenPre != "pre prompt" || pieces.TextgenPost != "post prompt" {
		t.Fatalf("prompt pieces = %+v", pieces)
	}

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Images Wiring Chat"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	chatSettings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, chatSettings.Revision, map[string]any{
		"image.height":         512,
		"image.cfg":            3.5,
		"image.connection_id":  "",
		"history.main_images":  4,
		"history.older_images": 2,
	}, nil); err != nil {
		t.Fatalf("PatchSettings image sparse: %v", err)
	}
	chatEffective, err := settingsProv.EffectiveImageSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("EffectiveImageSettings chat: %v", err)
	}
	if chatEffective.ConnectionID != "" || chatEffective.Width != 640 ||
		chatEffective.Height != 512 || chatEffective.Cfg != 3.5 ||
		chatEffective.MaxTokens != 4000 || chatEffective.MaxTurns != 8 ||
		chatEffective.Steps != 28 {
		t.Fatalf("chat-effective image settings = %+v", chatEffective)
	}
	history, err = sp.HistorySettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("HistorySettings chat: %v", err)
	}
	if history.MainImages != 4 || history.OlderImages != 2 {
		t.Fatalf("chat history image limits = %d/%d, want 4/2", history.MainImages, history.OlderImages)
	}

	// Invalid image setting values reject validation through the registered
	// parsers; the connection reference key requires an existing connection.
	for i, patch := range []map[string]any{
		{"image.cfg": 0},
		{"image.cfg": -1},
		{"image.cfg": "high"},
		{"image.width": 0},
		{"image.width": "wide"},
		{"image.connection_id": "missing-connection"},
	} {
		chatSettings, err = sp.Chat.GetSettings(ctx, created.ID)
		if err != nil {
			t.Fatalf("GetSettings invalid %d: %v", i, err)
		}
		if _, err := sp.Chat.PatchSettings(ctx, created.ID, chatSettings.Revision, patch, nil); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("invalid image setting %d err = %v, want validation", i, err)
		}
	}

	// Image-text connection resolves from the image.text_connection_id role:
	// the profile default a chat takes over, or its own;
	// the normal chat connection_id is not used.
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "image-textgen-conn", 4096)
	connOther := createConnectionInternal(t, sp, apiID, "image-textgen-other", 4096)
	chatSettings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings connection: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, chatSettings.Revision, map[string]any{
		"connection_id": conn.ID,
	}, nil); err != nil {
		t.Fatalf("PatchSettings connection_id: %v", err)
	}
	textConn, err := settingsProv.ImageTextConnectionID(ctx, created.ID)
	if err != nil || textConn != "" {
		t.Fatalf("ImageTextConnectionID without role = %q, %v; want empty", textConn, err)
	}
	profileSnap, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get text role: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"image.text_connection_id": conn.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch image.text_connection_id: %v", err)
	}
	if textConn, err = settingsProv.ImageTextConnectionID(ctx, created.ID); err != nil || textConn != "" {
		t.Fatalf("a new default reached an existing chat: %q, %v", textConn, err)
	}
	chatSettings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings text default: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, chatSettings.Revision, nil,
		[]string{"image.text_connection_id"}); err != nil {
		t.Fatalf("take over image.text_connection_id: %v", err)
	}
	textConn, err = settingsProv.ImageTextConnectionID(ctx, created.ID)
	if err != nil || textConn != conn.ID {
		t.Fatalf("ImageTextConnectionID profile default = %q, %v; want %q", textConn, err, conn.ID)
	}
	chatSettings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings text override: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, chatSettings.Revision, map[string]any{
		"image.text_connection_id": connOther.ID,
	}, nil); err != nil {
		t.Fatalf("PatchSettings image.text_connection_id: %v", err)
	}
	textConn, err = settingsProv.ImageTextConnectionID(ctx, created.ID)
	if err != nil || textConn != connOther.ID {
		t.Fatalf("ImageTextConnectionID chat override = %q, %v; want %q", textConn, err, connOther.ID)
	}
	chatSettings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings clear text override: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, chatSettings.Revision, nil, []string{"image.text_connection_id"}); err != nil {
		t.Fatalf("clear image.text_connection_id: %v", err)
	}
	textConn, err = settingsProv.ImageTextConnectionID(ctx, created.ID)
	if err != nil || textConn != conn.ID {
		t.Fatalf("ImageTextConnectionID after clear = %q, %v; want profile %q", textConn, err, conn.ID)
	}

	// Image action admission validation rejects bad payloads with a typed
	// validation error before any action record is created.
	owner := generation.Owner{Kind: generation.OwnerChat, ID: created.ID}
	res, err := sp.Generation.Submit(ctx, generation.SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw"}`),
		IdempotencyKey: "wiring-bad-image-1",
	})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid image action err = %v, want validation", err)
	}
	if res.Action.ID != "" || res.JobID != "" {
		t.Fatalf("invalid image action result = %+v, want empty", res)
	}
	active, err := sp.Generation.ListActiveActions(ctx, owner)
	if err != nil {
		t.Fatalf("ListActiveActions: %v", err)
	}
	if len(active) != 0 {
		t.Fatalf("invalid image action left active actions: %+v", active)
	}
}
