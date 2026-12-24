# Companion environment setup

**Purpose.** Prepare a compatible Python environment for the LLMLingua-2 sidecar without blocking server boot when Python or the model runtime is unavailable.

## Requirements and ownership

- Python 3.10-3.12 (64-bit) preferred: `llmlingua`, `torch`, `onnxruntime`, and `numpy` wheels lag newer releases and share an array ABI.
- Runtime packages are pinned by range in `requirements.txt` (llmlingua, onnxruntime, accelerate, transformers, numpy; torch is selected by wheel index).
- The companion folder owns its interpreter selection, setup scripts, and isolated `.venv`; the server owns interpreter resolution and process supervision ([../../server/docs/companion.md](../../server/docs/companion.md)).
- No environment ships inside the package: packaged builds ship companion source only, and setup runs once per install (D-087 covers bundled options).

## Setup paths

| Path | Use |
|---|---|
| `companion\setup-windows.ps1` | Windows checkout: `-Check`, `-Force`, `-Cuda`, `-Uv`, `-VenvDir <dir>` |
| `companion/setup.sh` | Linux/macOS checkout: `--check`, `--force`, `--cuda`, `--venv <dir>` |
| `chronicles-server -companion-setup` | Packaged/managed install (Go-owned): `-companion-setup-check`, `-companion-uv`, `-companion-cuda`, `-companion-force` |

- The setup scripts probe `py -3.12`, `py -3.11`, `py -3.10`, then PATH interpreters; verify the reported version and 64-bit architecture; prefer an interpreter that already imports `llmlingua`; create an isolated `.venv`; install requirements; and verify `import torch, llmlingua`.
- `-Check` / `--check` prints the interpreter table and exits 1 when the venv is not ready; `-Force` / `--force` recreates it; `-Cuda` / `--cuda` selects CUDA torch wheels; `-VenvDir` / `--venv` moves the environment.
- Windows setup rejects the Microsoft Store `python` alias and misregistered launchers that answer with a different version.

## Interpreter resolution (server side)

- Server precedence: explicit `app.companion.python` -> configured `app.companion.venv` -> `companion/.venv` -> platform `python` -> `python3/python`, verifying the `llmlingua` import with a timeout.
- Startup logs the resolved script and interpreter; missing or unusable Python logs exact remediation (install Python 3.10-3.12, disable the Store alias) rather than a bare exec failure.
- The sidecar is optional: liveness and readiness are separate, and turns wait uncompressed until it works.

## Fallbacks when Python cannot be installed

| Fallback | Needs | How |
|---|---|---|
| uv-managed Python | `uv` only | `setup-windows.ps1 -Uv` downloads CPython 3.12 and builds the venv |
| Portable Python | Embeddable/portable Python 3.12 | Create `companion\.venv` with it or set `app.companion.python` |
| Sidecar elsewhere | Host with Python 3.10-3.12 | Run `compressor_server.py` remotely, set `app.companion.autolaunch: false`, point `compression.server.endpoint` at it |
| No sidecar | Nothing | Use the browser engine (Settings > Compression), or no compression; set `app.companion.autolaunch: false` |
| Frozen/bundled runtime | Packaging work | Deferred as D-087 |

## Model cache

- `llmlingua` downloads the selected model on first use; set `HF_HOME` or `TRANSFORMERS_CACHE` for a fixed cache location.

## Invariants and failure modes

- Missing Python/llmlingua/model never blocks server boot or chat; readiness reports false with an explicit error.
- Setup scripts verify the actual interpreter version and architecture before creating the venv; wrong-interpreter failures name remediation.
- A finished or repaired setup is picked up by the running server within a few minutes; no manual marker files are used.

## Future hooks

- **D-087** packaged runtime options (embedded Python, venv bundle, frozen executable) keep the same setup and protocol contract.
- **D-170** model residency/preload/device policy belongs to server supervision and sidecar flags.
