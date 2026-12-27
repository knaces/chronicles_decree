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
		{Key: SettingResponseConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true},
		{Key: SettingGenerationConnectionID, Parse: chat.ParseStringSetting, ConnectionRef: true},
		{Key: SettingChatPace, Parse: parseWeight},
		{Key: SettingChatWaitForMe, Parse: chat.ParseBoolSetting},
		{Key: SettingChatReplyLimit, Parse: chat.ParseIntSetting(1, "must be at least 1")},
		{Key: SettingChatCutOnPause, Parse: chat.ParseBoolSetting},
		{Key: SettingChatMentions, Parse: parseWeight},
		{Key: SettingChatVariety, Parse: parseWeight},
		{Key: SettingChatWorld, Parse: chat.ParseBoolSetting},
		{Key: SettingChatWorldTriggers, Parse: parseWorldTriggers},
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
	for _, token := range value.([]string) {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			return nil, err
		}
		switch parsed.kind {
		case triggerKeyword, triggerTurn, triggerProbability:
		default:
			return nil, errors.New("the world takes keyword, turn and probability triggers")
		}
	}
	return value, nil
}
