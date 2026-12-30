package space

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/universe"
	vals "chronicles-decree/server/internal/values"
)

func musicSettingKeys() []chat.SettingKey {
	return []chat.SettingKey{
		{Key: music.SettingMode, KeepsPrompt: true, Parse: func(raw json.RawMessage) (any, error) {
			value, err := chat.ParseStringSetting(raw)
			if mode, _ := value.(string); err == nil && !music.ValidMode(mode) {
				err = errors.New("must be off, me, choose, or create")
			}
			return value, err
		}},
		{Key: music.SettingCategories, KeepsPrompt: true, Parse: chat.ParseRefArraySetting},
		{Key: music.SettingConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true, KeepsPrompt: true},
		{Key: music.SettingAutoMax, Parse: chat.ParseIntSetting(0, "must be 0 or more"), KeepsPrompt: true},
		{Key: music.SettingAutoTurns, Parse: chat.ParseIntSetting(1, "must be at least 1"), KeepsPrompt: true},
		{Key: music.SettingAutoRest, Parse: chat.ParseIntSetting(0, "must be 0 or more"), KeepsPrompt: true},
		{Key: music.SettingPerMood, Parse: chat.ParseIntSetting(0, "must be 0 or more"), KeepsPrompt: true},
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

// musicMakingFunc reads how tracks are made for a chat, or ("") for the profile.
func musicMakingFunc(profile *config.ProfileConfig, defs *defaults.Manager, chats *chat.Manager, universes *universe.Manager) func(context.Context, string) (music.Making, error) {
	return func(ctx context.Context, chatID string) (music.Making, error) {
		effective, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return music.Making{}, err
		}
		out := music.Making{Style: promptStringPath(effective, "prompting.music.style")}
		if raw, ok := config.GetPath(effective, "prompting.music.moods"); ok {
			data, err := json.Marshal(raw)
			if err == nil {
				err = json.Unmarshal(data, &out.Moods)
			}
			if err != nil {
				return music.Making{}, err
			}
		}
		own := chat.Settings{}
		if chatID != "" {
			if own, err = chats.GetSettings(ctx, chatID); err != nil {
				return music.Making{}, err
			}
		}
		out.ConnectionID = imageProfileString(effective, music.SettingConnectionID)
		imageChatString(own.Values, music.SettingConnectionID, &out.ConnectionID)
		for key, target := range map[string]*int{
			music.SettingAutoMax: &out.Limit.Max, music.SettingAutoTurns: &out.Limit.Every,
			music.SettingAutoRest: &out.Limit.Rest, music.SettingPerMood: &out.Limit.PerName,
		} {
			raw, ok := own.Values[key]
			if !ok {
				raw, ok = config.GetPath(effective, key)
			}
			if n, isInt := vals.IntValue(raw); ok && isInt {
				*target = n
			}
		}
		return out, addScenarioMusic(ctx, own.Values, universes, &out)
	}
}

func addScenarioMusic(ctx context.Context, values map[string]any, universes *universe.Manager, out *music.Making) error {
	universeID, _ := values[chat.SettingUniverseID].(string)
	name, _ := values[chat.SettingScenario].(string)
	if universeID = strings.TrimSpace(universeID); universeID == "" || strings.TrimSpace(name) == "" {
		return nil
	}
	card, err := universes.Get(ctx, universeID)
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, scenario := range card.Data.Scenarios {
		if strings.TrimSpace(scenario.Name) == strings.TrimSpace(name) {
			out.Style = strings.Trim(scenario.MusicStyle+", "+out.Style, " ,")
		}
	}
	return nil
}

// musicDuringChatFunc reports whether tracks may be made while a chat goes on:
// the connection's own switch, else yes, except where the program that writes
// the chat makes them too and its replies would wait.
func musicDuringChatFunc(prov *provider.Manager, chats *chat.Manager) func(context.Context, string, provider.ConnectionSnapshot) (bool, error) {
	return func(ctx context.Context, chatID string, conn provider.ConnectionSnapshot) (bool, error) {
		if during, ok := conn.Options["during_chat"].(bool); ok {
			return during, nil
		}
		if !provider.OwnMusicProgram(conn) {
			return true, nil
		}
		own, err := chats.GetSettings(ctx, chatID)
		if err != nil {
			return false, err
		}
		id, _ := own.Values[chat.SettingConnectionID].(string)
		writer, err := resolveProviderConnection(ctx, prov, id)
		if err != nil {
			return false, err
		}
		return endpointHost(writer) != endpointHost(conn), nil
	}
}

func endpointHost(conn provider.ConnectionSnapshot) string {
	parsed, err := url.Parse(conn.Endpoint.BaseURL)
	if err != nil {
		return conn.Endpoint.BaseURL
	}
	return strings.ToLower(strings.Replace(parsed.Host, "localhost", "127.0.0.1", 1))
}
