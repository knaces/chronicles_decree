package party

import (
	"encoding/json"
	"errors"
	"fmt"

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
		{Key: SettingChatWaiting, Parse: parseWaiting, KeepsPrompt: true},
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

// minWaiting keeps waiting strong enough that a quiet member is not forgotten.
const minWaiting = 0.25

func parseWaiting(raw json.RawMessage) (any, error) {
	value, err := parseWeight(raw)
	if err == nil && value.(float64) < minWaiting {
		return nil, fmt.Errorf("must be at least %v", minWaiting)
	}
	return value, err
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
		if _, err := parseTriggerToken(token); err != nil {
			return err
		}
	}
	return nil
}
