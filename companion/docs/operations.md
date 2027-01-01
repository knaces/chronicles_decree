# Companion operations

**Purpose.** Run the compression sidecar, understand its ports/models, and diagnose readiness without confusing it with the application server.

## Run

```bash
node dist/compressor_server.mjs --host 127.0.0.1 --port 8099 --preload mbert
```

- `--host` defaults to loopback (`127.0.0.1`); non-loopback binds log a warning because the sidecar has no auth or TLS.
- `--port` defaults to 8099; `--preload` is repeatable (models otherwise load on first request); `--prepare` downloads and checks the models, then exits.
- `--allow` (repeatable) limits the models served; others get 400. Default: all.
- `--max-resident <n>` unloads the least recently used model once more than `n` are loaded; 0 (default) is no limit. A new model loads before the old one is unloaded, and `--preload` loads at most `n`.
- Inference runs on the CPU, on a worker thread, one request at a time.
- `CHRONICLES_COMPANION_CACHE` sets the model folder (default `companion/models`; the server passes the folder of the [install](setup.md#where-it-is-installed)).
- `CHRONICLES_SHUTDOWN_TOKEN=<token>` in the environment enables `POST /shutdown`; absent/empty disables the endpoint (403); the token is never passed on argv.

## Models

- The same pinned ONNX builds the browser engine uses, listed in `ui/nuxtui/src/compression/manifest.ts`; both are int8.
- `default`, `mbert`, and `microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank` select the base model (about 180 MB).
- `large` and `microsoft/llmlingua-2-xlm-roberta-large-meetingbank` select the large model (about 580 MB, downloaded on first use).
- Each load compresses a fixed sample and refuses a model whose output differs.

## Ports and protocol

- **8099** is the compression sidecar: plain loopback HTTP with `/health`, `/compress`, `/shutdown`, and an informational `/`. It is not the UI; open the server port (default 8080) in a browser.
- Contract details live in [cdecr_companion](../../.chronicles_code/contracts/cdecr_companion.md).

## Server-managed mode

- Defaults for autolaunch, listen address, port, and the node path live in `server/defaults/configs/app.jsonc` under `app.companion`.
- For one run, `chronicles-decree -companion-autolaunch=false` only connects to a sidecar that is already running, and `-companion-port <n>` moves it (environment: `CHRONICLES_COMPANION_AUTOLAUNCH`, `CHRONICLES_COMPANION_PORT`). Neither is written to the configuration.
- When launched by the server, the supervisor passes `--host`/`--port`, supplies a random `CHRONICLES_SHUTDOWN_TOKEN` environment variable, probes `/health`, restarts on liveness failure with backoff, and sends `POST /shutdown` on exit. On Windows the child is bound to a kill-on-close job object.
- Server > Companion > Use the companion (`app.companion.enabled`) switches it off for good: nothing is started, looked for or logged.
- External sidecars are never killed or shut down; set `app.companion.autolaunch: false` when another process manages the companion.

## Troubleshooting

- Log says `optional compression sidecar is not installed`: run the command it shows, or switch the companion off in Server > Companion, which also ends the message.
- Log says `companion: exited` or repeated restarts: read the child's stderr above that line (port in use, model download failure).
- `/health` returns `ready: false`: inspect `error`; reinstall with `-companion-force -companion-setup`.

## Invariants

- Loopback by default; no authentication or TLS on the sidecar boundary.
- `/health` never blocks on model loading.
- Only the launch process holding the shutdown token may stop a server-managed sidecar.

## Future hooks

- A device choice (GPU inference) would be a flag here, set by server supervision.
- Node.js is not bundled; setup points to the official download when it is missing.
