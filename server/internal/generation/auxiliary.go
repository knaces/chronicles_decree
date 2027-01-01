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
// connection it calls; Target names another connection instead.
type AuxChatRequest struct {
	ChatID         string
	Purpose        string // usage tag
	Target         *ResolvedConnection
	Messages       []api.Message
	PromptCacheKey string
	Breakpoints    scroll.BreakpointPolicy
	MaxTokens      *int
}

// AuxChatResult is the terminal result of one auxiliary call. The response id
// is never recorded into scroll.
type AuxChatResult = provider.ChatResult

// auxLease is the admission occupancy of one auxiliary call while in flight, or
// of a job between its admission and its start.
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
	connectionID, hint, err := m.resolveAuxiliaryTarget(ctx, req)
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
		Tag:            provider.CallTag{ChatID: req.ChatID, Purpose: req.Purpose},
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
	return result, nil
}

// resolveAuxiliaryTarget resolves the request's connection and its admission
// hint: the named target, or the chat's scene connection through the same
// resolver the reply pipeline uses.
func (m *Manager) resolveAuxiliaryTarget(ctx context.Context, req AuxChatRequest) (string, AdmissionHint, error) {
	if req.Target != nil {
		return req.Target.ConnectionID, connectionHint(*req.Target), nil
	}
	if m.opts.ConnectionResolver == nil {
		return "", AdmissionHint{}, apperr.NotConfigured("generation: connection resolver is not configured")
	}
	resolved, err := m.opts.ConnectionResolver(ctx, ConnectionQuery{
		ChatID:   req.ChatID,
		CallKind: CallScene,
	})
	if err != nil {
		return "", AdmissionHint{}, err
	}
	if resolved.ConnectionID == "" {
		return "", AdmissionHint{}, apperr.NotConfigured("generation: no scene connection for chat " + req.ChatID)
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
	m.wg.Add(1)
	return m.occupyLocked(hint, pool), nil
}

// occupyLocked counts one call against the limits its headroom check passed.
// Caller holds m.mu since that check.
func (m *Manager) occupyLocked(hint AdmissionHint, pool *poolState) auxLease {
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
	return lease
}

// vacateLocked ends what occupyLocked counted. Caller holds m.mu.
func (m *Manager) vacateLocked(lease auxLease) {
	if m.auxCount > 0 {
		m.auxCount--
	}
	releaseCount(m.auxConnCounts, lease.connBucket)
	releaseCount(m.auxAPICounts, lease.apiID)
	if lease.pool != nil && lease.pool.active > 0 {
		lease.pool.active--
	}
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
	m.vacateLocked(lease)
	m.notifyCapacityLocked()
	m.wg.Done()
}
