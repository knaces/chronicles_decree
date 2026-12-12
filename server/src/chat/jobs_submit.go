package chat

import (
	"context"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
)

// --- Submission ---

// JobView returns the JSON-facing view of a submitted job.
func (m *Manager) JobView(job *Job) JobView { return m.jobs.view(job) }

func (m *Manager) StartReply(ctx context.Context, chatID int64, text, requestID string) (*Job, error) {
	return m.jobs.submit(ctx, chatID, JobKindReply, 0, 0, text, requestID, StageMask{})
}

// StartRegenerate enqueues the destructive regenerate primitive for a
// keep-through row.
func (m *Manager) StartRegenerate(ctx context.Context, chatID, afterTurnID int64, stages StageMask, requestID string) (*Job, error) {
	return m.jobs.submit(ctx, chatID, JobKindRegenerate, 0, afterTurnID, "", requestID, stages)
}

// StartContinue enqueues a continue job (new message after the tail). A
// user-row tail is refused: the prompt has no reply yet, so the client must
// generate instead.
func (m *Manager) StartContinue(ctx context.Context, chatID, turnID int64, requestID string) (*Job, error) {
	tail, err := m.tailTurn(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if err := continueableTail(tail); err != nil {
		return nil, err
	}
	if turnID > 0 && tail.ID != turnID {
		return nil, fmt.Errorf("%w: only the newest turn can be continued", apperr.ErrValidation)
	}
	return m.jobs.submit(ctx, chatID, JobKindContinue, 0, tail.ID, "", requestID, StageMask{})
}

// StartParty enqueues the party-block entry (R3): the regenerate runner keeps
// the current turn's primary and reruns every member plus the follow-up. There
// is no per-member target; R1 swipe covers one message.
func (m *Manager) StartParty(ctx context.Context, chatID int64, requestID string) (*Job, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if !settings.Enabled {
		return nil, fmt.Errorf("%w: party generation is disabled", apperr.ErrValidation)
	}
	// The R3 entry is selected by resolving the current primary; its default
	// mask is party plus the follow-up when enabled, so no stages are forced.
	return m.jobs.submit(ctx, chatID, JobKindRegenerate, 0, 0, "", requestID, StageMask{})
}

func (jm *JobManager) submit(ctx context.Context, chatID int64, kind string, member, turnID int64, text, requestID string, stages StageMask) (*Job, error) {
	if member < 0 {
		return nil, fmt.Errorf("%w: member must be >= 0", apperr.ErrValidation)
	}
	return jm.enqueue(ctx, jobSpec{
		chatID: chatID, kind: kind, op: OpChat, priority: PriorityText,
		member: member, turnID: turnID, text: text, stages: stages,
		requestID: requestID, dedupe: true,
	}, func() (*generation, error) {
		if member > 0 {
			return jm.m.preparePartyGeneration(ctx, chatID, member)
		}
		return jm.m.prepareGenerationFor(ctx, chatID, 0)
	})
}

// isTextKind reports whether a job kind competes for the chat's text channel.
func isTextKind(kind string) bool {
	switch kind {
	case JobKindReply, JobKindRegenerate, JobKindContinue:
		return true
	}
	return false
}

// liveTextJob returns the queued/running text job for one chat, if any.
func (jm *JobManager) liveTextJob(chatID int64) *Job {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	return jm.liveTextJobLocked(chatID)
}

// liveTextJobLocked scans the chat's jobs; callers hold jm.mu.
func (jm *JobManager) liveTextJobLocked(chatID int64) *Job {
	for _, job := range jm.byChat[chatID] {
		if job.State != JobQueued && job.State != JobRunning {
			continue
		}
		if isTextKind(job.Kind) {
			return job
		}
	}
	return nil
}

// jobSpec describes one queued job submission. enqueue owns the shared
// queue-cap check, job construction, registry insert, and the queued event.
type jobSpec struct {
	chatID    int64
	kind      string
	op        string
	priority  int
	member    int64
	turnID    int64
	text      string
	stages    StageMask
	requestID string
	imageID   int64
	// targetType overrides the target-lock type (defaults to op). Entity
	// image jobs share OpImage but must not collide with chat image rows.
	targetType   string
	entityKind   string
	entityID     int64
	entityName   string
	entityTags   []string
	entityReq    *EntityImageRequest
	entityConfig *ImageSettings
	// dedupe enables request-id reuse (text jobs). Image requests are
	// always new work.
	dedupe bool
}

// enqueue resolves the generation and inserts one queued job. The cap check
// and the insert share one lock section, so two concurrent submissions
// cannot both take the last free slot. A request id reserves an in-flight
// slot before prepare runs, so two identical requests serialize: the first
// registers the job, the second returns it (B-18).
func (jm *JobManager) enqueue(ctx context.Context, spec jobSpec, prepare func() (*generation, error)) (*Job, error) {
	requestID := strings.TrimSpace(spec.requestID)
	key := ""
	var release chan struct{}
	if spec.dedupe && requestID != "" {
		key = fmt.Sprintf("%d:%s", spec.chatID, requestID)
		for {
			jm.mu.Lock()
			if id, ok := jm.requests[key]; ok {
				if job := jm.jobs[id]; job != nil {
					jm.mu.Unlock()
					return job, nil
				}
				delete(jm.requests, key)
			}
			if wait, ok := jm.inflight[key]; ok {
				jm.mu.Unlock()
				<-wait
				continue // the leader registered the job or failed
			}
			release = make(chan struct{})
			jm.inflight[key] = release
			jm.mu.Unlock()
			break
		}
	}
	releaseInflight := func() {
		if release == nil {
			return
		}
		jm.mu.Lock()
		delete(jm.inflight, key)
		close(release)
		jm.mu.Unlock()
		release = nil
	}
	gen, err := prepare()
	if err != nil {
		releaseInflight()
		return nil, err
	}
	aux := jm.jobAux(gen)
	now := jm.now()
	jobCtx, cancel := context.WithCancel(context.Background())
	jobCtx = api.WithClientInfo(jobCtx, api.ClientInfoFrom(ctx))
	targetType := spec.op
	if spec.targetType != "" {
		targetType = spec.targetType
	}
	job := &Job{
		ID: newJobID(), RequestID: requestID, ChatID: spec.chatID, Member: spec.member,
		TurnID: spec.turnID, stages: spec.stages,
		Kind:   spec.kind, Operation: spec.op, Priority: spec.priority, Prompt: spec.text,
		State: JobQueued, Phase: "queued", CreatedAt: now,
		ctx: jobCtx, cancel: cancel, done: make(chan struct{}),
		gen: gen, pool: aux.pool, apiID: aux.apiID, connID: aux.connID,
		apiCap: aux.apiCap, connCap: aux.connCap,
		target: targetKey{ChatID: spec.chatID, Member: spec.member,
			TurnID: spec.turnID, Type: targetType},
		buffers:    map[int64]string{},
		reasoning:  map[int64]string{},
		ImageID:    spec.imageID,
		EntityKind: spec.entityKind, EntityID: spec.entityID, EntityName: spec.entityName,
		EntityTags: append([]string(nil), spec.entityTags...), EntityRequest: spec.entityReq,
		EntitySettings: spec.entityConfig,
	}
	jm.mu.Lock()
	// One text job per chat: a second reply/continue/regenerate/party is
	// refused with the live one. The client owns Stop & Send (S2 admission).
	if isTextKind(spec.kind) {
		if live := jm.liveTextJobLocked(spec.chatID); live != nil {
			jm.mu.Unlock()
			cancel()
			releaseInflight()
			return nil, fmt.Errorf("%w: %s job %s is live", apperr.ErrBusy, spec.kind, live.ID)
		}
	}
	cfg := jm.genCfgLocked()
	queuedGlobal, queuedChat := 0, 0
	for _, other := range jm.jobs {
		if other.State == JobQueued {
			queuedGlobal++
			if other.ChatID == spec.chatID {
				queuedChat++
			}
		}
	}
	if queuedGlobal >= cfg.GlobalQueueMax {
		jm.mu.Unlock()
		cancel()
		releaseInflight()
		return nil, &QueueFullError{Limit: "global_queue", RetryAfter: time.Second}
	}
	if queuedChat >= cfg.PerChatQueueMax {
		jm.mu.Unlock()
		cancel()
		releaseInflight()
		return nil, &QueueFullError{Limit: "chat_queue", RetryAfter: time.Second}
	}
	jm.jobs[job.ID] = job
	jm.byChat[spec.chatID] = append(jm.byChat[spec.chatID], job)
	jm.pending = append(jm.pending, job)
	jm.poolLocked(job.pool)
	if key != "" {
		jm.requests[key] = job.ID
		jm.requestedAt[key] = now
		// Wake a duplicate that arrived while this job was preparing; it
		// re-checks `requests` and returns this job.
		delete(jm.inflight, key)
		close(release)
		release = nil
	}
	jm.mu.Unlock()

	jm.publish(job, "queued", func(ev *JobEvent) {
		view := jm.view(job)
		ev.Job = &view
	})
	jm.signal()
	return job, nil
}

type resourceAux struct {
	pool    PoolKey
	apiID   int64
	connID  int64
	apiCap  int
	connCap int
}

func (jm *JobManager) jobAux(gen *generation) resourceAux {
	rc := gen.rc
	apiID := rc.APIID
	connID := rc.ID
	// Only a hard-pinned aggregate-router provider is a separate upstream
	// quota. A soft selector is a preference (the transport allows fallbacks),
	// so it must not split the pool and bypass the shared cap.
	provider := ""
	if rc.ProviderSticky {
		provider = rc.UpstreamProvider
	}
	pool := PoolKey{
		APIURL:   normalizeAPIURL(rc.Connection),
		Account:  jm.secretAccount(context.Background(), rc.SecretName),
		Provider: provider,
		Model:    rc.Model,
	}
	// The stored base URL is the pool identity when the row has one. A row
	// with no base URL (preset default) or a client/fixed endpoint whose URL is
	// derived per request has no durable URL, so the API row id stands in for
	// it and the ceiling can still find its connections. Equivalent `api` rows
	// with the same URL keep sharing one pool.
	if jm.m != nil && jm.m.apis != nil {
		if row, err := jm.m.apis.GetAPI(context.Background(), apiID); err == nil &&
			!usesURLIdentity(row) {
			pool.APIID = row.ID
		}
	}
	return resourceAux{
		pool: pool, apiID: apiID, connID: connID,
		apiCap:  jm.apiCap(context.Background(), apiID),
		connCap: jm.connCap(context.Background(), connID),
	}
}
