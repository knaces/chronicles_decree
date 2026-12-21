package httpapi

// CacheIntentRequest is one window's ephemeral cache-warm activity report for
// a chat. It is never persisted, never queued, and never notifies: it only
// records that a peer window is visible and interacting.
type CacheIntentRequest struct {
	WindowID    string `json:"window_id"`
	Visible     bool   `json:"visible"`
	Interaction string `json:"interaction"`
}

// CacheIntentResponse is the no-content answer of the intent route.
type CacheIntentResponse struct{}

// NoContent reports that the route answers 204 with no body.
func (CacheIntentResponse) NoContent() bool { return true }
