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
	"chronicles-decree/server/internal/scroll"
)

// Call outcomes.
const (
	CallOK       = "ok"
	CallError    = "error"
	CallCanceled = "canceled"
)

// CallTag names the work that made one call, and its chat if it has one. A call
// without a purpose is not recorded.
type CallTag struct {
	ChatID     string
	Purpose    string // reply | draft | party | universe | keepalive | image_prompt | image | speech | music | guided | compression
	Operation  string // send | regenerate | continue (replies)
	JobID      string
	Stage      string
	Members    int
	PrefixHash string
	Build      *scroll.PromptBuild // how the prompt came about (nil = not a chat prompt)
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
	// What picture and speech calls are billed by (0 = none or unknown).
	Images       int
	InputChars   int
	AudioSeconds float64
	// EstCostUSD prices the call from the model catalog at call time (nil =
	// unknown price).
	EstCostUSD *float64

	// Request is the body as sent; it carries no credentials.
	Request json.RawMessage
}

type callTracker struct {
	m        *Manager
	ctx      context.Context // outlives the call, for writing the record
	callCtx  context.Context
	start    time.Time
	report   CallReport
	reply    strings.Builder
	messages []api.Message
	protocol string
	apiID    string
	// embedding is priced by tokens, as the model lists state prices.
	embedding bool
	// track is the listed price of the music model called; nil is none.
	track    *api.TrackPrice
	tokName  string
	cacheTTL string
	done     bool
}

func (m *Manager) trackCall(ctx context.Context, req OpenChatRequest, target upstreamTarget, apiReq *api.Request) *callTracker {
	if m.onCall == nil || req.Tag.Purpose == "" {
		return nil
	}
	now := time.Now()
	t := &callTracker{
		m:        m,
		ctx:      context.WithoutCancel(ctx),
		callCtx:  ctx,
		start:    now,
		messages: req.Messages,
		protocol: target.apiRow.Protocol,
		apiID:    target.apiRow.ID,
		tokName:  target.connection.Tokenizer,
		cacheTTL: cacheTTL(apiReq),
		report: CallReport{
			Tag:          req.Tag,
			ConnectionID: target.connection.ID,
			Connection:   target.connection.Name,
			Model:        target.connection.Model,
			CacheKey:     req.PromptCacheKey,
			StartedAt:    m.clock().UTC().UnixMilli(),
		},
	}
	m.refreshListed(t.apiID, t.protocol)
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
	r.EstCostUSD = t.m.estimateCost(t.apiID, t.protocol, t.cacheTTL, *r)
	t.m.onCall(t.ctx, *r)
}

// estimateCost prices one call from the provider's own model list, and the
// model catalog for what it leaves out, using provider token counts when
// present and local estimates otherwise. A call that failed before
// any output or usage is not priced; one that broke off later is.
func (m *Manager) estimateCost(apiID, protocol, cacheTTL string, r CallReport) *float64 {
	if m.models == nil || (r.Status == CallError && r.Reported == nil && r.EstCompletionToks == 0) {
		return nil
	}
	// The catalog lookup drops the suffix and would find the paid model.
	if isFreeModel(r.Model) {
		return new(float64)
	}
	entry, ok := m.models.Listed(apiID, r.Model).Priced(m.models.LookupHint(protocol, r.Model))
	if !ok {
		return nil
	}
	in, out, read, write := r.EstPromptTokens, r.EstCompletionToks, 0, 0
	if u := r.Reported; u != nil {
		in, out, read, write = u.PromptTokens, u.CompletionTokens, u.CacheReadTokens, u.CacheCreationTokens
	}
	cost, ok := entry.Cost(in, out, read, write, cacheTTL == api.CacheTTLLong)
	if !ok {
		return nil
	}
	return &cost
}

func isFreeModel(model string) bool {
	return strings.HasSuffix(strings.ToLower(strings.TrimSpace(model)), ":free")
}

func cacheTTL(req *api.Request) string {
	if req == nil || req.CacheControl == nil {
		return ""
	}
	return req.CacheControl.TTL
}
