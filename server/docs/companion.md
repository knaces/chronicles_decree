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

- Server compression policy is system-owned (D-170); the profile owns the compression opt-in, allowed per-user server options, and scan thresholds. The server fallback runs as one per-space coordinator/adapter (`space/compress_worker.go`) over chat wrappers: iterates registered chats with existing DB files, calls `chat.Manager.ScanCompressed` with `compress.SelectScan` policy, skips leased/source-empty candidates, acquires `AcquireCompressionLease` (session released before provider call), calls provider outside any chat session, writes via `WriteCompressed(..., model)` (model `heuristic` for heuristic provider, else configured model persisted to `compressed_model`), and always releases the lease (CAS stale write is a no-op); per-chat errors skip/continue without failing other chats. Provider selection: companion when healthy (an empty `compression.server.endpoint` resolves to the app companion listen/port endpoint), else pure-Go heuristic. `off`/scope opt-out disables scanning; disabling never auto-clears stored compressed text (cleared only by explicit `ClearChatCompression`/row edits; `ClearChatCompression` lists stored compressed/lease turns via `chat.Manager.StoredCompressionTurns` and clears through `ClearCompressed`, which revokes the lease too).
- Lease protocol: server-internal with one owner (the per-space compression worker) using acquire/refresh/release; stale leases expire; the server worker is the sole lease holder and writer. Adapter resolves config per tick (`compressor.ConfigFromEffective`), wakes on profile/compression changes and coalesced chat mutation (`Space.EnqueueCompression`), and closes before the chat DB/store on space close.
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

## Dropped legacy

- Synchronous Python resolution blocking boot; duplicate health caches across supervisor/compressor/settings; profile-owned server compression fields; browser compression worker and its profile knobs/HTTP lease routes; ad hoc process management outside the supervisor.
