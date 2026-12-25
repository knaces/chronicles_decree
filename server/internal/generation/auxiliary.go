package generation

import (
	"context"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

// AuxChatRequest is one auxiliary (non-job) provider chat request. The call
// targets the chat's scene connection, resolved through the same connection
// resolver the reply pipeline uses, so its admission hint always matches the
// connection it calls.
type AuxChatRequest struct {
	ChatID         string
	Messages       []api.Message
	PromptCacheKey string
	Breakpoints    scroll.BreakpointPolicy
	MaxTokens      *int
}

// AuxChatResult is the terminal result of one auxiliary call. The output is
// discarded upstream; only the normalized usage and the response id are
// returned, and the response id is never recorded into scroll.
type AuxChatResult struct {
	Usage      api.Usage
	ResponseID string
}

// auxLease is the admission occupancy one auxiliary call holds while in
// flight.
type auxLease struct {
	connBucket string
	apiID      string
	pool       *poolState
}

// RunAuxiliaryChat performs one auxiliary provider call under the shared
// admission limits. It creates no durable action, job, row, event, or chat live
// action; it never queues (it drops when there is no headroom), never learns
// throttle state, and never records the response id into scroll.
func (m *Manager) RunAuxiliaryChat(ctx context.Context, req AuxChatRequest) (AuxChatResult, error) {
	if m.isClosed() {
		return AuxChatResult{}, apperr.Busy("generation manager is closed")
	}
	if len(req.Messages) == 0 {
		return AuxChatResult{}, apperr.Validation("invalid auxiliary request", "messages are required")
	}
	settings, err := m.currentProfileSettings(ctx)
	if err != nil {
		return AuxChatResult{}, err
	}
	connectionID, hint, err := m.resolveAuxiliaryTarget(ctx, req.ChatID)
	if err != nil {
		return AuxChatResult{}, err
	}
	// Hold the space pin for the call so an idle sweep cannot close the space
	// mid-call; refuse when the space is already closing.
	var release func()
	if m.opts.JobHold != nil {
		rel, ok := m.opts.JobHold()
		if !ok {
			return AuxChatResult{}, apperr.Busy("profile space is closing")
		}
		release = rel
		defer release()
	}
	lease, err := m.admitAuxiliary(hint, settings)
	if err != nil {
		return AuxChatResult{}, err
	}
	defer m.releaseAuxiliary(lease)
	// Close cancels in-flight auxiliary calls through the manager context.
	callCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(m.ctx, cancel)
	defer stop()
	callReq := provider.OpenChatRequest{
		ConnectionID:   connectionID,
		Messages:       req.Messages,
		PromptCacheKey: req.PromptCacheKey,
		Breakpoints:    req.Breakpoints,
		Overrides:      &provider.ChatOptionOverrides{MaxTokens: req.MaxTokens},
		Tag:            provider.CallTag{ChatID: req.ChatID, Purpose: "keepalive"},
	}
	var result provider.ChatResult
	if m.opts.AuxCall != nil {
		result, err = m.opts.AuxCall(callCtx, callReq)
	} else {
		if m.providers == nil {
			return AuxChatResult{}, apperr.NotConfigured("generation: provider manager is not configured")
		}
		result, err = m.providers.OpenChatOnce(callCtx, callReq)
	}
	if err != nil {
		return AuxChatResult{}, err
	}
	return AuxChatResult{Usage: result.Usage, ResponseID: result.ResponseID}, nil
}

// resolveAuxiliaryTarget resolves the chat's scene connection and the
// admission hint through the same resolver the reply pipeline uses.
func (m *Manager) resolveAuxiliaryTarget(ctx context.Context, chatID string) (string, AdmissionHint, error) {
	if m.opts.ConnectionResolver == nil {
		return "", AdmissionHint{}, apperr.NotConfigured("generation: connection resolver is not configured")
	}
	resolved, err := m.opts.ConnectionResolver(ctx, ConnectionQuery{
		ChatID:   chatID,
		CallKind: CallScene,
	})
	if err != nil {
		return "", AdmissionHint{}, err
	}
	if resolved.ConnectionID == "" {
		return "", AdmissionHint{}, apperr.NotConfigured("generation: no scene connection for chat " + chatID)
	}
	return resolved.ConnectionID, connectionHint(resolved), nil
}

// admitAuxiliary takes the shared admission occupancy for one auxiliary call
// or drops the call. It never queues and never mutates adaptive cooldown
// state; it only occupies the limits it uses.
func (m *Manager) admitAuxiliary(hint AdmissionHint, settings ProfileSettings) (auxLease, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.admitAuxiliaryLocked(hint, settings)
}

func (m *Manager) admitAuxiliaryLocked(hint AdmissionHint, settings ProfileSettings) (auxLease, error) {
	if m.closed {
		return auxLease{}, apperr.Busy("generation manager is closed")
	}
	rm := m.runningMetricsLocked()
	if capReached(rm.count, settings.APISlots) {
		return auxLease{}, apperr.Busy("no api slot headroom for an auxiliary call")
	}
	pool, busy := m.connectionHeadroomLocked(rm, hint, settings, m.nowMs())
	if busy != "" {
		return auxLease{}, apperr.Busy(busy + " for an auxiliary call")
	}
	lease := auxLease{connBucket: hint.ConnBucket, apiID: hint.APIID, pool: pool}
	if lease.pool != nil {
		lease.pool.active++
	}
	m.auxCount++
	if lease.connBucket != "" {
		m.auxConnCounts[lease.connBucket]++
	}
	if lease.apiID != "" {
		m.auxAPICounts[lease.apiID]++
	}
	m.wg.Add(1)
	return lease, nil
}

func releaseCount(counts map[string]int, key string) {
	if counts[key]--; counts[key] <= 0 {
		delete(counts, key)
	}
}

// releaseAuxiliary returns the admission occupancy of one auxiliary call. It
// releases occupancy only: no cooldown decay, no increment timer, no learning.
func (m *Manager) releaseAuxiliary(lease auxLease) {
	// Queued jobs may have been waiting for this occupancy.
	defer m.wake()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.auxCount > 0 {
		m.auxCount--
	}
	releaseCount(m.auxConnCounts, lease.connBucket)
	releaseCount(m.auxAPICounts, lease.apiID)
	if lease.pool != nil && lease.pool.active > 0 {
		lease.pool.active--
	}
	m.notifyCapacityLocked()
	m.wg.Done()
}
