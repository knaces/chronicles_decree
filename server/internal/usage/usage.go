// Package usage owns the provider call ledger (llm_call), kept in each chat and,
// for calls that belong to no chat, in the profile: one row
// per call with what the provider reported, local estimates, timing, and the
// request body of recent calls. It is diagnostic data: a failed write is
// logged and dropped, never surfaced to the reply that made the call.
package usage

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sort"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// keepRequests is how many of a chat's newest stored request bodies are kept.
const keepRequests = 100

// listLimit bounds the calls returned with one chat overview.
const listLimit = 500

const writeTimeout = 5 * time.Second

// Call is one recorded provider call. Token counts are provider-reported
// only when Reported is true; Est* fields are always counted locally.
type UsageCall struct {
	ID             string `json:"id"`
	CreatedAt      int64  `json:"created_at"`
	Purpose        string `json:"purpose"`
	Operation      string `json:"operation,omitempty"`
	JobID          string `json:"job_id,omitempty"`
	Stage          string `json:"stage,omitempty"`
	Members        int    `json:"members,omitempty"`
	ConnectionID   string `json:"connection_id"`
	Connection     string `json:"connection"`
	Model          string `json:"model"`
	ServedModel    string `json:"served_model,omitempty"`
	ServedProvider string `json:"served_provider,omitempty"`
	ResponseID     string `json:"response_id,omitempty"`
	FinishReason   string `json:"finish_reason,omitempty"`
	PrefixHash     string `json:"prefix_hash,omitempty"`
	CacheKey       string `json:"cache_key,omitempty"`
	Status         string `json:"status"`
	Error          string `json:"error,omitempty"`
	DurationMs     int64  `json:"duration_ms"`
	FirstTokenMs   int64  `json:"first_token_ms,omitempty"`

	Reported         bool     `json:"reported"`
	CacheReported    bool     `json:"cache_reported"`
	PromptTokens     int      `json:"prompt_tokens"`
	CompletionTokens int      `json:"completion_tokens"`
	CacheReadTokens  int      `json:"cache_read_tokens"`
	CacheWriteTokens int      `json:"cache_write_tokens"`
	ReasoningTokens  int      `json:"reasoning_tokens"`
	CostUSD          *float64 `json:"cost_usd,omitempty"`

	EstPromptTokens     int      `json:"est_prompt_tokens"`
	EstCompletionTokens int      `json:"est_completion_tokens"`
	EstCostUSD          *float64 `json:"est_cost_usd,omitempty"`

	// What picture and speech calls are billed by.
	Images       int     `json:"images,omitempty"`
	InputChars   int     `json:"input_chars,omitempty"`
	AudioSeconds float64 `json:"audio_seconds,omitempty"`

	// RawUsage is the provider's usage object as received.
	RawUsage json.RawMessage `json:"raw_usage,omitempty"`
}

// Totals sums a set of calls. Provider token sums cover only the calls that
// reported usage (ReportedCalls); estimates cover every call.
type UsageTotals struct {
	Calls    int `json:"calls"`
	Errors   int `json:"errors"`
	Canceled int `json:"canceled"`

	ReportedCalls    int `json:"reported_calls"`
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	CacheReadTokens  int `json:"cache_read_tokens"`
	CacheWriteTokens int `json:"cache_write_tokens"`
	ReasoningTokens  int `json:"reasoning_tokens"`
	// CachePromptTokens is the prompt total of calls that reported a cache
	// field: the denominator of the cache hit rate.
	CachePromptTokens int `json:"cache_prompt_tokens"`

	EstPromptTokens     int `json:"est_prompt_tokens"`
	EstCompletionTokens int `json:"est_completion_tokens"`

	Images       int     `json:"images"`
	InputChars   int     `json:"input_chars"`
	AudioSeconds float64 `json:"audio_seconds"`

	CostUSD     float64 `json:"cost_usd"`
	CostCalls   int     `json:"cost_calls"`
	EstCostUSD  float64 `json:"est_cost_usd"`
	PricedCalls int     `json:"priced_calls"`

	DurationMs      int64 `json:"duration_ms"`
	FirstTokenMs    int64 `json:"first_token_ms"`
	FirstTokenCalls int   `json:"first_token_calls"`
}

// Group is the totals of one purpose or model.
type UsageGroup struct {
	Key    string      `json:"key"`
	Totals UsageTotals `json:"totals"`
}

// Overview is one chat's usage: totals, breakdowns, and the newest calls
// (newest first).
type UsageOverview struct {
	Totals    UsageTotals  `json:"totals"`
	ByPurpose []UsageGroup `json:"by_purpose"`
	ByModel   []UsageGroup `json:"by_model"`
	Calls     []UsageCall  `json:"calls"`
}

// Detail is one call with its request body (empty once aged out).
type UsageDetail struct {
	Call    UsageCall       `json:"call"`
	Request json.RawMessage `json:"request,omitempty"`
}

