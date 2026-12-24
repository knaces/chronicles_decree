# Browser compression engines - C2 phase spec (browser ONNX runtime)

Status: active (C2). Parent plan: [browser-compression.md](browser-compression.md). C2 is `ui/nuxtui`-local plus one companion fixture-recording pass; the Go server gets nothing. C2 ships inert: no production code spawns the worker, no UI surface; C3 wires lease/write and status.

## Settled decisions (user-approved this slice)

- **Runtime:** `@huggingface/transformers` v3 (exact pin, lockfile committed) owns ONNX execution (WebGPU preferred, WASM fallback), WordPiece tokenization (`tokenizer.json`), model download with progress, and browser Cache API persistence (cache survives reload). We implement only the LLMLingua-2 token-level algorithm on raw logits.
- **Model manifest, two tiers** (quality-first default; weak-device tier), revision-pinned (immutable HF commit sha recorded per entry):
  - `large` (default when WebGPU present): `Younicorn/llmlingua-2-xlm-roberta-large-meetingbank-ONNX`, file `onnx/model_q8.onnx` (561 MB, runs on WebGPU and WASM; the same model the sidecar calls "best effect").
  - `base` (default when WASM only): `clarenceorg/llmlingua-2-onnx`, file `onnx/model_quantized.onnx` (179 MB int8 mbert; Apache 2.0; its fp32 export was verified exact against `microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank`, the sidecar default).
  - `quantize` knob maps `auto`->per-tier default dtype, `int8`->q8 file, `fp16`->`onnx/model_fp16.onnx` valid only for `large`+WebGPU, else error `not_supported` (ORT WebGPU fp16 graphs need onnxruntime-web >= 1.30 via the `/webgpu` import; q8 is safe across versions; record the bundled ORT version in docs).
  - Tokenizer loads from the same repo when it ships `tokenizer.json`; otherwise the manifest records the `microsoft/...-meetingbank` upstream repo as tokenizer source (verify actual file lists via HF API during implementation; record what was found).
- **Integrity:** revision pinning plus a canary inference: after session creation the worker compresses a fixed canary text and must match the recorded golden within the parity tolerance, else state `unavailable{error:"integrity"}`.
- **Parity proof:** golden fixtures recorded from the live sidecar (companion venv via `companion/setup-windows.ps1` — self-contained pinned env, avoids Windows Python/link issues), committed under `ui/nuxtui/tests/fixtures/`; a gated Playwright run compares browser worker output within tolerance. mbert fixtures are mandatory; xlm-roberta-large fixtures strongly preferred (needs the ~2.2 GB torch download in the venv); if infeasible this session, the large tier ships function-verified (gate run + canary) without text-parity numbers and the deviation is recorded in the parent plan.
- **Algorithm reference:** the pip package `llmlingua` (`prompt_compressor.py` in the venv, `use_llmlingua2=True` path) is the authoritative port source; `atjsh/llmlingua-2-js` (MIT) is a cross-check reference only, never a dependency.

## Contracts

### Worker protocol (`src/compression/worker.ts`, client `src/compression/client.ts`)

Client -> worker:

- `{type:"init", quantize?: "auto"|"int8"|"fp16"}` -> idempotent model load (download -> session -> canary); emits `state` and `progress`.
- `{type:"compress", id, text, rate?, quantize?, force_tokens?, drop_consecutive?}` -> `{type:"result", id, ...}`.
- `{type:"health"}` -> `{type:"state", state}`.

Worker -> client:

- `{type:"state", state: {phase:"idle"|"loading"|"ready"|"unavailable", model?, quantize?, ep?: "webgpu"|"wasm", error?}}` on every transition.
- `{type:"progress", file, received, total}` during download.
- `{type:"result", id, ok:true, text, model, quantize}` | `{type:"result", id, ok:false, kind:"not_ready"|"not_supported"|"inference", error}` — response mirrors the sidecar shape (`companion/compressor_server.py:386`).

Defaults and clamping mirror the sidecar (`companion/compressor_server.py:58-77`): `rate` 0.65 clamped 0.1..0.95; `force_tokens` default `["\n", '"', "*", "!", "?", "I", "you", "he", "she", "they"]`; `drop_consecutive` true; `quantize` auto.

