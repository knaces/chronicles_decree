package chat

import (
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/scroll"
)

// TopicChanged is the notify bus topic published after chat-state commits.
const TopicChanged = "chat.changed"

// PublishChange publishes a committed scroll change on TopicChanged. A nil bus
// is a no-op through notify.Bus.Publish.
func PublishChange(bus *notify.Bus, change scroll.Change) {
	bus.Publish(TopicChanged, change)
}
