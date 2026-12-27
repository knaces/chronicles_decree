package space

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
	vals "chronicles-decree/server/internal/values"
)

const (
	imageSettingConnectionID     = "image.connection_id"
	imageSettingTextConnectionID = "image.text_connection_id"
	imageSettingStyle            = "image.style"
	imageSettingAutoEvery        = "image.auto_every"
	imageSettingAutoMax          = "image.auto_max"
	imageSettingAutoTurns        = "image.auto_turns"
	imageSettingAutoRest         = "image.auto_rest"
	imageSettingAutoPerSpeaker   = "image.auto_per_speaker"
	imageSettingSceneBackgrounds = "image.scene_backgrounds"
	imageSettingMaxTokens        = "image.max_tokens"
	imageSettingMaxTurns         = "image.max_turns"
	imageSettingWidth            = "image.width"
	imageSettingHeight           = "image.height"
	imageSettingSteps            = "image.steps"
	imageSettingCfg              = "image.cfg"
)

// parsePositiveFloatSetting parses a JSON number greater than zero. JSON null,
// non-numbers, malformed JSON, non-finite values, and values <= 0 reject.
func parsePositiveFloatSetting(raw json.RawMessage) (any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil, errors.New("must be a number")
	}
	var n float64
	if err := json.Unmarshal(trimmed, &n); err != nil {
		return nil, errors.New("must be a number")
	}
	if math.IsNaN(n) || math.IsInf(n, 0) || n <= 0 {
		return nil, errors.New("must be > 0")
	}
	return n, nil
}

// imageSettingKeys returns the chat sparse setting keys owned by the image
// defaults (flat dotted names mirroring the profile image.* schema).
func imageSettingKeys() []chat.SettingKey {
	return []chat.SettingKey{
		{Key: imageSettingConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true},
		{Key: imageSettingTextConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true},
		{Key: imageSettingStyle, Parse: chat.ParseStringSetting},
		{Key: imageSettingAutoEvery, Parse: chat.ParseIntSetting(0, "must be 0 or more")},
		{Key: imageSettingAutoMax, Parse: chat.ParseIntSetting(0, "must be 0 or more")},
		{Key: imageSettingAutoTurns, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: imageSettingAutoRest, Parse: chat.ParseIntSetting(0, "must be 0 or more")},
		{Key: imageSettingAutoPerSpeaker, Parse: chat.ParseBoolSetting},
		{Key: imageSettingSceneBackgrounds, Parse: chat.ParseBoolSetting},
		{Key: imageSettingMaxTokens, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: imageSettingMaxTurns, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: imageSettingWidth, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: imageSettingHeight, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: imageSettingSteps, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: imageSettingCfg, Parse: parsePositiveFloatSetting},
	}
}

// imageSettingsProvider resolves effective image settings and prompt pieces
// from shipped defaults merged with stored profile config, overlaid by sparse
// chat image.* and history.* values for a chat id. It performs read-only profile
// and chat-settings reads and never writes state.
type imageSettingsProvider struct {
	profile   *config.ProfileConfig
	defs      *defaults.Manager
	chat      *chat.Manager
	universes *universe.Manager
}

func (p imageSettingsProvider) effectiveProfileValues(ctx context.Context) (map[string]any, error) {
	return effectiveProfileValues(ctx, p.profile, p.defs)
}

func imageFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return 0, false
		}
		return n, true
	case float32:
		f := float64(n)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case int:
		return float64(n), true
	case int32:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	default:
		return 0, false
	}
}

func imageProfileString(values map[string]any, path string) string {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return ""
	}
	s, _ := raw.(string)
	return strings.TrimSpace(s)
}

func imageProfileInt(values map[string]any, path string, target *int) {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return
	}
	if n, ok := vals.IntValue(raw); ok && n >= 1 {
		*target = n
	}
}

func imageProfileFloat(values map[string]any, path string, target *float64) {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return
	}
	if f, ok := imageFloat64(raw); ok && f > 0 {
		*target = f
	}
}

func imageChatString(values map[string]any, key string, target *string) {
	if values == nil {
		return
	}
	raw, ok := values[key]
	if !ok || raw == nil {
		return
	}
	if s, ok := raw.(string); ok {
		*target = strings.TrimSpace(s)
	}
}

