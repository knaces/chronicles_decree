package provider

// calls.go reports one record per chat-attributed provider call: what was
// sent, what the provider said it used, local estimates beside it, and timing.
// It never affects the call itself.

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
)

// Call outcomes.
const (
	CallOK       = "ok"
	CallError    = "error"
	CallCanceled = "canceled"
)

// CallTag attributes one call to the chat work that made it.
type CallTag struct {
	ChatID     string
	Purpose    string // reply | party | universe | keepalive | image_prompt | guided
	Operation  string // send | regenerate | continue (replies)
	JobID      string
	Stage      string
	Members    int
	PrefixHash string
}

// CallReport is one finished provider call. Token fields under Reported come
// from the provider; Est* fields are counted locally.
type CallReport struct {
	Tag          CallTag
	ConnectionID string
	Connection   string
	Model        string

	ServedModel    string
	ServedProvider string
	ResponseID     string
	FinishReason   string
	CacheKey       string
	Status         string
	Error          string

	StartedAt  int64
	DurationMs int64
	// FirstTokenMs is the wait for the first reply or reasoning text (0 = none
	// arrived).
	FirstTokenMs int64

	Reported          *api.Usage
	EstPromptTokens   int
	EstCompletionToks int
	// EstCostUSD prices the call from the model catalog at call time (nil =
	// unknown price).
	EstCostUSD *float64

	// Request is the body as sent; it carries no credentials.
	Request json.RawMessage
}

type callTracker struct {
	m        *Manager
	ctx      context.Context
	start    time.Time
	report   CallReport
	reply    strings.Builder
	messages []api.Message
	protocol string
	tokName  string
	done     bool
}

func (m *Manager) trackCall(ctx context.Context, req OpenChatRequest, target upstreamTarget, apiReq *api.Request) *callTracker {
	if m.onCall == nil || req.Tag.ChatID == "" {
		return nil
	}
	now := time.Now()
	t := &callTracker{
		m:        m,
		ctx:      context.WithoutCancel(ctx),
		start:    now,
		messages: req.Messages,
		protocol: target.apiRow.Protocol,
		tokName:  target.connection.Tokenizer,
		report: CallReport{
			Tag:          req.Tag,
			ConnectionID: target.connection.ID,
			Connection:   target.connection.Name,
			Model:        target.connection.Model,
			CacheKey:     req.PromptCacheKey,
			StartedAt:    m.clock().UTC().UnixMilli(),
		},
	}
	apiReq.OnBody = func(body []byte) { t.report.Request = append(json.RawMessage(nil), body...) }
	return t
}

// callStatus classifies a failed call: the caller stopping it is not a
// provider error.
func callStatus(ctx context.Context) string {
	if ctx != nil && ctx.Err() != nil {
		return CallCanceled
	}
	return CallError
}

func (t *callTracker) observe(ev api.StreamEvent) {
	if t == nil || (ev.Kind != "text" && ev.Kind != "reasoning") {
		return
	}
	if t.report.FirstTokenMs == 0 {
		t.report.FirstTokenMs = max(1, time.Since(t.start).Milliseconds())
	}
	t.reply.WriteString(ev.Text)
}

// finish emits the report once.
func (t *callTracker) finish(stream *api.ChatStream, status string, err error) {
	if t == nil || t.done {
		return
	}
	t.done = true
	r := &t.report
	r.Status = status
	if err != nil {
		r.Error = err.Error()
	}
	r.DurationMs = time.Since(t.start).Milliseconds()
	if stream != nil {
		r.ResponseID = stream.ResponseID
		r.FinishReason = stream.FinishReason
		r.ServedModel = stream.ServedModel
		r.ServedProvider = stream.ServedProvider
		r.Reported = stream.Usage
	}
	counter := t.m.tok.ForConnection(t.tokName, r.Model)
	for _, msg := range t.messages {
		r.EstPromptTokens += counter.Count(msg.Content)
	}
	r.EstCompletionToks = counter.Count(t.reply.String())
	r.EstCostUSD = t.m.estimateCost(t.protocol, *r)
	t.m.onCall(t.ctx, *r)
}

// estimateCost prices one call from the model catalog, using provider token
// counts when present and local estimates otherwise. A call that never
// reached output (error before usage) is not priced.
func (m *Manager) estimateCost(protocol string, r CallReport) *float64 {
	if m.models == nil || (r.Status == CallError && r.Reported == nil) {
		return nil
	}
	entry, ok := m.models.LookupHint(protocol, r.Model)
	if !ok || entry.InputCostPerToken == nil || entry.OutputCostPerToken == nil {
		return nil
	}
	in, out, read, write := r.EstPromptTokens, r.EstCompletionToks, 0, 0
	if u := r.Reported; u != nil {
		in, out, read, write = u.PromptTokens, u.CompletionTokens, u.CacheReadTokens, u.CacheCreationTokens
	}
	price := *entry.InputCostPerToken
	readPrice, writePrice := price, price
	if entry.CacheReadInputTokenCost != nil {
		readPrice = *entry.CacheReadInputTokenCost
	}
	if entry.CacheCreationInputTokenCost != nil {
		writePrice = *entry.CacheCreationInputTokenCost
	}
	cost := float64(max(0, in-read-write))*price + float64(read)*readPrice +
		float64(write)*writePrice + float64(out)**entry.OutputCostPerToken
	return &cost
}
