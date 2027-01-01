---
id: cdecr_companion
kind: contract
---
# Companion protocol: server and compression sidecar

**Purpose.** A small loopback HTTP service that compresses prompt text with LLMLingua-2 and reports its own readiness. The server supervises it; operators may also run it externally.

#### Endpoints

| Route | Contract |
|---|---|
| `GET /health` | Liveness always returns 200 JSON: `{status: "ok"\|"not_ready", ready, models, default, embed, error?}` (`embed` says this build has `/embed`). `ready` is false until the runtime libraries have loaded, or when they cannot. |
| `POST /compress` | JSON `{text, rate?, model?, quantize?, force_tokens?, drop_consecutive?}` -> 200 `{text, model, quantize}`. `text` is required; `rate` defaults to 0.65 and clamps to 0.1..0.95; `model` defaults to the mbert model (aliases `default`/`mbert`/`mbert-base`/`large`); `quantize` is `auto\|int8` (both run the int8 model; `fp16` is rejected); `force_tokens` is a list of strings preserved verbatim (default punctuation/pronoun/negation set; matched exactly, including case); line breaks survive when `force_tokens` contains a newline; `drop_consecutive` is a bool (default true). 400 on invalid input or an unknown or disallowed model, 503 `{error}` while the runtime or the model is loading or unavailable, 500 on model load or inference failure. |
| `POST /embed` | JSON `{model: "small-english"\|"small-multilingual", texts, query?}` (1 to 64 texts) -> 200 `{vectors, model}`, one vector of length 1 per text. `query` marks what is searched for, which some models are told. 400 on invalid input or an unknown model, 503 `{error}` while the model is downloading or loading, 500 on load or inference failure. |
| `POST /shutdown` | Requires the launch `X-Shutdown-Token`; the launch token is supplied by the `CHRONICLES_SHUTDOWN_TOKEN` environment variable (never argv); empty/absent disables the endpoint (403). |

#### Behavior

- A loopback HTTP server; non-loopback binds are allowed but warned (no authentication or TLS). Unknown paths get a JSON 404.
- The runtime libraries load once per process, in the background after the bind. A failed load stays not-ready until the process is replaced.
- Models load on first use, or again after a resident limit unloaded them: that request answers 503 while the download and load run, so no request waits for them and a model is loaded once under concurrent requests. A failed load answers one 500 and the next request loads again.
- Loading and inference run on a worker thread, one at a time, so `/health` keeps answering.

#### Invariants

- `/health` never blocks on model loading and always answers 200; liveness and readiness are distinct.
- `/compress` answers 503 while the libraries are unavailable or the model is loading; model load and inference failures keep the 500 path.
- `/compress` never mutates state outside its model cache; one request at a time per sidecar.
- Shutdown requires the token from the launch environment; absent token -> disabled endpoint, never an open shutdown; the token never appears in process arguments.

#### Future hooks

- Residency flags (`--allow`, `--preload`, `--max-resident`) are in [operations.md](../../companion/docs/operations.md); they do not change the protocol.

refs: companion/src/server.ts, server/internal/companion/
