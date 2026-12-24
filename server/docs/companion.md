# Companion supervision and compression service

**Purpose.** Supervise the optional Python LLMLingua-2 compression sidecar over loopback and use it (or the heuristic fallback) to write chat `compressed_text`. Companion absence degrades compression quality; it never blocks server boot or chat.

## Sidecar contract (details in [../../companion/docs/protocol.md](../../companion/docs/protocol.md))

- Loopback HTTP server: `GET /health` reports liveness and readiness separately; `POST /compress` takes text/model/quantize and returns compressed text; `POST /shutdown` requires the per-launch token. No auth/TLS on loopback; non-loopback binds are refused or warned.
- Models load lazily and cache per (model, quantize); inference is serialized per sidecar; readiness is false with an explicit error when Python/llmlingua/model is unavailable.

## Server supervision

- Startup is asynchronous: Python and venv resolution and launch never block listening. Probes prefer explicit config -> configured/default venv -> platform python -> `python3/python`, verifying the `llmlingua` import with a timeout.
- The supervisor probes `/health` periodically, separates liveness (restartable) from readiness (never kill a running-but-unready process), applies startup grace and restart backoff, launches with a random shutdown token passed by environment (`CHRONICLES_SHUTDOWN_TOKEN`, never argv), and cleans up via job object on Windows; external sidecars are never killed or shut down.
- Controls (`StartManaged`/`StopManaged`/`RestartManaged`), the periodic loop step, and `Healthy` probes share one operation lock so launches never duplicate, probes are single-flight, and Close blocks in-flight steps without post-Close status overwrites.
- One status owner: supervisor, compressor service, degraded banner, and admin controls read one health/status model (no per-profile duplicate health caches).

## Compression service

- Ownership: the administrator sets up the server engine and offers it (app `compression.server.enabled`, Admin > Compression server); each profile opts in or out (`use_server`, `server_profile: off`); the server engine runs only when both are on. The browser engine is the profile's own choice, needs nothing from the administrator, and is primary when enabled, with the server engine as the optional fallback. It ships off because it downloads a large model. This fits both a small host serving laptop browsers and a single local app, where the one user is also the administrator. Scope limits (`allowed_profiles`, custom rate range) apply only while the server engine is on for that profile.
- Server compression policy is system-owned (D-170); the profile owns compression opt-in, allowed server options, scan thresholds, and the priority-ordered `compression.engines` registry (`{id, enabled}` entries, `server|browser`); server engine settings stay at app `compression.server.*`. The per-space coordinator scans existing chat DBs, skips leased/source-empty candidates, and offers candidates in registry order. It acquires `AcquireCompressionLease` under the selected engine owner, calls providers outside chat sessions, writes through `WriteCompressed(..., model)`, and always releases the lease; stale CAS writes are no-ops and per-chat failures do not fail other chats. The server is the terminal fallback: it handles candidates when no higher-priority browser engine is ready. With browser first, a ready browser poll makes the scan defer candidates for the browser claim route; a browser-only registry does no work until a browser session is ready. With server first, browser claims are disabled while the server engine is on. The server switches (app `compression.server.enabled: false`, profile `use_server: false`, `server_profile: off`) turn off only the server entry; arbitration skips it, so an enabled browser entry behind it may claim. All-engines-off performs no compression. Provider selection uses the companion when healthy (an empty `compression.server.endpoint` resolves to the app companion listen/port endpoint), else the pure-Go heuristic. Disabling does not clear stored compressed text (explicit clear/row edits do).
- Browser claim protocol: `/compression/claim` re-resolves the effective profile config and returns `enabled:false` with no claims unless browser is the first enabled registry engine after the server switches apply. Clients stop polling on `enabled:false`. Successful claims use owner `browser:<session_id>` and the same free/expired lease and CAS rules; a live foreign lease is never preempted. Session IDs are trimmed and limited to 128 bytes, and each open space retains at most 256 recent readiness sessions for the two-minute readiness window; `Space` owns this map independent of worker startup/shutdown. The scan resolves config once per tick while each claim resolves it independently, so a profile order change racing an already-running scan/claim is best-effort; leases still prevent competing writes and are not preempted. The adapter wakes on profile/compression changes and coalesced chat mutations (`Space.EnqueueCompression`) and closes before the chat DB/store on space close.
- Companion health is cached with a short TTL for the service; operator setup commands (venv/uv/cuda setup, setup-check) are available.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Sidecar protocol and script | companion folder | health, compress, shutdown |
| Process resolution, launch, supervision, status | server companion manager | async boot, one status model |
| Compression scheduling and writes | compressor service (system policy) + per-space worker adapter | lease + CAS on source; model persisted; no chat session held across provider call |
| Health page and admin controls | admin + companion manager | reuse the same status model |

## Invariants

- Companion failure or unavailability never blocks boot, chat, or prompt assembly; the heuristic fallback is always available.
- Only one health/status owner; probes never kill a healthy-but-loading process.
- Compression writes are single-writer via lease and compare-and-swap and never overwrite edited text.
- Sidecar listens on loopback unless explicitly configured; shutdown requires the token.

## Failure modes

- Python/llmlingua missing -> status degraded with reason; setup instructions; heuristic fallback.
- Sidecar crash or hang -> supervisor restarts with backoff; running requests fail over to heuristic.
- Lease lost or stale -> write rejected; next scan retries.
- Health endpoint unready -> no restart until grace expires; status shows loading/error.

## Future hooks

- Companion sidecar model residency/eviction policy (allowed models, max resident, LRU/preload/device) owned by the companion manager; currently only `--preload`/`--device` flags and a lazy per-model cache exist.
- **D-087** packaging options (embedded Python, venv zip, frozen exe).
- Browser compression execution and claim/write/release routes are implemented; follow-up constraints and residuals live in `../../docs/plans/backlog.md`.
