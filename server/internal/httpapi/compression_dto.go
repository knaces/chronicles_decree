package httpapi

// CompressionClaimRequest leases candidates to one browser session; the
// session id becomes the lease owner suffix (browser:<session_id>).
type CompressionClaimRequest struct {
	SessionID string `json:"session_id"`
}

// CompressionPreviewRequest is a text to compress for review.
type CompressionPreviewRequest struct {
	Text string `json:"text"`
}

// CompressionPreviewResponse is the compressed text; nothing was stored.
type CompressionPreviewResponse struct {
	Text  string `json:"text"`
	Model string `json:"model"`
}

// CompressionWriteRequest writes one claimed turn's compressed text. Source
// is the exact original row text the CAS compares against.
type CompressionWriteRequest struct {
	ChatID     string `json:"chat_id"`
	TurnID     string `json:"turn_id"`
	Source     string `json:"source"`
	Text       string `json:"text"`
	LeaseToken string `json:"lease_token"`
	Model      string `json:"model"`
}

// CompressionWriteResponse reports whether the CAS write landed; a stale
// source or lost lease is a 200 no-op with written=false.
type CompressionWriteResponse struct {
	Written bool `json:"written"`
}

// CompressionAgainResponse says how many compressed texts are written again.
type CompressionAgainResponse struct {
	Turns int `json:"turns"`
}

// CompressionReleaseRequest releases one claimed turn's lease.
type CompressionReleaseRequest struct {
	ChatID     string `json:"chat_id"`
	TurnID     string `json:"turn_id"`
	LeaseToken string `json:"lease_token"`
}

// CompressionReleaseResponse is the no-content answer of the release route.
type CompressionReleaseResponse struct{}

// NoContent reports that the route answers 204 with no body.
func (CompressionReleaseResponse) NoContent() bool { return true }
