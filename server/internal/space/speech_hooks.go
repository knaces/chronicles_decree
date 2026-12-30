package space

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/speech"
	"chronicles-decree/server/internal/universe"
)

const (
	speechSettingConnectionID  = "speech.connection_id"
	speechSettingAuto          = "speech.auto" // only the client reads it
	speechSettingRead          = "speech.read"
	speechSettingNarratorVoice = "speech.narrator_voice"
)

// speechSettingKeys are the chat overrides of the profile's speech settings.
func speechSettingKeys() []chat.SettingKey {
	return []chat.SettingKey{
		{Key: speechSettingConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true, KeepsPrompt: true},
		{Key: speechSettingAuto, Parse: chat.ParseBoolSetting, KeepsPrompt: true},
		{Key: speechSettingRead, Parse: func(raw json.RawMessage) (any, error) {
			value, err := chat.ParseStringSetting(raw)
			if err == nil && value != speech.ReadAll && value != speech.ReadDialogue {
				err = errors.New("must be all or dialogue")
			}
			return value, err
		}, KeepsPrompt: true},
		{Key: speechSettingNarratorVoice, Parse: chat.ParseStringSetting, KeepsPrompt: true},
	}
}

func speechSettingsFunc(profile *config.ProfileConfig, defs *defaults.Manager, chats *chat.Manager) func(context.Context, string) (speech.Settings, error) {
	return func(ctx context.Context, chatID string) (speech.Settings, error) {
		values, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return speech.Settings{}, err
		}
		own, err := chats.GetSettings(ctx, chatID)
		if err != nil {
			return speech.Settings{}, err
		}
		get := func(key string) string {
			value := imageProfileString(values, key)
			imageChatString(own.Values, key, &value)
			return value
		}
		return speech.Settings{
			ConnectionID:  get(speechSettingConnectionID),
			Read:          get(speechSettingRead),
			NarratorVoice: get(speechSettingNarratorVoice),
		}, nil
	}
}

// speechVoiceFunc finds the voice of a row's speaker: the character sheet of the
// party member or of the user's persona, else (not for the user) the universe
// card. A deleted sheet or card has no voice.
func speechVoiceFunc(chats *chat.Manager, parties *party.Manager, characters *character.Manager, universes *universe.Manager) func(context.Context, string, chat.Row) (string, error) {
	return func(ctx context.Context, chatID string, row chat.Row) (string, error) {
		roster, err := parties.Get(ctx, chatID)
		if err != nil {
			return "", err
		}
		sheetID := ""
		if row.Role == "user" {
			sheetID = roster.User.CharacterID
		}
		for _, member := range roster.Members {
			// A universe reaction names the member it is about, not its speaker.
			if row.Origin != "universe" && row.MemberID != "" && member.ID == row.MemberID {
				sheetID = member.CharacterID
			}
		}
		if sheetID != "" {
			sheet, err := characters.Get(ctx, sheetID)
			if err != nil && !apperr.Is(err, apperr.CodeNotFound) {
				return "", err
			}
			if voice := strings.TrimSpace(sheet.Data.Voice); voice != "" {
				return voice, nil
			}
		}
		if row.Role == "user" {
			return "", nil
		}
		own, err := chats.GetSettings(ctx, chatID)
		if err != nil {
			return "", err
		}
		universeID, _ := own.Values[chat.SettingUniverseID].(string)
		if universeID == "" {
			return "", nil
		}
		card, err := universes.Get(ctx, universeID)
		if err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return "", err
		}
		return strings.TrimSpace(card.Data.Voice), nil
	}
}
