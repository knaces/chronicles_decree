# Companion sidecar protocol

**Purpose.** A small loopback HTTP service that compresses prompt text with LLMLingua-2 and reports its own readiness. The server supervises it; operators may also run it externally.

## Endpoints

| Route | Contract |
|---|---|
| `GET /health` | Liveness always returns 200 JSON: `{status: "ok"\|"not_ready", ready, models, default, error?}`. `ready` is false until the one-time `llmlingua` import succeeds, when Python is below 3.10, or while otherwise unavailable; the first poll triggers the import attempt and caches the outcome. |
| `POST /compress` | JSON `{text, rate?, model?, quantize?, force_tokens?, drop_consecutive?}` -> 200 `{text, model, quantize}`. `text` is required; `rate` defaults to 0.65 and clamps to 0.1..0.95; `model` defaults to the mbert model (aliases `default`/`mbert`/`mbert-base`); `quantize` is `auto\|int8\|fp16` (default `auto`); `force_tokens` is a list of strings preserved verbatim (default punctuation/pronoun set); `drop_consecutive` is a bool (default true). 400 on invalid input, 503 `{error: "not ready"}` while the runtime import has not succeeded, 500 on model load or inference failure. |
| `POST /shutdown` | Requires the launch `X-Shutdown-Token`; the launch token is supplied by the `CHRONICLES_SHUTDOWN_TOKEN` environment variable (never argv); empty/absent disables the endpoint (403). |

## Behavior

- Pure-Python threaded loopback server; non-loopback binds are allowed but warned (no authentication or TLS). TLS ClientHello or unknown paths get a short explanatory JSON response.
- Import-once readiness: `llmlingua` is imported at most once per process, under a lock, lazily on the first `/health` poll or `/compress` request; startup warms it in a background thread after the bind. A failed import stays not-ready until restart, so `/compress` answers 503 instead of failing per request.
- Model cache keyed by (model, quantize): construction and inference are serialized under one manager lock, so a model is built at most once even under concurrent first requests. Optional quantize modes (int8/fp16).
- Readiness false when Python is below the preferred range (3.10-3.12) or `llmlingua` is missing, with an explicit error string in `/health`; the server's heuristic fallback always remains available.

## Invariants

- `/health` never blocks on model loading and always answers 200; liveness and readiness are distinct.
- `/compress` answers 503, never a 500 from the runtime import, while the import has failed; model load and inference failures keep the 500 path.
- `/compress` never mutates state outside its model cache; one request at a time per sidecar.
- Shutdown requires the token from the launch environment; absent token -> disabled endpoint, never an open shutdown; the token never appears in process arguments.

## Future hooks

- D-170 eviction/preload/device options (`--preload`, model resident limits, LRU) belong here and in supervisor launch arguments.
- D-087 packaging may ship a frozen/embedded runtime; the protocol stays identical.