// Ledger records and reads the call ledger. An empty chat id everywhere means
// the calls that belong to no chat.
type Ledger struct {
	profile *storage.DB
	store   *chat.Store
	clock   func() time.Time
}

// New builds a ledger over the space's profile database and chat store.
func New(profile *storage.DB, store *chat.Store, clock func() time.Time) *Ledger {
	if clock == nil {
		clock = time.Now
	}
	return &Ledger{profile: profile, store: store, clock: clock}
}

// open returns the database that holds a chat's calls until release runs.
func (l *Ledger) open(ctx context.Context, chatID string) (db *storage.DB, release func(), err error) {
	if chatID == "" {
		return l.profile, func() {}, nil
	}
	sess, err := chat.AcquireExisting(ctx, l.store, chatID)
	if err != nil {
		return nil, nil, err
	}
	return sess.DB, func() { sess.Release() }, nil
}

// Record stores one provider call report. A chat that no longer exists is
// skipped.
func (l *Ledger) Record(ctx context.Context, report provider.CallReport) {
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	if err := l.record(ctx, report); err != nil {
		slog.Warn("usage: call not recorded", "chat", report.Tag.ChatID, "error", err)
	}
}

func (l *Ledger) record(ctx context.Context, report provider.CallReport) error {
	call := callFrom(report)
	call.ID = library.NewID()
	call.CreatedAt = report.StartedAt
	if call.CreatedAt == 0 {
		call.CreatedAt = l.clock().UTC().UnixMilli()
	}
	data, err := json.Marshal(call)
	if err != nil {
		return err
	}
	db, release, err := l.open(ctx, report.Tag.ChatID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return nil
		}
		return err
	}
	defer release()
	return db.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO llm_call (id, created_at, job_id, stage, purpose, record_json, request_json)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			call.ID, call.CreatedAt, call.JobID, call.Stage, call.Purpose,
			string(data), string(report.Request),
		); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`UPDATE llm_call SET request_json = '' WHERE request_json <> '' AND id NOT IN
			 (SELECT id FROM llm_call WHERE request_json <> '' ORDER BY created_at DESC, id DESC LIMIT ?)`, keepRequests)
		return err
	})
}

func callFrom(r provider.CallReport) UsageCall {
	out := UsageCall{
		Purpose:             r.Tag.Purpose,
		Operation:           r.Tag.Operation,
		JobID:               r.Tag.JobID,
		Stage:               r.Tag.Stage,
		Members:             r.Tag.Members,
		ConnectionID:        r.ConnectionID,
		Connection:          r.Connection,
		Model:               r.Model,
		ServedModel:         r.ServedModel,
		ServedProvider:      r.ServedProvider,
		ResponseID:          r.ResponseID,
		FinishReason:        r.FinishReason,
		PrefixHash:          r.Tag.PrefixHash,
		CacheKey:            r.CacheKey,
		Status:              r.Status,
		Error:               r.Error,
		DurationMs:          r.DurationMs,
		FirstTokenMs:        r.FirstTokenMs,
		EstPromptTokens:     r.EstPromptTokens,
		EstCompletionTokens: r.EstCompletionToks,
		EstCostUSD:          r.EstCostUSD,
		Images:              r.Images,
		InputChars:          r.InputChars,
		AudioSeconds:        r.AudioSeconds,
	}
	if u := r.Reported; u != nil {
		out.Reported = true
		out.CacheReported = u.HasCacheReadSignal()
		out.PromptTokens = u.PromptTokens
		out.CompletionTokens = u.CompletionTokens
		out.CacheReadTokens = u.CacheReadTokens
		out.CacheWriteTokens = u.CacheCreationTokens
		out.ReasoningTokens = u.ReasoningTokens
		out.CostUSD = u.CostUSD
		out.RawUsage = u.Raw
	}
	return out
}

// Add folds one call into the totals.
func (t *UsageTotals) Add(c UsageCall) {
	t.Calls++
	switch c.Status {
	case provider.CallError:
		t.Errors++
	case provider.CallCanceled:
		t.Canceled++
	}
	if c.Reported {
		t.ReportedCalls++
		t.PromptTokens += c.PromptTokens
		t.CompletionTokens += c.CompletionTokens
		t.CacheReadTokens += c.CacheReadTokens
		t.CacheWriteTokens += c.CacheWriteTokens
		t.ReasoningTokens += c.ReasoningTokens
	}
	if c.CacheReported {
		t.CachePromptTokens += c.PromptTokens
	}
	t.EstPromptTokens += c.EstPromptTokens
	t.EstCompletionTokens += c.EstCompletionTokens
	t.Images += c.Images
	t.InputChars += c.InputChars
	t.AudioSeconds += c.AudioSeconds
	if c.CostUSD != nil {
		t.CostUSD += *c.CostUSD
		t.CostCalls++
	}
	if c.EstCostUSD != nil {
		t.EstCostUSD += *c.EstCostUSD
		t.PricedCalls++
	}
	t.DurationMs += c.DurationMs
	if c.FirstTokenMs > 0 {
		t.FirstTokenMs += c.FirstTokenMs
		t.FirstTokenCalls++
	}
}

