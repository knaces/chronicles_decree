// Companion health: liveness and readiness are separate answers.
//
// Liveness (the HTTP service answers 2xx) decides whether the supervisor may
// restart the process. Readiness (the body says `ready`) decides whether the
// Go compressor should call it. A companion without `llmlingua` installed is
// alive but not ready, so it must not be killed and relaunched in a loop.
package companion

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// Health is one probe result.
type Health struct {
	// Alive is true when the service answered 2xx.
	Alive bool
	// Ready is true when the body reports it can compress. Older companions
	// send `{"status":"ok"}` and count as ready.
	Ready bool
	// Detail is the companion's own explanation when it is not ready.
	Detail string
}

const healthBodyLimit = 8 << 10

// Probe reads a companion `/health` URL. Errors mean not alive; a 2xx answer
// is alive, and its JSON body decides readiness (`ready: false` or
// `status: "not_ready"`).
func Probe(ctx context.Context, client *http.Client, url string) Health {
	if client == nil {
		client = http.DefaultClient
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return Health{}
	}
	res, err := client.Do(req)
	if err != nil {
		return Health{}
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return Health{}
	}
	health := Health{Alive: true, Ready: true}
	body, err := io.ReadAll(io.LimitReader(res.Body, healthBodyLimit))
	if err != nil {
		return health
	}
	var payload struct {
		Status string `json:"status"`
		Ready  *bool  `json:"ready"`
		Error  string `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return health
	}
	if payload.Ready != nil {
		health.Ready = *payload.Ready
	}
	if strings.EqualFold(strings.TrimSpace(payload.Status), "not_ready") {
		health.Ready = false
	}
	if !health.Ready {
		health.Detail = strings.TrimSpace(payload.Error)
	}
	return health
}
