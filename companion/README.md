# Compression companion

A small pure-Python service that hosts LLMLingua-2 for the Chronicles Decree
Go server. The two processes talk over a **loopback HTTP port** (default
`127.0.0.1:8099`), so the Go build stays CGo-free and the Python app stays a
clean, separately deployable process.

## Install

```bash
cd companion
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS:
source .venv/bin/activate
pip install -r requirements.txt
```

`llmlingua` downloads the selected model on first use. Set `HF_HOME` (or
`TRANSFORMERS_CACHE`) if you want a fixed model cache location.

## Run

```bash
python compressor_server.py --host 127.0.0.1 --port 8099 --device cpu --preload mbert
```

- `--preload` may be repeated (`--preload mbert`); without it models load
  lazily on the first request.
- `--device cuda` uses a GPU; the default `cpu` works everywhere.
- The process binds loopback only. Do not expose it publicly.

## Models

| Alias | Model id | Use |
|---|---|---|
| `mbert` / `default` | `microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank` | default / average machines |

Full model ids are accepted too. Browser workers use separate
transformers.js ONNX checkpoints; the settings UI keeps the two lists apart.

## Protocol

```
GET /health
-> {"status":"ok","models":["..."],"default":"..."}

POST /compress
<- {"text":"...", "rate":0.65, "model":"llmlingua-2-...", "quantize":"auto",
    "force_tokens":["\n","?"], "drop_consecutive":true}
-> {"text":"compressed...", "model":"...", "quantize":"..."}

POST /shutdown
<- header X-Shutdown-Token: <token passed with --shutdown-token>
-> {"status":"shutting down"}
```

`rate` is clamped to `0.1..0.95`; empty text is a 400. Errors return JSON
`{"error":"..."}` and the Go worker leaves the turn raw. `/shutdown` is
disabled (403) when no `--shutdown-token` was supplied, so an externally
managed companion cannot be stopped by a client.

`quantize` selects the PyTorch precision for the sidecar model:
`auto` (torch default), `int8` (CPU dynamic quantization of Linear layers,
no extra dependency), or `fp16` (half weights, best on CUDA). The companion
caches one loaded instance per model+quantize pair.

`force_tokens` and `drop_consecutive` are passed straight to
`PromptCompressor.compress_prompt`. The shipped defaults
(`["\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they"]` and `true`)
live in `templates/defaults.json` and are sent by the Go server on every
request; omitting them here falls back to the same values.

## Go side

`templates/defaults.json` controls autolaunch:

```json
"app": {
  "companion": {
    "autolaunch": true,
    "listen": "127.0.0.1",
    "port": 8099
  }
}
```

With `autolaunch: true` the Go server starts this script (next to the executable
in packaged builds, or from the repo `companion/` folder in development) using
`--host`/`--port` from that block plus a random `--shutdown-token`, probes
`/health` every few seconds, and restarts the child if it exits or stays
unhealthy. On exit the server sends `POST /shutdown` with that token, waits up
to five seconds, then kills the child; on Windows the child is also bound to a
kill-on-close job object so it stops even if the server is force-terminated.
`python` may be overridden with `app.companion.python`; otherwise the supervisor
prefers `companion/.venv` and then `python`/`python3` on PATH.

The Go workers default to `http://<listen>:<port>/compress`, probe `/health`
before using the companion, and fall back to the built-in heuristic when it is
not running. Override the endpoint in **Settings → Compression → Server-side
compression** (or `user.config.compressor.server.endpoint`). Set
`autolaunch: false` when another process/service manages the companion.
