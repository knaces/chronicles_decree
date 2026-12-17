// Package space owns per-account profile space lifecycle (lazy open, pinning,
// idle close, deletion), the per-space in-process notify bus, and profile
// bootstrap (migrate + ApplyMissing).
package space

import "chronicles-decree/server/internal/notify"

// Event is one notification published on a topic.
type Event = notify.Event

// NotifyBufferSize is the per-subscriber channel buffer depth. Publish never
// blocks: events for a full subscriber channel are dropped.
const NotifyBufferSize = notify.NotifyBufferSize

// NotifyBus is an in-process per-space pub/sub bus. Managers publish after
// committing; the bus never writes state. Delivery is non-blocking and
// buffered per subscriber; unsubscribe and Close close subscriber channels.
type NotifyBus = notify.Bus

// NewNotifyBus creates an empty notify bus.
func NewNotifyBus() *NotifyBus {
	return notify.New()
}
