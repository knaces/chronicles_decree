package space

import (
	"context"
	"encoding/json"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/expression"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

const settingExpressionMode = "expressions.mode"

// expressionSettingKeys are the chat overrides of the profile's expressions.
func expressionSettingKeys() []chat.SettingKey {
	return []chat.SettingKey{{Key: settingExpressionMode, Parse: func(raw json.RawMessage) (any, error) {
		value, err := chat.ParseStringSetting(raw)
		if mode, _ := value.(string); err == nil && !expression.ValidMode(mode) {
			err = errors.New("must be auto, model, keywords, or off")
		}
		return value, err
	}}}
}

func expressionSettings(effective, own map[string]any) expression.Settings {
	out := expression.Settings{Mode: imageProfileString(effective, settingExpressionMode), Keywords: map[string][]string{}}
	out.Random = imageProfileString(effective, "expressions.several") == "random"
	imageChatString(own, settingExpressionMode, &out.Mode)
	raw, _ := config.GetPath(effective, "expressions.keywords")
	list, _ := raw.([]any)
	for _, item := range list {
		if entry, ok := item.(map[string]any); ok {
			name := expression.Name(stringValue(entry["name"]))
			out.Keywords[name] = append(out.Keywords[name], stringSliceValue(entry["words"])...)
		}
	}
	return out
}

func expressionSettingsFunc(profile *config.ProfileConfig, defs *defaults.Manager, chats *chat.Manager) func(context.Context, string) (expression.Settings, error) {
	return func(ctx context.Context, chatID string) (expression.Settings, error) {
		effective, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return expression.Settings{}, err
		}
		own, err := chats.GetSettings(ctx, chatID)
		if err != nil {
			return expression.Settings{}, err
		}
		return expressionSettings(effective, own.Values), nil
	}
}

// expressions fills the prompt data that tells the model which feelings each
// speaker of the chat can show.
func (r *promptProfileResolver) expressions(ctx context.Context, effective, own map[string]any, card *universe.Card, cardName string, roster scroll.PartyRoster, out *chat.PromptProfileData) error {
	if !expressionSettings(effective, own).Prompts() || r.media == nil {
		return nil
	}
	out.ExpressionWriter = promptStringPath(effective, "prompting.scene.expression_writer")
	if out.ExpressionWriter == "" {
		return nil
	}
	add := func(memberID, speaker, kind, id string) error {
		assets, err := r.media.List(ctx, kind, id)
		if apperr.Is(err, apperr.CodeNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if names := expression.Names(expression.Pictures(assets)); len(names) > 0 {
			out.Expressions = append(out.Expressions, scroll.SpeakerExpressions{MemberID: memberID, Speaker: speaker, Names: names})
		}
		return nil
	}
	if card != nil {
		if err := add("", cardName, "universe", card.ID); err != nil {
			return err
		}
	}
	for _, member := range roster.Members {
		if member.IsUser || member.CharacterID == "" {
			continue
		}
		name := roster.Names[member.ID]
		if name == "" {
			name = member.Name
		}
		if err := add(member.ID, name, "character", member.CharacterID); err != nil {
			return err
		}
	}
	return nil
}
