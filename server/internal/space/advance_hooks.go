package space

import (
	"encoding/json"
	"errors"
	"slices"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/party"
)

// advanceLevels are the limits on how far one reply may move the scene, from
// least to most. Each has its instruction at prompting.advance.<level>.
var advanceLevels = []string{"none", "micro_beat", "half_beat", "beat", "full_turn"}

func advanceSettingKeys() []chat.SettingKey {
	return []chat.SettingKey{{Key: party.SettingWorldAdvance, Parse: func(raw json.RawMessage) (any, error) {
		value, err := chat.ParseStringSetting(raw)
		if level, _ := value.(string); err == nil && !slices.Contains(advanceLevels, level) {
			err = errors.New("must be none, micro_beat, half_beat, beat, or full_turn")
		}
		return value, err
	}}}
}

// advanceInstruction is the text for the limit stored under key, which names
// both the chat setting and the profile value it is copied from.
func advanceInstruction(effective, own map[string]any, key string) string {
	level := stringValue(own[key])
	if level == "" {
		level = promptStringPath(effective, key)
	}
	if !slices.Contains(advanceLevels, level) {
		level = advanceLevels[0]
	}
	return promptStringPath(effective, "prompting.advance."+level)
}
