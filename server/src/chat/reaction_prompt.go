package chat

import (
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
)

// profileRequestTarget maps a profile shape to its request-side rule target.
func profileRequestTarget(kind scroll.ProfileKind) string {
	switch kind.Normalized() {
	case scroll.ProfileUniverseParty, scroll.ProfileUniverseShort:
		return regex.TargetPartyMessage
	case scroll.ProfilePartyPiggyback, scroll.ProfilePartyShort:
		return regex.TargetPartyGenerationRequest
	default:
		return regex.TargetUserMessage
	}
}
