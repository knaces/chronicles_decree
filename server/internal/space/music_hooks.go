package space

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/music"
)

func musicSettingKeys() []chat.SettingKey {
	return []chat.SettingKey{
		{Key: music.SettingMode, KeepsPrompt: true, Parse: func(raw json.RawMessage) (any, error) {
			value, err := chat.ParseStringSetting(raw)
			if mode, _ := value.(string); err == nil && !music.ValidMode(mode) {
				err = errors.New("must be off, me, or choose")
			}
			return value, err
		}},
		{Key: music.SettingCategories, KeepsPrompt: true, Parse: chat.ParseRefArraySetting},
		{Key: music.SettingPick, KeepsPrompt: true, Parse: func(raw json.RawMessage) (any, error) {
			pick, err := decodePick(raw)
			if err != nil || pick.Play == "" || pick.At < 0 {
				return nil, errors.New("must say what to play and when that was chosen")
			}
			return map[string]any{"play": pick.Play, "at": pick.At}, nil
		}},
	}
}

func decodePick(raw json.RawMessage) (pick chat.Music, err error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return pick, dec.Decode(&pick)
}

// musicSettingsFunc reads how a chat plays music. A chat holds its own mode and
// categories; one made before they existed uses the profile's.
func musicSettingsFunc(profile *config.ProfileConfig, defs *defaults.Manager, chats *chat.Manager) func(context.Context, string) (music.Settings, error) {
	return func(ctx context.Context, chatID string) (music.Settings, error) {
		effective, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return music.Settings{}, err
		}
		own, err := chats.GetSettings(ctx, chatID)
		if err != nil {
			return music.Settings{}, err
		}
		out := music.Settings{Mode: imageProfileString(effective, music.SettingMode), Categories: stringSlicePath(effective, music.SettingCategories)}
		imageChatString(own.Values, music.SettingMode, &out.Mode)
		if value, ok := own.Values[music.SettingCategories]; ok {
			out.Categories = stringSliceValue(value)
		}
		if value, ok := own.Values[music.SettingPick]; ok {
			raw, err := json.Marshal(value)
			if err != nil {
				return music.Settings{}, err
			}
			if pick, err := decodePick(raw); err == nil {
				out.Pick = &pick
			}
		}
		return out, nil
	}
}
