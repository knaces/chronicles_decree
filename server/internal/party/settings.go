package party

import (
	"encoding/json"
	"errors"

	"chronicles-decree/server/internal/chat"
)

// PartyEnabled resolves the sparse party.enabled chat setting: absent (or any
// non-bool value) defaults enabled (sparse opt-out); only explicit false
// disables party prompts/calls.
func PartyEnabled(values map[string]any) bool {
	if enabled, ok := values[SettingEnabled].(bool); ok {
		return enabled
	}
	return true
}

// SettingKeys registers the party settings keys with the single chat settings
// registry. Keys are sparse chat settings; absent party.enabled defaults
// enabled (sparse opt-out; explicit false disables) at the consumer.
func SettingKeys() []chat.SettingKey {
	return []chat.SettingKey{
		{Key: SettingEnabled, Parse: chat.ParseBoolSetting},
		{Key: SettingResponseConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true, KeepsPrompt: true},
		{Key: SettingGenerationConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true, KeepsPrompt: true},
		{Key: SettingChatReadingSpeed, Parse: parseWeight, KeepsPrompt: true},
		{Key: SettingChatWaitForMe, Parse: chat.ParseBoolSetting, KeepsPrompt: true},
		{Key: SettingChatReplyLimit, Parse: chat.ParseIntSetting(1, "must be at least 1"), KeepsPrompt: true},
		{Key: SettingChatCutOnPause, Parse: chat.ParseBoolSetting, KeepsPrompt: true},
		{Key: SettingChatMentions, Parse: parseWeight, KeepsPrompt: true},
		{Key: SettingChatVariety, Parse: parseWeight, KeepsPrompt: true},
		{Key: SettingChatWorld, Parse: chat.ParseBoolSetting, KeepsPrompt: true},
		{Key: SettingChatWorldTriggers, Parse: parseWorldTriggers, KeepsPrompt: true},
	}
}

func parseWeight(raw json.RawMessage) (any, error) {
	var weight *float64
	if err := json.Unmarshal(raw, &weight); err != nil || weight == nil {
		return nil, errors.New("must be a number")
	}
	if *weight < 0 {
		return nil, errors.New("must be 0 or more")
	}
	return *weight, nil
}

func parseWorldTriggers(raw json.RawMessage) (any, error) {
	value, err := chat.ParseStringArraySetting(raw)
	if err != nil {
		return nil, err
	}
	return value, CheckWorldTriggers(value.([]string))
}

// CheckWorldTriggers refuses triggers the world of a party chat cannot have.
func CheckWorldTriggers(tokens []string) error {
	for _, token := range tokens {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			return err
		}
		switch parsed.kind {
		case triggerKeyword, triggerTurn, triggerProbability:
		default:
			return errors.New("the world takes keyword, turn and probability triggers")
		}
	}
	return nil
}