func imageChatInt(values map[string]any, key string, target *int) {
	if values == nil {
		return
	}
	raw, ok := values[key]
	if !ok || raw == nil {
		return
	}
	if n, ok := vals.IntValue(raw); ok && n >= 1 {
		*target = n
	}
}

func imageChatFloat(values map[string]any, key string, target *float64) {
	if values == nil {
		return
	}
	raw, ok := values[key]
	if !ok || raw == nil {
		return
	}
	if f, ok := imageFloat64(raw); ok && f > 0 {
		*target = f
	}
}

func (p imageSettingsProvider) EffectiveImageSettings(ctx context.Context, chatID string) (images.ImageSettings, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	effective, err := p.effectiveProfileValues(ctx)
	if err != nil {
		return images.ImageSettings{}, err
	}
	out := images.ImageSettings{
		ConnectionID: imageProfileString(effective, imageSettingConnectionID),
	}
	imageProfileInt(effective, imageSettingAutoEvery, &out.AutoEvery)
	limit := func(values func(key string) any) {
		for key, target := range map[string]*int{
			imageSettingAutoMax: &out.AutoLimit.Max, imageSettingAutoTurns: &out.AutoLimit.Every, imageSettingAutoRest: &out.AutoLimit.Rest,
		} {
			if n, ok := vals.IntValue(values(key)); ok {
				*target = n // 0 switches a bound of the profile off for this chat
			}
		}
		if on, ok := values(imageSettingAutoPerSpeaker).(bool); ok {
			out.AutoLimit.PerSpeaker = on
		}
		if on, ok := values(imageSettingSceneBackgrounds).(bool); ok {
			out.SceneBackgrounds = on
		}
	}
	limit(func(key string) any { v, _ := config.GetPath(effective, key); return v })
	imageProfileInt(effective, imageSettingMaxTokens, &out.MaxTokens)
	imageProfileInt(effective, imageSettingMaxTurns, &out.MaxTurns)
	imageProfileInt(effective, imageSettingWidth, &out.Width)
	imageProfileInt(effective, imageSettingHeight, &out.Height)
	imageProfileInt(effective, imageSettingSteps, &out.Steps)
	imageProfileFloat(effective, imageSettingCfg, &out.Cfg)
	if strings.TrimSpace(chatID) != "" && p.chat != nil {
		settings, err := p.chat.GetSettings(ctx, chatID)
		if err != nil {
			return images.ImageSettings{}, err
		}
		imageChatString(settings.Values, imageSettingConnectionID, &out.ConnectionID)
		if n, ok := vals.IntValue(settings.Values[imageSettingAutoEvery]); ok {
			out.AutoEvery = n // 0 switches the profile's rule off for this chat
		}
		limit(func(key string) any { return settings.Values[key] })
		imageChatInt(settings.Values, imageSettingMaxTokens, &out.MaxTokens)
		imageChatInt(settings.Values, imageSettingMaxTurns, &out.MaxTurns)
		imageChatInt(settings.Values, imageSettingWidth, &out.Width)
		imageChatInt(settings.Values, imageSettingHeight, &out.Height)
		imageChatInt(settings.Values, imageSettingSteps, &out.Steps)
		imageChatFloat(settings.Values, imageSettingCfg, &out.Cfg)
	}
	return out, nil
}

func (p imageSettingsProvider) PromptPieces(ctx context.Context) (images.ImagePromptPieces, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	effective, err := p.effectiveProfileValues(ctx)
	if err != nil {
		return images.ImagePromptPieces{}, err
	}
	return images.ImagePromptPieces{
		Style:       promptStringPath(effective, "prompting.image.style"),
		TextgenPre:  promptStringPath(effective, "prompting.image.textgen_pre"),
		TextgenPost: promptStringPath(effective, "prompting.image.textgen_post"),
		Background:  promptStringPath(effective, "prompting.image.background"),
	}, nil
}

// ImageTextConnectionID resolves the image-text capability role connection:
// chat sparse image.text_connection_id override (clear restores profile
// default) else profile image.text_connection_id. Empty means unset; callers
// surface the typed not_configured error when textgen is required.
func (p imageSettingsProvider) ImageTextConnectionID(ctx context.Context, chatID string) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(chatID) != "" && p.chat != nil {
		settings, err := p.chat.GetSettings(ctx, chatID)
		if err != nil {
			return "", err
		}
		if own, ok := settings.Values[imageSettingTextConnectionID].(string); ok {
			return strings.TrimSpace(own), nil // empty: this chat has none
		}
	}
	effective, err := p.effectiveProfileValues(ctx)
	if err != nil {
		return "", err
	}
	return imageProfileString(effective, imageSettingTextConnectionID), nil
}

