# Companion operations

**Purpose.** Run the compression sidecar, understand its ports/models, and diagnose readiness without confusing it with the application server.

## Run

```bash
python compressor_server.py --host 127.0.0.1 --port 8099 --device cpu --preload mbert
```

- `--host` defaults to loopback (`127.0.0.1`); non-loopback binds log a warning because the sidecar has no auth or TLS.
- `--port` defaults to 8099; `--device` is `cpu` or `cuda`; `--preload` is repeatable (models otherwise load on first request).
- `CHRONICLES_SHUTDOWN_TOKEN=<token>` in the environment enables `POST /shutdown`; absent/empty disables the endpoint (403); the token is never passed on argv.
- Model aliases: `default` and `mbert` resolve to `microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank`; full model ids are accepted.
- Loading and inference are serialized under one lock per sidecar; models are cached per `(model, quantize)` pair.

## Ports and protocol

- **8099** is the compression sidecar: plain loopback HTTP with `/health`, `/compress`, `/shutdown`, and an informational `/`. It is not the UI; open the server port (default 8080) in a browser.
- A browser TLS handshake against the plain-HTTP port receives a short JSON 400 notice (the browser may still show a protocol error).
- Contract details live in [protocol.md](protocol.md): `/health` separates liveness from readiness; `/compress` clamps rate and caps body size; `/shutdown` requires the launch token.

## Server-managed mode

- Defaults for autolaunch, listen address, and port live in `server/defaults/configs/app.jsonc` under `app.companion` (`autolaunch`, `listen`, `port`).
- When launched by the server, the supervisor passes `--host`/`--port`, supplies a random `CHRONICLES_SHUTDOWN_TOKEN` environment variable, probes `/health`, restarts on liveness failure with backoff, leaves a loading sidecar alone, replaces one whose runtime import failed, and sends `POST /shutdown` on exit. On Windows the child is bound to a kill-on-close job object.
- External sidecars are never killed or shut down; set `app.companion.autolaunch: false` when another process manages the companion.
- Server compression runs while the companion endpoint is healthy and waits otherwise; profile/server compression policy is owned by the server ([../../server/docs/companion.md](../../server/docs/companion.md)).

## Troubleshooting

- Log says `companion: exited` or repeated restarts: read the child's stderr above that line (missing module, model download failure, port in use). The supervisor never kills a healthy-but-loading process.
- `/health` returns `ready: false`: inspect the `error` field; fix the Python environment with the setup scripts; the server picks it up within a few minutes.
- Endpoint override: set `compression.server.endpoint` and run with `app.companion.autolaunch: false`.

## Invariants

- Loopback by default; no authentication or TLS on the sidecar boundary.
- `/health` never blocks on model loading.
- Only the launch process holding the shutdown token may stop a server-managed sidecar.

## Future hooks

- **D-170** eviction/preload/device policy (`--preload`, resident model limits, LRU) belongs to this CLI and server supervision.
- **D-087** packaging may ship a frozen/embedded runtime; the protocol stays identical.
