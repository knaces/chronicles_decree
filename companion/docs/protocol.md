# Companion sidecar protocol

**Purpose.** A small loopback HTTP service that compresses prompt text with LLMLingua-2 and reports its own readiness. The server supervises it; operators may also run it externally.

## Endpoints

| Route | Contract |
|---|---|
| `GET /health` | Liveness always returns 200 JSON: `{status: "ok"\|"not_ready", ready, models, default, error?}`. `ready` is false until the one-time `llmlingua` import succeeds, when Python is below 3.10, or while otherwise unavailable; the first poll triggers the import attempt and caches the outcome. |
| `POST /compress` | JSON `{text, rate?, model?, quantize?, force_tokens?, drop_consecutive?}` -> 200 `{text, model, quantize}`. `text` is required; `rate` defaults to 0.65 and clamps to 0.1..0.95; `model` defaults to the mbert model (aliases `default`/`mbert`/`mbert-base`); `quantize` is `auto\|int8\|fp16` (default `auto`); `force_tokens` is a list of strings preserved verbatim (default punctuation/pronoun/negation set; matched exactly, including case, at most 100); `drop_consecutive` is a bool (default true). 400 on invalid input, 503 `{error}` while the runtime import has not succeeded or the model is loading, 500 on model load or inference failure. |
| `POST /shutdown` | Requires the launch `X-Shutdown-Token`; the launch token is supplied by the `CHRONICLES_SHUTDOWN_TOKEN` environment variable (never argv); empty/absent disables the endpoint (403). |

## Behavior

- Pure-Python threaded loopback server; non-loopback binds are allowed but warned (no authentication or TLS). TLS ClientHello or unknown paths get a short explanatory JSON response.
- Import-once readiness: `llmlingua` is imported at most once per process, under a lock, lazily on the first `/health` poll or `/compress` request; startup warms it in a background thread after the bind. A failed import stays not-ready until the process is replaced, so `/compress` answers 503 instead of failing per request.
- Model cache keyed by (model, quantize): the first request for a model starts loading it in the background and answers 503 until it is ready, so no request waits for a download and a model is built once under concurrent requests. A failed load answers one 500 and the next request loads again. Construction and inference are serialized. Optional quantize modes (int8/fp16).
- Readiness false when Python is below the preferred range (3.10-3.12) or `llmlingua` is missing, with an explicit error string in `/health`.

## Invariants

- `/health` never blocks on model loading and always answers 200; liveness and readiness are distinct.
- `/compress` answers 503, never a 500 from the runtime import, while the import has failed or the model is loading; model load and inference failures keep the 500 path.
- `/compress` never mutates state outside its model cache; one request at a time per sidecar.
- Shutdown requires the token from the launch environment; absent token -> disabled endpoint, never an open shutdown; the token never appears in process arguments.

## Future hooks

- D-170 eviction/preload/device options (`--preload`, model resident limits, LRU) belong here and in supervisor launch arguments.
- D-087 packaging may ship a frozen/embedded runtime; the protocol stays identical.
