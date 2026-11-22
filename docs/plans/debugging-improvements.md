# Debugging Improvements Plan

Status: mostly landed (2026-11-20). Phases 1-3 landed; Phase 4's diagnostic
bundle and correlation IDs landed and the frontend error boundary landed
(FR-24/D-098), while stored-request replay stays deferred (D-083); Phase 5 job
and health visibility landed with the generation queue and activity panel. See
[foundation-hardening.md](foundation-hardening.md) FH-17 for the sequence
record.

## Goal

Answer four questions quickly, from inside the app:

1. What exactly was sent to the provider (main reply, every party reaction,
   specialized or default)?
2. Did the provider reuse its prompt cache, and if not, where did the prompt
   diverge?
3. What happened during a job (queue, attempts, stream, party phases,
   timings, errors)?
4. Can a bad result be reproduced without guessing?

Non-goals: no telemetry, no remote logging, and no secret values in any
debug surface.

## Current surface

- **Debug window** (`?window=debug`): Overview / Capture / Images / Terminal
  tabs, pre-send payload modal, per-job capture history, image lab, connection
  health probes.
- **`POST /chats/{id}/payload`**: blocks, transformed messages, request body,
  budget metrics, and (new) per-member/grouped party previews.
- **Turn details** (`?window=turn-detail`): Original / Compressed / Summary /
  Thinking / Prompt / Payload tabs; Prompt shows tokens, cache read/created,
  timing, model, job id, and stale state, and Payload renders the stored exact
  provider body when capture is on. Draft details use the same window with
  `&draft=`.
- **Context inspector**: static/scroll vs transient/volatile blocks, token
  budget, rebuild counter, per-chat context/compressor overrides.
- **Status bar + generation queue**: network/server/provider/compression
  state, active jobs, cancel actions.
- **Client terminal**: bounded HTTP/SSE/sync/navigation/error log with
  filters, follow, copy.
- **Job events**: replayable per-job SSE (`queued`, `start`, `reasoning`,
  `delta`, `done`, party events, `error`).
- **Prompt metadata**: stored per committed turn and per draft variant.

## Design clarification (party payloads)

Authoritative block order lives in `docs/plans/party-generation.md`. The
short version:

- **Party generation** and **universe generation** are separate pipelines.
  Party generation uses `party_generation`; the universe's answer to party
  uses `universe_generation`.
- Piggyback is valid only when the call's resolved connection identity
  (base URL + secret account + model) matches the universe connection and the
  pipeline's forced-specialized flag is off. A different identity always
  uses the specialized payload.
- **Party generation** piggybacks the universe payload when the call runs on
  the universe connection identity and `party_specialized` is off
  (instructions → personality/example → triggered lore → cached ScrollCache
  minus the last four continuous turns → post). A different connection, or an
  enabled `party_specialized`, uses the short format and its own identity
  cache.
- **Universe `user` mode** has no separate reaction call: party turns are
  before the user turn; `party.post_instruct` is prepended to the user post
  instructions; pacing is not inserted.
- **Universe `grouped`/`individual`** are separate calls with the party
  block wrapped by `party.header/footer`, then pacing + post; the party final
  instruction is always appended.
- Scroll caches are keyed by chat + connection identity, with activity/death
  TTLs and `prompt_cache_key` / `previous_response_id` refresh. See
  `scrollcache-identity.md`.
- The optional universe party-response connection is a profile-database
  override (profile default + per-universe row), never a card or
  shipped-defaults value.

Known gaps to record (not fixed by this plan):

- The party-settings UI now exposes the generation blocks and the connection
  `party_specialized` window; D-060 is resolved.
- Swiping keeps the committed reply visible above the carousel; D-058 is
  resolved.
- Turn details has a Thinking tab; D-059 is resolved.
- The only remaining gap is stored-request replay (D-083), which needs a
  raw-body passthrough in the provider layer.

## Phase 1 - Diagnostics quick wins - **landed 2026-11-19**

- Add a **Thinking** tab to `turn-detail`: committed `meta.extra.reasoning`,
  draft `reasons`/reasoning, with copy and character count.
- Add a **Party diff** view to the payload viewer: main prompt vs each party
  prompt, shared leading-message count, first divergence index, and a
  specialized/default badge. This makes cache behavior visible without
  reading two JSON blobs.
- Add a **cache summary** to the Prompt tab: cache read %, read/created
  tokens, prompt tokens, model, and a "cache used / no cache reported" badge.
- Add copy/download for the whole payload preview and for one party preview.
- Show the job ID and turn/draft key in turn details so a result can be
  correlated with the terminal and server logs.
- Make every error toast carry its machine code and a copy action.
- Client terminal: filter by chat/job/request ID, pause/resume, export the
  filtered log.

## Phase 2 - Persist the payloads that matter - **landed 2026-11-20**

- Add an opt-in debug setting (`user.config.debug.store_payloads`) to persist
  the exact redacted provider payload per generated turn and per party
  reaction (size-capped; never store auth headers or secret values).
- Store the payload on the turn/variant metadata so the Payload tab shows the
  real request instead of a placeholder.
- Keep a per-group bundle: main request, each party request, the specialized
  flag, and the connection/model used.
- Add retention (newest N groups or N days) and a clear-payloads action.

## Phase 3 - Cache observability - **landed 2026-11-20**

- Aggregate cache metrics per chat, turn, and party member: cache read,
  cache creation, prompt tokens, cache hit ratio, and model.
- Fingerprint the static+scroll prefix (hash + token count) and report where
  a party or specialized prompt diverges from the scene prompt.
- Warn when a party reaction reports no cache read while the scene reply did,
  with the likely cause (specialized enabled, changed prefix, provider
  minimum block size).
- Show whether the numbers came from provider usage or the local tokenizer
  estimate; never present an estimate as a cache hit.
- Add a debug toggle to force default (cache-friendly) party payloads for one
  turn without changing saved settings.

## Phase 4 - Reproducibility - **bundle + correlation landed 2026-11-20; replay deferred (D-083)**

- **Replay** a stored payload against the current connection as a dry run
  (no chat writes), with the response shown beside the original.
- Snapshot the context/prompt inputs at generation time (already partially in
  prompt metadata; extend to the block list) so a stale prompt is obvious.
- Export a diagnostic bundle: build/version, profile settings (redacted),
  chat settings, prompt/payload records, job events, client log, and server
  log excerpt. One file, safe to attach to an issue.
- Keep the existing prompt golden tests as the deterministic regression net.

## Phase 5 - Runtime visibility - **partial**

- Structured server log lines carrying request ID, job ID, chat ID, turn/draft
  key, and event name; the client terminal shows the same correlation IDs.
- Job timeline in the generation queue: queued → start → first token → done,
  attempts, retry waits, party phases, total time.
- Provider health panel: last success/error, latency, model, endpoint mode,
  and the exact error code.
- Frontend error boundary that reports the failing component and keeps the
  rest of the app usable.

## Suggested order

1. Thinking tab + Party diff + cache summary (small, immediate value).
2. Persist payloads (unlocks the real Payload tab and replay).
3. Cache aggregation/warnings.
4. Replay + diagnostic bundle.
5. Runtime correlation and job timeline polish.

## Acceptance criteria

- A bad reply can be traced to its exact request, connection, and job without
  opening the database or server console.
- A cache miss is explainable from the UI (specialized, prefix divergence, or
  provider reporting).
- A draft/committed turn shows its thinking, prompt stats, and payload from
  one window.
- A diagnostic bundle contains no secret values and can be attached to an
  issue.
