# Generation

## Status

current

## Scope

Provider-call execution inside one profile: job admission, queues, adaptive pools, retry, and replayable SSE job events, plus chat images, entity Imagine jobs, media storage, and the TTS seam.
Reply and command semantics are [chat-reply.md](chat-reply.md); provider protocol and transport are [providers.md](providers.md).

## Owners

`image` (driver registry, request and result guards), `media` (asset paths, MIME mapping, containment), `tts` (placeholder provider seam).

## Overview

One in-memory `JobManager` per profile owns submission, scheduling, event replay, and adaptive pools.
A job is the unit of background work: it runs on a background context, so a dropped SSE subscriber never cancels it, and a restart loses it.
The chat-wide sync stream (`/chats/{id}/sync/events`) is the display authority for an open chat; per-job events are a debug/status stream.
Image work shares the queue at the lowest priority and never enters text streaming.

## Precedence

Admission: resolve the generation -> queue-cap check and registry insert in one lock section -> `queued` event; text jobs dedupe request ids, image jobs are always new work.
Dispatch: priority desc (`PriorityText=2`, `PriorityTTS=1`, `PriorityImage=0`), then `created_at`, then id; a start needs a free target lock, API slot, connection slot, and pool memory.
Caps: global 32 and per-chat 32 from `user.config.generation`; API cap default 2; connection cap default 1; pool ceiling is the sum of matching connection caps clamped to `pool_max`.
Retry: only before the first delta and under `max_attempts`; `apperr.ErrUpstream` is terminal; 401/403 auth, 400/404/422 validation, 429/503 concurrency, other 5xx or transport errors network.
Pool key: durable base URL (or the API row id when the URL is absent or derived per request), normalized secret account, forced upstream provider, and model; connection type never splits a pool.
Pool memory: starts at the ceiling, drops to active concurrency on 429/503 (floor `min_concurrency`), holds a cooldown, increments one per success after the timer, and is evicted after one idle hour.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Job registry | `JobManager` | in-memory states, queue order, target locks, retention |
| Job kinds | `runners` table | reply, regenerate (party/follow-up are entries), continue, image, entity_image |
| Transport call | `JobManager.call` | resource acquire, retry, `throttled` event |
| Adaptive pool | `adaptivePool` / `PoolKey` | memory, cooldown, failure streak, idle prune |
| Scene image | `runImageJob` | two-step or native prompt, variants, row status |
| Entity Imagine | `StartEntityImage` / `runEntityImageJob` | gallery asset from an admission snapshot |
| Media store | `media.Store` | `<kind>/<chatID>/<name><ext>` and containment |
| Driver registry | `image.Register` / `image.Select` | closed set; no silent fallback |

## Invariants

- Queue-cap check and registry insert are one critical section; a rejected submission never leaves a job.
- A target lock is keyed by chat, member, turn, and operation; one job runs per target; API and connection slots are acquired per call and released on return, and post-processing retains only the target lock.
- Retry happens only before any delta is emitted, so a retried stream cannot duplicate visible text.
- `throttled` carries attempt, max attempts, retry-after seconds, and the network flag; terminal errors carry `apperr.Code`.
- Reply/job events carry sync identity (`turn_id`, `tmp_id`, `slot`, `target_id`, `candidate_id`, `stream_seq`, `final`); the chat stream maps TMP ids to committed ids with `turn_committed`, and per-job SSE is debug-only with display resync from `GET /chats/{id}/sync`.
- `PoolKey` ignores connection ids/types; rows without a durable URL share only within their API row; 429/503 drops capacity to current active work and never below `min_concurrency`, and success restores one slot per timer.
- Pools outlive a chat close; only an idle hour evicts a pool, so another chat keeps its learned capacity.
- Image jobs snapshot effective image settings at admission; execution never re-reads a later profile or chat edit; `JobView.ImageID` carries the image row id for chat image jobs; cancelling a running image job suppresses `image_error` and emits `cancelled` then `job_done` (row `cancelled`, empty error).
- A scene image with a raw or inspector prompt skips textgen; otherwise the text model writes the prompt and the prompt is persisted before the provider call.
- Image bytes are sniffed and must be `image/*`; a result URL is http(s), capped, redirect-limited, and refused for loopback/private targets unless the provider itself is local.
- Entity Imagine uses the profile image layer and captured generation; it writes one gallery asset tagged `generated` with the final prompt as note.
- Media paths are relative; `Abs` rejects any escape from the data root, and deleting a chat removes its asset tree.
- `tts` has no runner; a provider adapter plus a `PriorityTTS` runner is the extension point.

## Interface

- `POST /chats/{id}/reply`, `/continue`, `/regenerate` (`{after_turn_id, stages?}`), `/party/generate` (R3 entry), `/images`, `/images/{imageID}/regenerate`.
- `GET /chats/{id}/jobs`, `/jobs/{jobID}`, `/jobs/{jobID}/events` (debug; `after` or `Last-Event-ID`), `POST /jobs/{jobID}/cancel`, `/jobs/clear`, `/jobs/cancel-active`, `GET /generation/limits`.
- `POST /characters/{id}/images/generate`, `POST /universes/{name}/images/generate`, `GET /jobs/{jobID}` for chatless entity jobs.
- `JobManager` `StartReply` / `StartContinue` / `StartRegenerate` / `StartParty` / `StartImage` / `RegenerateImage` / `StartEntityImage`; `Subscribe`; `WaitJob`.
- `media.Store` `Write` / `WriteBatch` / `Delete` / `DeleteChat` / `Abs`; `image.Select`; `tts.Provider`.
- Job events: `queued`, `start`, `delta`, `reasoning`, `retract`, `done`, `party_start`, `party_delta`, `party_retract`, `party_reasoning`, `party_done`, `party_error`, `image_start`, `image_done`, `image_error`, `throttled`, `cancelled`, `error`, `snapshot`, `job_done`.

## Failure modes

- A full global or chat queue -> `apperr.ErrQueueFull` (`429`) with the rejecting limit; a duplicate text request id returns the retained job.
- A busy target queues behind the running job instead of starting; cancelling a queued job runs its cancelled hook and publishes terminal events.
- Provider auth or validation failures are terminal; upstream, malformed, or empty replies fail the job; the reply path keeps the user turn.
- A stalled stream closes at the transport idle cap; a job stream disconnect leaves the job running and replayable.
- Restart marks `queued|generating` image rows `interrupted`; all in-memory jobs are lost.
- Missing or non-image image connection -> `apperr.ErrNotConfigured`; an unauthenticated public target is rejected before the call.
- A driver that cannot serve the requested mode -> `image.Select` error; there is no fallback driver.
- A result URL that resolves local, a non-image body, or an oversized download -> provider error; no media asset is stored.
- An image media write or row update failure sets the row `error` and publishes `image_error`; an entity gallery write failure fails the job.
