# Companion supervision and compression service

**Purpose.** Supervise the optional Python LLMLingua-2 compression sidecar over loopback and use it (or the heuristic fallback) to write chat `compressed_text`. Companion absence degrades compression quality; it never blocks server boot or chat.

## Sidecar contract (details in [../../companion/docs/protocol.md](../../companion/docs/protocol.md))

- Loopback HTTP server: `GET /health` reports liveness and readiness separately; `POST /compress` takes text/model/quantize and returns compressed text; `POST /shutdown` requires the per-launch token. No auth/TLS on loopback; non-loopback binds are refused or warned.
- Models load lazily and cache per (model, quantize); inference is serialized per sidecar; readiness is false with an explicit error when Python/llmlingua/model is unavailable.

## Server supervision

- Startup is asynchronous: Python and venv resolution and launch never block listening. Probes prefer explicit config -> configured/default venv -> platform python -> `python3/python`, verifying the `llmlingua` import with a timeout.
- The supervisor probes `/health` periodically, separates liveness (restartable) from readiness (never kill a running-but-unready process), applies startup grace and restart backoff, launches with a random shutdown token, and cleans up via job object on Windows; external sidecars are never killed or shut down.
- One status owner: supervisor, compressor service, degraded banner, and admin controls read one health/status model (no per-profile duplicate health caches).

## Compression service

- Server compression policy is system-owned (D-170); browser worker knobs are profile-owned. The server fallback scans profiles' chats oldest-first, skips newest turns (`keep_turns`), short turns, and leased turns, re-checks the source before writing, and writes with compare-and-swap. Provider selection: companion when healthy, else pure-Go heuristic. `off` disables.
- Lease protocol: one owner (shared with the browser worker) with acquire/refresh/release; stale leases expire; browser and server workers never both write the same row.
- Companion health is cached with a short TTL for the service; operator setup commands (venv/uv/cuda setup, setup-check) are available.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Sidecar protocol and script | companion folder | health, compress, shutdown |
| Process resolution, launch, supervision, status | server companion manager | async boot, one status model |
| Compression scheduling and writes | compressor service (system policy) | lease + CAS on source |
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

- **D-163** non-blocking startup status surfaced to the admin (the status model is already non-blocking).
- **D-170** sidecar model residency/eviction policy (allowed models, max resident, LRU/preload/device) owned by the companion manager.
- **D-168** admin controls (restart, apply, companion controls) share the status owner.
- **D-087** packaging options (embedded Python, venv zip, frozen exe).

## Dropped legacy

- Synchronous Python resolution blocking boot; duplicate health caches across supervisor/compressor/settings; profile-owned server compression fields; ad hoc process management outside the supervisor.