// StyleLayers resolves the style bias layers below target connection: profile
// prompting.image.style, the active scenario's image_style (chat only), and
// the chat sparse image.style override (clear restores inheritance).
func (p imageSettingsProvider) StyleLayers(ctx context.Context, chatID string) (images.ImageStyleLayers, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	effective, err := p.effectiveProfileValues(ctx)
	if err != nil {
		return images.ImageStyleLayers{}, err
	}
	out := images.ImageStyleLayers{
		Profile: strings.TrimSpace(promptStringPath(effective, "prompting.image.style")),
	}
	if strings.TrimSpace(chatID) == "" || p.chat == nil {
		return out, nil
	}
	settings, err := p.chat.GetSettings(ctx, chatID)
	if err != nil {
		return images.ImageStyleLayers{}, err
	}
	if raw, ok := settings.Values[imageSettingStyle].(string); ok {
		out.ChatOverride = strings.TrimSpace(raw)
	}
	universeID, _ := settings.Values[chat.SettingUniverseID].(string)
	scenarioName, _ := settings.Values[chat.SettingScenario].(string)
	universeID = strings.TrimSpace(universeID)
	scenarioName = strings.TrimSpace(scenarioName)
	if universeID == "" || scenarioName == "" || p.universes == nil {
		return out, nil
	}
	card, err := p.universes.Get(ctx, universeID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return out, nil
		}
		return images.ImageStyleLayers{}, err
	}
	for _, sc := range card.Data.Scenarios {
		if strings.TrimSpace(sc.Name) == scenarioName {
			out.Scenario = strings.TrimSpace(sc.ImageStyle)
			break
		}
	}
	return out, nil
}

// --- images manager dependency closures ---

func imageGenerateFunc(prov *provider.Manager) func(context.Context, provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
	return func(ctx context.Context, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
		if prov == nil {
			return provider.GenerateImageResult{}, apperr.NotConfigured("provider manager is not configured")
		}
		return prov.GenerateImage(ctx, req)
	}
}

func imageResolveConnectionFunc(prov *provider.Manager) func(context.Context, string) (provider.ConnectionSnapshot, error) {
	return func(ctx context.Context, id string) (provider.ConnectionSnapshot, error) {
		return resolveProviderConnection(ctx, prov, id)
	}
}

func imageScrollConnectionFunc(prov *provider.Manager, profile *config.ProfileConfig, defs *defaults.Manager) func(context.Context, string) (scroll.ConnectionSnapshot, error) {
	return func(ctx context.Context, id string) (scroll.ConnectionSnapshot, error) {
		return resolveScrollConnection(ctx, prov, profile, defs, id)
	}
}

func imageGenerateTextFunc(prov *provider.Manager) func(context.Context, provider.OpenChatRequest) (provider.ChatResult, error) {
	return func(ctx context.Context, req provider.OpenChatRequest) (provider.ChatResult, error) {
		if prov == nil {
			return provider.ChatResult{}, apperr.NotConfigured("provider manager is not configured")
		}
		return prov.OpenChatOnce(ctx, req)
	}
}

// imageShareReplyFunc decides whether writing an image prompt on top of the
// reply's cached prompt costs less than sending the shorter history alone.
func imageShareReplyFunc(defs *defaults.Manager, modelInfo *modelinfo.Service, clock func() time.Time) func(provider.ConnectionSnapshot, scroll.ConnectionSnapshot, scroll.ImageOnReply, int) bool {
	return func(snap provider.ConnectionSnapshot, conn scroll.ConnectionSnapshot, shared scroll.ImageOnReply, separateTokens int) bool {
		catalog, ok := defs.CacheCatalog()
		if !ok || conn.Scroll == nil {
			return false
		}
		cacheCfg := conn.Scroll.Cache
		policy, err := cachePolicy(catalog, modelInfo, snap, cacheCfg.Override, shared.Breakpoints)
		if err != nil {
			return false
		}
		return cachekeep.ShareIsCheaper(cachekeep.ShareInput{
			Policy: policy, BillingMode: cacheCfg.BillingMode,
			IdleSecs:       idleSeconds(clock().UnixMilli(), shared.LastActivityAt),
			CachedTokens:   int64(shared.CachedTokens),
			NewTokens:      int64(shared.NewTokens),
			SeparateTokens: int64(separateTokens),
		})
	}
}

