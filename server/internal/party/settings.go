package party

import (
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
	}
}