// calls reads every recorded call of a chat, newest first.
func (l *Ledger) calls(ctx context.Context, chatID string) ([]UsageCall, error) {
	db, release, err := l.open(ctx, chatID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return []UsageCall{}, nil
		}
		return nil, err
	}
	defer release()
	out := []UsageCall{}
	err = db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT record_json FROM llm_call ORDER BY created_at DESC, id DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var data string
			if err := rows.Scan(&data); err != nil {
				return err
			}
			var c UsageCall
			if err := json.Unmarshal([]byte(data), &c); err != nil {
				return err
			}
			out = append(out, c)
		}
		return rows.Err()
	})
	return out, err
}

// recentReplies is how many of the newest replies LargestReplyTx looks at.
const recentReplies = 20

// LargestReplyTx returns the longest of a chat's newest replies in tokens,
// thinking included. The local estimate counts where the provider reported
// nothing or less.
func LargestReplyTx(ctx context.Context, tx storage.Tx) (int, error) {
	var largest int
	err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(MAX(
		COALESCE(json_extract(record_json, '$.completion_tokens'), 0),
		COALESCE(json_extract(record_json, '$.est_completion_tokens'), 0))), 0)
		FROM (SELECT record_json FROM llm_call WHERE purpose IN ('reply', 'party', 'universe')
			ORDER BY created_at DESC, id DESC LIMIT ?)`, recentReplies).Scan(&largest)
	return largest, err
}

// Overview summarizes one chat's calls.
func (l *Ledger) Overview(ctx context.Context, chatID string) (UsageOverview, error) {
	calls, err := l.calls(ctx, chatID)
	if err != nil {
		return UsageOverview{}, err
	}
	out := UsageOverview{Calls: calls}
	purposes, models := map[string]*UsageTotals{}, map[string]*UsageTotals{}
	add := func(m map[string]*UsageTotals, key string, c UsageCall) {
		if m[key] == nil {
			m[key] = &UsageTotals{}
		}
		m[key].Add(c)
	}
	for _, c := range calls {
		out.Totals.Add(c)
		add(purposes, c.Purpose, c)
		add(models, c.Model, c)
	}
	out.ByPurpose, out.ByModel = groups(purposes), groups(models)
	if len(out.Calls) > listLimit {
		out.Calls = out.Calls[:listLimit]
	}
	return out, nil
}

func groups(m map[string]*UsageTotals) []UsageGroup {
	out := make([]UsageGroup, 0, len(m))
	for key, t := range m {
		out = append(out, UsageGroup{Key: key, Totals: *t})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

// Totals sums one chat's calls.
func (l *Ledger) Totals(ctx context.Context, chatID string) (UsageTotals, error) {
	calls, err := l.calls(ctx, chatID)
	var out UsageTotals
	for _, c := range calls {
		out.Add(c)
	}
	return out, err
}

// Detail returns one call with its stored request body.
func (l *Ledger) Detail(ctx context.Context, chatID, callID string) (UsageDetail, error) {
	db, release, err := l.open(ctx, chatID)
	if err != nil {
		return UsageDetail{}, err
	}
	defer release()
	var data, request string
	err = db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT record_json, request_json FROM llm_call WHERE id = ?`, callID).
			Scan(&data, &request)
	})
	if errors.Is(err, storage.ErrNoRows) {
		return UsageDetail{}, apperr.NotFound("call not found")
	}
	if err != nil {
		return UsageDetail{}, err
	}
	var out UsageDetail
	if err := json.Unmarshal([]byte(data), &out.Call); err != nil {
		return UsageDetail{}, err
	}
	if request != "" {
		out.Request = json.RawMessage(request)
	}
	return out, nil
}

// Merge adds another set of totals.
func (t *UsageTotals) Merge(o UsageTotals) {
	t.Calls += o.Calls
	t.Errors += o.Errors
	t.Canceled += o.Canceled
	t.ReportedCalls += o.ReportedCalls
	t.PromptTokens += o.PromptTokens
	t.CompletionTokens += o.CompletionTokens
	t.CacheReadTokens += o.CacheReadTokens
	t.CacheWriteTokens += o.CacheWriteTokens
	t.ReasoningTokens += o.ReasoningTokens
	t.CachePromptTokens += o.CachePromptTokens
	t.EstPromptTokens += o.EstPromptTokens
	t.EstCompletionTokens += o.EstCompletionTokens
	t.Images += o.Images
	t.InputChars += o.InputChars
	t.AudioSeconds += o.AudioSeconds
	t.CostUSD += o.CostUSD
	t.CostCalls += o.CostCalls
	t.EstCostUSD += o.EstCostUSD
	t.PricedCalls += o.PricedCalls
	t.DurationMs += o.DurationMs
	t.FirstTokenMs += o.FirstTokenMs
	t.FirstTokenCalls += o.FirstTokenCalls
}