// imageEntityInfo reads what a picture of a gallery's owner is made from: a
// character sheet, a universe card, or a character bundled with one.
func imageEntityInfo(characters *character.Manager, universes *universe.Manager) func(ctx context.Context, kind, id string) (images.EntityDetails, error) {
	return func(ctx context.Context, kind, id string) (images.EntityDetails, error) {
		if err := galleryOwnerExists(ctx, characters, universes, kind, id); err != nil {
			return images.EntityDetails{}, err
		}
		if kind == "character" {
			sheet, err := characters.Get(ctx, id)
			if err != nil {
				return images.EntityDetails{}, err
			}
			return CharacterPicture(sheet.Name, sheet.Data), nil
		}
		cardID, key := universe.SplitMediaID(id)
		card, err := universes.Get(ctx, cardID)
		if err != nil {
			return images.EntityDetails{}, err
		}
		if own, ok := card.Data.Character(key); ok {
			return CharacterPicture(own.Name, own.Data), nil
		}
		out := UniversePicture(card.Name, card.Data)
		for i, own := range card.Data.Characters {
			out.Cast[i].Avatars = []images.AvatarOwner{{Kind: "universe", ID: universe.CharacterMediaID(cardID, own.Key)}}
		}
		return out, nil
	}
}

// CharacterPicture is what a picture of a character is made from.
func CharacterPicture(name string, data character.SheetData) images.EntityDetails {
	return images.EntityDetails{
		Name:        identity.DisplayName(strings.TrimSpace(name)),
		Description: data.Description.Description,
		Note:        data.Notes.Description,
		Appearance:  data.Appearance,
	}
}

// maxPictureSetting keeps the setting in a picture prompt to what fits in one
// picture.
const maxPictureSetting = 500

// UniversePicture is what a picture of a universe is made from: its note, where
// its first scenario takes place, and that scenario's picture style.
func UniversePicture(name string, data universe.CardData) images.EntityDetails {
	out := images.EntityDetails{
		World:       true,
		Name:        identity.DisplayName(strings.TrimSpace(name)),
		Description: data.Note,
	}
	for _, sheet := range mapCast(data.Characters) {
		out.Cast = append(out.Cast, images.SheetLook(sheet.Name, sheet))
	}
	var texts []string
	if len(data.Scenarios) > 0 {
		first := data.Scenarios[0]
		out.Style = first.ImageStyle
		texts = append(append(texts, first.Instruction), first.Greetings...)
	}
	for _, set := range data.Instructions {
		texts = append(texts, set.Instructions)
	}
	for _, text := range texts {
		if text = strings.TrimSpace(text); text != "" {
			text = macros.Expand(text, macros.Context{User: "the main character", Universe: out.Name, Self: out.Name})
			out.Setting = cutAtSentence(text, maxPictureSetting)
			break
		}
	}
	return out
}

// cutAtSentence shortens text to at most limit characters, after a whole
// sentence where there is one and else after a whole word.
func cutAtSentence(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	cut := string(runes[:limit])
	if at := strings.LastIndexAny(cut, ".!?\n"); at > 0 {
		return strings.TrimSpace(cut[:at+1])
	}
	if at := strings.LastIndexByte(cut, ' '); at > 0 {
		return cut[:at]
	}
	return cut
}

// imageChatHooks returns the chat branch/rollback/delete hooks delegating to
// the images manager. The getter resolves the manager at call time because the
// chat manager is constructed before the images manager in space composition.
func imageChatHooks(getMgr func() *images.Manager) (
	func(context.Context, chat.BranchHookTx) error,
	func(context.Context, chat.BranchHookInfo),
	func(context.Context, string) error,
) {
	branch := func(ctx context.Context, in chat.BranchHookTx) error {
		if m := getMgr(); m != nil {
			return m.BranchHookTx(ctx, in)
		}
		return nil
	}
	rollback := func(ctx context.Context, in chat.BranchHookInfo) {
		if m := getMgr(); m != nil {
			m.RollbackBranch(ctx, in)
		}
	}
	del := func(ctx context.Context, chatID string) error {
		if m := getMgr(); m != nil {
			return m.DeleteChat(ctx, chatID)
		}
		return nil
	}
	return branch, rollback, del
}