### Layer and build rules

- `src/compression/` is a new boundary-lint layer (update the `boundary-lint.mjs` table; it is not `sync/`). `runtime.ts` is the ONLY file importing `@huggingface/transformers`, via dynamic import at init (unit tests of protocol/algorithm must never load ORT binaries; mock the `runtime.ts` seam).
- Model bytes use the transformers.js Cache API; NEVER Dexie (Dexie is the disposable sync mirror only). ORT WASM binaries are self-hosted from the npm package into the build (no CDN at runtime; the HF model download is the only external fetch).
- `vite.config.ts:60-63` pins ALL worker entries to `assets/worker.js`; make `entryFileNames` per-entry so the sync worker keeps its deterministic `assets/worker.js` name (and the static host's no-cache rule + `statichost_test.go` stay untouched) while the compression worker gets a hashed (immutable-cacheable) name. No server change.
- `check-dependencies.mjs` must accept the new pinned dep; worker instantiation stays `new Worker(new URL('./worker.ts', import.meta.url), {type:'module'})` (blob/data/inlined workers stay banned, `docs/blueprint.md` L83-88).

### Parity gate

- Recording script `scripts/record-compression-fixtures.mjs` (Node, plain fetch): boots against the sidecar at `127.0.0.1:8099`, POSTs the fixture set (`model` per tier, rates 0.5 and 0.8, defaults otherwise), writes `tests/fixtures/compression-parity.json` (`{id, model, rate, force_tokens, drop_consecutive, input, expected_text}`).
- Fixture set: 6 texts representative of RP turns (narrative prose, dialogue, mixed prose+dialogue, markdown-ish with quotes, short turn, one non-Latin sample), each <= 400 tokens (window path covered by unit tests, not the model gate).
- Parity spec `tests/compression-parity.spec.ts` + `playwright.compression.config.ts` (own config, pattern of `smoke:real`): vite dev server, `page.evaluate` dynamic-imports `/src/compression/client.ts`, `init` -> run fixtures -> compare. Pass per fixture: normalized similarity (token-level) >= 0.90 AND achieved compression rate within 0.03 of the sidecar's. Also asserts: second `init` after reload does not re-download (cache survives), and blocked/offline model host -> `unavailable` (degrade = browser engine unavailable). One recorded run per gate; NOT in `npm run verify`.
- Canary golden lives in the fixture file (`id:"canary"` per tier); the worker's canary check reuses the same tolerance.

## Phases

- [x] **P1 - algorithm port (pure).** `src/compression/algorithm.ts`: tokenize -> 512-window chunking with the llmlingua long-text semantics -> per-token p(keep) from logits (LABEL_1 = keep; the model has no `id2label`) -> force_tokens -> drop_consecutive -> threshold search to hit the target rate -> recombination. Colocated `__tests__/` with mocked logits: chunking boundaries, force-token preservation, drop_consecutive, rate targeting, defaults/clamping. No ORT import.
- [x] **P2 - worker, client, manifest, build wiring.** `manifest.ts` (tiers, revision pins, dtype->file map), `runtime.ts` (transformers.js seam), `worker.ts` + `client.ts` (protocol above), unit tests via fake ports. Vite per-entry worker naming, boundary-lint layer entry, `check-dependencies` pass. `npm run verify` green at P2 exit.
- [x] **P3 - fixtures + parity gate.** Companion venv (uv-managed CPython 3.12 via `companion/setup-windows.ps1 -Uv`), recording script run, fixture file committed (26 entries / 13 per model), parity spec + config + `smoke:compression` script, recorded gate run.
- [x] **P4 - docs reconciliation.** `ui/nuxtui/docs/compression.md` (new design page), `docs/blueprint.md` layer table + worker section, `docs/functional-spec.md` compression note, `ui/nuxtui/AGENTS.md` + `ui/nuxtui/docs/AGENTS.md` links, parent plan flip.

## Gate results (recorded)

- Base tier (mbert q8, WASM): similarity >= 0.90 on 12/12 fixtures; chars-rate within 0.03 on 11/12. Sole residual: `short-turn@0.5` achieved 0.532 vs sidecar 0.565 (delta 0.033) — selection-side int8-vs-fp32 logits at the threshold boundary on a very short input (content similarity still passes); BERT decode mirror verified not the cause. Accepted as a quantization edge, not a port defect; C3+ may offer a higher-precision file if it matters.
- Large tier (xlm-roberta-large q8, WASM): canary PASS (fail-closed integrity check works and caught the earlier WebGPU divergence) + both representative fixtures pass (similarity >= 0.90, rate within 0.03). Full-set parity limited to canary + 2 fixtures by design (SwiftShader cost).
- Blocked-host -> `unavailable` with error: PASS in both projects.
- Reload cache-survival: FAIL, environment-classified: headless Chromium `Cache.put "Unexpected internal error"` inside the transformers.js cache layer during first load; after reload the worker re-downloaded the model. Assertion kept intact; needs one manual confirmation in a real browser (open issue below).

## Established decisions and deviations (superseding the spec's initial design where noted)

- **EP policy (supersedes "WebGPU preferred for q8"):** tier selection (adapter probe -> large/base) is separate from EP selection (dtype -> backend). q8 ALWAYS runs on WASM: the publisher's precision table puts q8 on CPU/WASM only, and the gate measured wrong logits for the q8 graph under ORT-WebGPU 1.22.0-dev (canary 0.415, fail-closed caught it). WebGPU is RESERVED for fp16 and stays `not_supported` until an ORT >= 1.30 webgpu build is bundled; the canary is the permanent backstop.
- **Rate arithmetic:** llmlingua weights the keep-threshold percentile by tiktoken `cl100k_base` (oai gpt-3.5-turbo) token counts (`prompt_compressor.py:87`, `:2399-2405`), not model tokens; ported via `js-tiktoken` (exact pin, compression-layer-only import enforced by boundary-lint). Percentile uses the NumPy linear-interpolation form.
- **Recombination semantics (probed against the venv Python):** XLM uses the FAST tokenizer Rust Metaspace decode (first token strips every `▁`, later `▁` -> space, no trim; the slow join+replace path is not what the sidecar exercises); BERT uses Rust WordPiece cleanup (attaches `! , . ?` and `'s/'m/'re/'ve/n't` only, no trim).
- **Deps:** `@huggingface/transformers` 3.8.1 (bundled ORT onnxruntime-web 1.22.0-dev) + `js-tiktoken`, both exact-pinned; ORT wasm binaries self-hosted via a Vite plugin (no CDN at runtime); model download from HF is the only external fetch; transformers.js Cache API owns model bytes (never Dexie).
- **HF revisions pinned:** large `Younicorn/llmlingua-2-xlm-roberta-large-meetingbank-ONNX@126f33c2` (root `tokenizer.json`, q8 + fp16 files); base `clarenceorg/llmlingua-2-onnx@487fa3b1` (root `tokenizer.json`, `onnx/model_quantized.onnx`). No microsoft tokenizer fallback needed.
- **Sidecar quirk kept as ground truth:** `japanese-narrative` under xlm-roberta-large returns an EMPTY compressed text from the real sidecar; the gate treats empty-vs-empty as parity (nonempty-vs-empty fails).
- **Build:** `vite.config.ts` worker `entryFileNames` is per-entry (`facadeModuleId`): sync worker keeps deterministic `assets/worker.js` (static host no-cache rule untouched), compression worker gets a hashed name; no server change anywhere in C2.

## Open issues (carry into C3)

- Reload cache-survival unproven outside headless (Cache.put environment failure); confirm once in a real browser before relying on the cache, else C3 should consider an OPFS-backed model store.
- fp16/WebGPU path blocked on bundling an ORT >= 1.30 webgpu build (transformers.js pin currently predates it).
- Model download size/bandwidth and cache eviction policy remain unspecified (parent-plan open risk).

## Non-goals

- Any Go server change; any route or contract DTO change (`wire.generated.ts` untouched).
- Spawning the worker from app/store code; any settings/status surface (C3).
- Model file hosting, model-choice config UI, cache eviction policy (open risk, C3+).
