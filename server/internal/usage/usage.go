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
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// keepRequests is how many of a chat's newest stored request bodies are kept.
const keepRequests = 100

// listLimit bounds the calls returned with one chat overview.
const listLimit = 500

// defaultKeepDays applies when the profile's own limit cannot be read.
const defaultKeepDays = 14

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

	// Build is how the prompt came about; nil for calls recorded before it was
	// tracked and calls without a chat prompt.
	Build *scroll.PromptBuild `json:"build,omitempty"`

	// RawUsage is the provider's usage object as received.
	RawUsage json.RawMessage `json:"raw_usage,omitempty"`

	// DetailsExpired says that the request and the error text were deleted for
	// their age. The counts, times and costs stay.
	DetailsExpired bool `json:"details_expired,omitempty"`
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
	Builds    PromptBuilds `json:"builds"`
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
	// KeepDays reads how many days requests and error texts are kept.
	KeepDays func(ctx context.Context) (int, error)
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

// cutoff is the time before which details are deleted. A limit that cannot be
// read falls back to the shipped one, so details never stay for that reason.
func (l *Ledger) cutoff(ctx context.Context) int64 {
	days := defaultKeepDays
	if l.KeepDays != nil {
		if n, err := l.KeepDays(ctx); err != nil {
			slog.Warn("usage: limit for request details not read", "error", err)
		} else if n > 0 {
			days = n
		}
	}
	return l.clock().UTC().AddDate(0, 0, -days).UnixMilli()
}

func expireTx(ctx context.Context, tx storage.Tx, cutoff int64) error {
	_, err := tx.Exec(ctx,
		`UPDATE llm_call SET request_json = '',
		 record_json = json_set(json_remove(record_json, '$.error'), '$.details_expired', json('true'))
		 WHERE created_at < ? AND json_extract(record_json, '$.details_expired') IS NULL`, cutoff)
	return err
}

// Expire deletes the requests and error texts of one chat's calls that are past
// the limit. It never touches counts, times, costs or anything outside the ledger.
func (l *Ledger) Expire(ctx context.Context, chatID string) error {
	cutoff := l.cutoff(ctx)
	db, release, err := l.open(ctx, chatID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return nil
		}
		return err
	}
	defer release()
	var due bool
	if err := db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM llm_call
			WHERE created_at < ? AND json_extract(record_json, '$.details_expired') IS NULL)`, cutoff).Scan(&due)
	}); err != nil || !due {
		return err
	}
	return db.Write(ctx, func(tx storage.Tx) error { return expireTx(ctx, tx, cutoff) })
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
	cutoff := l.cutoff(ctx)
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
		if err := expireTx(ctx, tx, cutoff); err != nil {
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
		Build:               r.Tag.Build,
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
	return l.query(ctx, chatID, allCalls)
}

const allCalls = `SELECT record_json FROM llm_call ORDER BY created_at DESC, id DESC`

func (l *Ledger) query(ctx context.Context, chatID, query string, args ...any) ([]UsageCall, error) {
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
		out, err = callsTx(ctx, tx, query, args...)
		return err
	})
	return out, err
}

func callsTx(ctx context.Context, tx storage.Tx, query string, args ...any) ([]UsageCall, error) {
	out := []UsageCall{}
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return out, err
		}
		var c UsageCall
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return out, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// JobDetails returns the newest calls of one job, with their requests, newest
// first.
func (l *Ledger) JobDetails(ctx context.Context, chatID, jobID string, limit int) ([]UsageDetail, error) {
	calls, err := l.query(ctx, chatID,
		`SELECT record_json FROM llm_call WHERE job_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, jobID, limit)
	if err != nil {
		return nil, err
	}
	return l.withRequests(ctx, chatID, calls)
}

// LastFailure returns the chat's newest call if it failed. A reply that failed
// before it began leaves no job to look for.
func (l *Ledger) LastFailure(ctx context.Context, chatID string) ([]UsageDetail, error) {
	calls, err := l.query(ctx, chatID, `SELECT record_json FROM llm_call ORDER BY created_at DESC, id DESC LIMIT 1`)
	if err != nil || len(calls) == 0 || calls[0].Status != provider.CallError {
		return nil, err
	}
	return l.withRequests(ctx, chatID, calls)
}

func (l *Ledger) withRequests(ctx context.Context, chatID string, calls []UsageCall) ([]UsageDetail, error) {
	out := make([]UsageDetail, 0, len(calls))
	for _, call := range calls {
		detail, err := l.Detail(ctx, chatID, call.ID)
		if err != nil {
			return nil, err
		}
		out = append(out, detail)
	}
	return out, nil
}

// Overview summarizes one chat's calls.
func (l *Ledger) Overview(ctx context.Context, chatID string) (UsageOverview, error) {
	if err := l.Expire(ctx, chatID); err != nil {
		return UsageOverview{}, err
	}
	calls, err := l.calls(ctx, chatID)
	if err != nil {
		return UsageOverview{}, err
	}
	out := UsageOverview{Calls: calls, Builds: summarizeBuilds(calls)}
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
	return total(calls), err
}

// TotalsTx sums the calls recorded in one profile or chat database.
func TotalsTx(ctx context.Context, tx storage.Tx) (UsageTotals, error) {
	calls, err := callsTx(ctx, tx, allCalls)
	return total(calls), err
}

func total(calls []UsageCall) UsageTotals {
	var out UsageTotals
	for _, c := range calls {
		out.Add(c)
	}
	return out
}

// Detail returns one call with its stored request body.
func (l *Ledger) Detail(ctx context.Context, chatID, callID string) (UsageDetail, error) {
	if err := l.Expire(ctx, chatID); err != nil {
		return UsageDetail{}, err
	}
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
