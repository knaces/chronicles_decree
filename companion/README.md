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

The setup scripts do the same thing with interpreter checks and an import
verification, and are the supported path:

**Packaged Windows build (no PowerShell policy needed):**

```bat
setup-companion.cmd
```

That wrapper (next to `chronicles-server.exe`) runs the installer built into the
binary. The flags work directly too:

```bat
chronicles-server.exe -companion-setup              :: create/repair companion\.venv
chronicles-server.exe -companion-setup-check        :: diagnose only, exit 1 when not ready
chronicles-server.exe -companion-setup -companion-uv
chronicles-server.exe -companion-setup -companion-cuda
chronicles-server.exe -companion-setup -companion-force
```

A packaged build ships the companion **source** but no Python environment: run
the installer once per install. It creates `companion/.venv` beside the script.
If you put the venv somewhere else (`-companion-venv`, `setup-windows.ps1
-VenvDir`, or a read-only install directory), either set `app.companion.venv`
in `<data>/defaults/configs/app.json` so the server probes that directory, or
set `app.companion.python` to an interpreter path. Startup logs the resolved
script and interpreter, so a mismatch is visible without guessing.

Because the logic is Go code in the signed binary, it does not need
`Set-ExecutionPolicy`, an elevated shell, or a script host — which is what makes
it the deployment path. Linux/macOS use the same flag:

```bash
./chronicles-server -companion-setup-check   # diagnose only
./chronicles-server -companion-setup         # create/repair companion/.venv
```

The PowerShell script remains a convenience for development checkouts:

```powershell
# Windows (optional; requires -ExecutionPolicy Bypass on a default machine)
companion\setup-windows.ps1 -Check
companion\setup-windows.ps1            # add -Cuda for CUDA torch, -Uv for uv-managed Python
```

```bash
# Linux/macOS (alternative to the binary flag)
companion/setup.sh --check
companion/setup.sh                     # add --cuda for CUDA torch
```

### Windows

Windows is where this usually breaks, for three reasons: several Pythons are
installed at once, the Microsoft Store `python` alias answers instead of a real
interpreter, and llmlingua/torch wheels lag new Python releases (3.13 is not
covered yet). `setup-windows.ps1` handles all three:

- probes `py -3.12`, `py -3.11`, `py -3.10` and PATH interpreters, **verifying
  the reported version** (a misregistered launcher can answer `-3.10` with a
  newer build) and 64-bit;
- prefers an interpreter that can already `import llmlingua`;
- builds an isolated `companion\.venv` (so global packages cannot conflict),
  installs requirements from the CPU torch index by default (`-Cuda` switches
  to CUDA wheels), and verifies `import torch, llmlingua`;
- `-Check` prints the interpreter table and exits 1 when the venv is not
  ready; `-Force` recreates it; `-VenvDir` moves it.

The server also resolves the interpreter at startup the same way (configured
`app.companion.python` or `app.companion.venv`, then `companion/.venv`, then an
importable Python), so a repaired environment is picked up on restart. If
nothing is usable, it logs the exact remediation (install Python 3.10-3.12,
disable the Store alias) instead of a bare `exec` failure. Set
`app.companion.python` only when you want to force a specific interpreter;
`app.companion.venv` is the directory form.

A bundled installer (embeddable Python + prebuilt venv) is deferred as D-087.

## If Python cannot be installed

Every fallback below is supported today; pick by effort:

| Backup | What it needs | How |
|---|---|---|
| **uv-managed Python** | `uv` only (no admin, no system change) | `companion\setup-windows.ps1 -Uv` — uv downloads CPython 3.12, builds the venv, installs the requirements. `winget install --id astral-sh.uv` if missing. |
| **Portable Python** | A zip/embeddable Python 3.12 (`python.org` Windows embeddable, WinPython) | Unpack it, then `python -m venv companion\.venv` with that interpreter, or set `app.companion.python` to it. The venv is preferred automatically. |
| **Sidecar elsewhere** (WSL, Docker, another machine) | A Python 3.10-3.12 host | Run `compressor_server.py --host 0.0.0.0 --port 8099` there, set `app.companion.autolaunch: false`, and point `user.config.compressor.server.endpoint` at it (for example `http://192.168.1.20:8099/compress`). The endpoint is configurable per profile. |
| **No sidecar at all** | Nothing | The server heuristic (`provider: heuristic`, or `auto` with no endpoint) and the in-browser ONNX worker (on by default) both keep compressing. Set `app.companion.autolaunch: false` to stop launch attempts; the log then stays quiet. |
| **Frozen/bundled companion** | Installer work | Deferred as D-087 (PyInstaller exe or venv bundled with the Windows package). |

The companion is optional by design: a missing Python must never block the app,
which is why liveness and readiness are separate and the heuristic is always
available.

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

## Ports

- **8099** (`app.companion.port`) is the **compression sidecar**: plain HTTP,
  loopback-only, with the JSON endpoints `/health`, `/compress`, `/shutdown`,
  and a `/` info page. It is not the web UI.
- Opening `https://<host>:8099` in a browser sends a TLS handshake to a
  plaintext server: the companion answers with a JSON 400 explaining the
  mistake and logs one warning line (no binary garbage in the log). Browsers
  may still show `ERR_SSL_PROTOCOL_ERROR` because they reject a non-TLS reply.
- The web UI is served by `chronicles-server` (8080 by default, or whichever
  port/TLS flags you configured). Point the browser there.
- The bind address is configurable, but a non-loopback bind logs a warning: the
  sidecar has no authentication or TLS, so keep it on loopback or put a
  trusted proxy in front.

## Models

| Alias | Model id | Use |
|---|---|---|
| `mbert` / `default` | `microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank` | default / average machines |

Full model ids are accepted too. Browser workers use separate
transformers.js ONNX checkpoints; the settings UI keeps the two lists apart.

## Protocol

```
GET /health
-> 200 {"status":"ok"|"not_ready","ready":true|false,
        "models":["..."],"default":"...","error":"..."?}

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
live in `defaults/configs/app.json` and are sent by the Go server on every
request; omitting them here falls back to the same values.

## Go side

`defaults/configs/app.json` controls autolaunch:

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
`/health` every few seconds, and restarts the child if it exits or stops
answering. **Liveness and readiness are separate:** a companion that answers 200
with `ready: false` (for example a missing `llmlingua` install) is left running —
restarting cannot fix a Python dependency — the server logs the reason once, and
compression uses the pure-Go heuristic until the environment is fixed. After
five failed starts in a row the supervisor slows to a five-minute retry so a
broken venv cannot flood the log. On exit the server sends `POST /shutdown` with
that token, waits up to five seconds, then kills the child; on Windows the child
is also bound to a kill-on-close job object so it stops even if the server is
force-terminated. `python` may be overridden with `app.companion.python`;
otherwise the supervisor prefers `companion/.venv` and then `python`/`python3`
on PATH.

The Go workers default to `http://<listen>:<port>/compress`, probe `/health`
before using the companion, and fall back to the built-in heuristic when it is
not running or not ready. Override the endpoint in **Settings → Compression →
Server-side compression** (or `user.config.compressor.server.endpoint`). Set
`autolaunch: false` when another process/service manages the companion.

If the log shows `companion: exited` or repeated restarts, the child printed its
reason above (missing module, model download failure, port in use). The
supervisor never kills a healthy process; repeated exits mean the Python
environment itself is failing.
