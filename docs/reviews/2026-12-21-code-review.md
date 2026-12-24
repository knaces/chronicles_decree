# General code review (2026-12-21)

Scope: current working tree across the Go server, primary Nuxt UI, companion, and packaging. The tree already contained extensive uncommitted changes; this review preserved them. Findings below are candidates for follow-up, not claimed as exhaustive verification. No tests or builds were run.

## Findings

### P2 - Browser claims can bypass configured compression engine order

`server/internal/space/compress_worker.go` (`ClaimCompression`, around line 279) claims candidates for any enabled browser engine. The server scan follows `compression.engines` order in `compressCandidate`, but the browser polling route runs independently and does not check whether an earlier enabled server engine should get the candidate first. With `server` before `browser`, browser claims can win the lease race and violate the profile's explicit priority order. Start at `compressor.EnginesFor`, `compressionWorker.compressCandidate`, and `Space.ClaimCompression`; coordinate eligibility or define registry order as server-scan-only and update the contract.

### P2 - Companion health performs the expensive readiness import inline

`companion/compressor_server.py` (`ReadinessState.ensure`, around lines 130-142) holds its lock while `_environment_check()` imports `llmlingua`; the `/health` handler calls it synchronously (around lines 312-317). A cold import can therefore block health requests, contrary to `companion/docs/protocol.md` which promises health never blocks on model/runtime loading. Start at `ReadinessState`, `warmup`, and the supervisor's health timeout; return cached/in-progress readiness while warmup owns the import.

### P2 - Linux installer does not escape values inserted into sed replacements

`packaging/linux/install.sh` (`render_unit`, around lines 103-110) interpolates install/data paths, user/group, and env-file values directly into sed replacement strings. Validation excludes `|` and newlines, but sed replacement metacharacters such as `&` and backslash remain legal and can alter the rendered unit. Start at `render_unit` and the value validation block; escape replacement values or reject the full set of unsupported characters, then check systemd-specific escaping separately.

### P2 - Stopping browser compression does not stop work already in flight

`ui/nuxtui/src/stores/compression.ts` (`pollOnce`, `processClaim`, `stop`, around lines 150-260) only clears the interval. If auth or the profile gate turns off while a claim/init/compress is underway, that run can continue inference and attempt `syncLike.write()` after stop. Claims may also remain leased until expiry. Start at the engine core and decide how stop invalidates outstanding work and releases claims; cover auth loss, gate-off, and an `enabled:false` claim response.

### P3 - Browser worker/model lifetime after gate-off is unspecified

The same `stop()` path leaves the loaded compression worker and ONNX session alive until store disposal. This may retain a large model/runtime allocation after logout or when browser compression is disabled. Decide whether stop should dispose on auth loss/gate-off or retain the worker for fast re-enable; represent those lifecycle cases separately if their intended behavior differs.

### P3 - Compression claim session identifiers are unbounded

`server/internal/httpapi/compression_routes.go` (`validateCompressionClaim`) trims `session_id` but applies no length or format limit. The value becomes a readiness-map key and part of the lease owner string in `space/compress_worker.go`. An authenticated client can supply arbitrarily long or many distinct values. Start at validation, readiness tracking, and auth/rate-limit behavior; set a bounded contract (the UI currently uses `crypto.randomUUID()`) and consider pruning/capping session entries.

### P3 - Worker post failures leave pending client entries behind

`ui/nuxtui/src/compression/client.ts` adds pending init/compress/health entries before calling `postMessage()`. A synchronous `postMessage()` exception can reject the call while leaving its entry in the pending set/map. Start at `post()` and the three request methods; make registration and send failure cleanup atomic and verify behavior for a terminated worker.

## Review notes

- The repository contains `archive/` and companion `.venv` content. The former appears to be intentional historical UI material; the latter is generated environment content and should remain ignored/untracked. Check `git ls-files` before any cleanup rather than deleting by directory name.
- An apparent container `--data` mismatch was checked and excluded: Go's `flag` parser accepts both `-data` and `--data`.
- The review did not identify a safe source-only change to make without first resolving one of the behavior contracts above. The findings need owner-level decisions or targeted behavior verification.
