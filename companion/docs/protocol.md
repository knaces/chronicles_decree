# Companion sidecar protocol

**Purpose.** A small loopback HTTP service that compresses prompt text with LLMLingua-2 and reports its own readiness. The server supervises it; operators may also run it externally.

## Endpoints

| Route | Contract |
|---|---|
| `GET /health` | Liveness always returns 200 JSON: `{status: "ok"|"not_ready", ready, models, default, error?}`. `ready` is false while loading or when Python/llmlingua/model is unavailable. |
| `POST /compress` | JSON `{text, model?, quantize?}` -> `{text}` compressed. Rate clamped (0.1..0.95), body capped (16 MiB), deterministic optional tokens preserved. 4xx on invalid input, 503 while not ready. |
| `POST /shutdown` | Requires the launch `X-Shutdown-Token`; the launch token is supplied by the `CHRONICLES_SHUTDOWN_TOKEN` environment variable (never argv); empty/absent disables the endpoint (403). |

## Behavior

- Pure-Python threaded loopback server; non-loopback bind is refused by default (warned if forced). TLS ClientHello or unknown paths get a short explanatory JSON response.
- Model cache keyed by (model, quantize), loaded once, inference serialized under one lock. Aliases `default`/`mbert` map to the default model; optional quantize modes (int8/fp16).
- Readiness false when Python is below the preferred range (3.10-3.12) or `llmlingua` is missing, with an explicit error string; the server's heuristic fallback always remains available.

## Invariants

- `/health` never blocks on model loading; liveness and readiness are distinct.
- `/compress` never mutates state outside its model cache; one request at a time per sidecar.
- Shutdown requires the token from the launch environment; absent token -> disabled endpoint, never an open shutdown; the token never appears in process arguments.

## Future hooks

- D-170 eviction/preload/device options (`--preload`, model resident limits, LRU) belong here and in supervisor launch arguments.
- D-087 packaging may ship a frozen/embedded runtime; the protocol stays identical.

## Dropped legacy

- None; ad hoc health checks and duplicate status caches live on the server side and are removed.
