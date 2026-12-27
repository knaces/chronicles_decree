# Browser compression runtime and engine wiring

**Purpose.** In-browser LLMLingua-2 prompt compression via ONNX (`@huggingface/transformers` v3, exact pin `3.8.1`): one adapter probe per worker lifetime chooses the tier (adapter present -> `large`, otherwise `base`) unless init forces a tier; the execution provider is correctness-gated per dtype, never probe-coupled (q8 always WASM, fp16 reserved WebGPU; no cross-device retry after a session failure). The compression store claims eligible turns from the server, compresses them in the worker, and writes results through the server CAS lease path; the server engine remains the fallback. Behavior contracts for the server engine live in `server/docs/companion.md`; this page owns the browser runtime and its wiring.

## Ownership

| Concern | Owner | Anchor |
|---|---|---|
| Token-level LLMLingua-2 algorithm (pure) | `src/compression/algorithm.ts` | port of llmlingua `use_llmlingua2` path (`__chunk_context`, `__compress`, `__merge_token_to_word`) |
| Model manifest, tier/quantize selection, canary constants | `src/compression/manifest.ts` | `MODEL_MANIFEST`, `resolveModelSelection`, `CANARY_*` |
| ONNX runtime seam (sole `@huggingface/transformers` importer) | `src/compression/runtime.ts` | dynamic import inside `loadCompressionRuntime`; single adapter-probe device decision per worker lifetime |
| Worker protocol + state machine | `src/compression/worker.ts` | `createCompressionWorker(deps)`; dedicated Worker bootstrap |
| Main-thread client | `src/compression/client.ts` | `CompressionClient`; lazy `new Worker(new URL('./worker.ts', import.meta.url), {type:'module'})` |
| Claim poll loop, session id, lease/write | `src/stores/compression.ts` | single designated `@/compression/*` importer; `sync.compression.claim|write|release` |
| ORT WASM self-hosting | `vite.config.ts` `ortWasmPlugin` | copies package `dist/ort-wasm-*` to `ort/` (build) / serves in dev |

## Model manifest (revision-pinned, immutable)

| Tier | Repo + pinned revision | Tokenizer | Files |
|---|---|---|---|
| `large` (WebGPU default) | `Younicorn/llmlingua-2-xlm-roberta-large-meetingbank-ONNX` @ `126f33c22e57423abcf4eaa24325dc644870954d` (MIT) | same repo root `tokenizer.json` (XLM-RoBERTa) | int8 `onnx/model_q8.onnx` + `.onnx_data` (561 MB); fp16 `onnx/model_fp16.onnx` + `.onnx_data`, WebGPU-only |
| `base` (WASM default) | `clarenceorg/llmlingua-2-onnx` @ `487fa3b1f6412ec331c5bed27c4b5ea50d604b55` (Apache-2.0) | same repo root `tokenizer.json` (mBERT) | int8 `onnx/model_quantized.onnx` (179 MB, single file) |

- Selection: adapter present -> `large` tier, absent -> `base` tier, unless init `model` forces a tier (probe bypassed for tier choice; fp16 still needs a probed adapter); EP follows dtype -- `quantize: auto|int8` (q8) always runs on `wasm` on both tiers (publisher documents q8 as CPU/WASM-only; on the bundled ORT 1.22-dev build the q8 graph under WebGPU produced divergent logits, large canary similarity 0.415 vs golden -- the reason this correctness gate exists), `fp16` reserved for `webgpu` + `large`, else error kind `not_supported`.
- transformers.js v3 addresses graphs as `onnx/model<suffix>.onnx` from the dtype suffix map (`q8` -> `_quantized`, `fp16` -> `_fp16`, `fp32` -> ``), so `model_q8.onnx` loads via `model_file_name: 'model_q8'` + dtype `fp32`; external-data payloads are declared per-file in the large repo `config.json` and fetched through the same Cache API entries.

## Worker protocol

- Client -> worker: `{type:'init', quantize?, model?}` (idempotent load: download -> session -> canary; `model: 'base'|'large'` forces a tier past the adapter probe, absent/`'auto'` probes), `{type:'compress', id, text, rate?, quantize?, force_tokens?, drop_consecutive?}`, `{type:'health'}`.
- Worker -> client: `{type:'state', state}` on every transition, `{type:'progress', file, received, total}` during download, `{type:'result', id, ok:true, text, model, quantize}` or `{type:'result', id, ok:false, kind:'not_ready'|'not_supported'|'inference', error}` (mirrors the sidecar response shape).
- Defaults/clamping are shared with the sidecar, which bundles this algorithm: `rate` 0.65 clamped 0.1..0.95; `force_tokens` `["\n", "\"", "*", "!", "?", "I", "you", "he", "she", "they", "not", "no", "never", "Not", "No", "Never"]`; `drop_consecutive` true; `quantize` auto.

## Engine wiring (claim protocol)

- Session: one `crypto.randomUUID()` per tab instance (`src/stores/compression.ts`); the server derives lease owner `browser:<session_id>`; the client sends only `session_id`.
- Opt-in: `compression.engines` ships browser first but off, so no model downloads until a user turns the browser engine on in Settings > Compression. The server engine is its fallback when the administrator offers it and the profile opts in. The tab shows the server option as unavailable when `GET /profile/effective` reports `server_compression_available: false`, and as not working right now when `server_compression_ready` is false.
- Poll: `POST /compression/claim` every ~20s while authenticated and the `browser` entry in effective `compression.engines` is enabled, whatever its order. With the server engine first, claims come back empty while it works and carry rows when it cannot run. `enabled:false` stops the loop until the engine list changes in this tab. No worker spawns until the first non-empty claim batch.
- Stop: auth loss, profile gate-off, and an authoritative `enabled:false` response invalidate the active poll generation, stop the timer, and dispose the worker/model runtime. Claims returned after invalidation are released; active compression is allowed to settle, then is released without writing. A write already sent before stop cannot be recalled. Re-enable starts with a fresh worker.
- Batch: lazy `client.init(quantize, model)` from claim settings (`compression.browser.*`), then serial per claim: abandon + best-effort release when `expires_at` (epoch ms) is within 60s at compress or write time; else `compress(text, {rate, force_tokens, drop_consecutive})`, with the claim's `keep_words` (the chat's persona and party name words) added to `force_tokens`, -> `POST /compression/write` with the client-reported model id through the server CAS path; compression/write/init failure -> best-effort release.
- Cooldown: a failed init, or 3 consecutive claim failures, releases the rest of the batch and pauses claiming for 10 minutes, doubling per repeat up to 60. A claim marks the session ready for 2 minutes on the server, so the pause lets the server engine take over. A successful write or a loop restart clears it.
- Manual: when the browser is the first usable method, `compressText` (called only by `src/stores/compressPreview.ts`) compresses one text for review on the loop's client and writes nothing. Its policy is the latest claim's `settings`; it waits for the first claim and uses the runtime defaults when the claim fails. A failed manual load shows in the review and does not start a cooldown.
- Surfacing: worker `onState` pushes (phase/model/quantize/ep/error) plus claimed/compressed/written/released/abandoned/error counters live on the compression store for the admin compression status surface; per-engine enabled/ready badges come from `status.compression.engines` (server-then-browser). The claim loop is background only: no per-turn compression controls.

## Health states

| Phase | Meaning |
|---|---|
| `idle` | Worker spawned, nothing loaded |
| `loading` | Downloading/creating session (progress pushes stream) |
| `ready` | Session live, canary passed or explicitly skipped (see invariants) |
| `unavailable` | `error: 'not_supported'` (fp16 off WebGPU / fp16 load failure), `error: 'integrity'` (canary mismatch), or the load error message (e.g. offline model host) |

## Algorithm invariants

- 512-position windows: 510 content tokens reserved around CLS/SEP; chunks end after the last `.`/`"\n"` token inside the window, else hard-split (Python-inclusive 511-wide); boundaries never split a forced-token occurrence.
- p(keep) = softmax(LABEL_1) per token (models carry no `id2label`), merged token->word by mean (`##` continuations for BERT, U+2581 (Metaspace marker) starts + punctuation words for XLM-RoBERTa); forced tokens get prob 1.0.
- Line breaks: both tokenizers drop a newline as whitespace, so when `force_tokens` holds one, lines are tokenized separately and the breaks are put back as forced words.
- Forced words match as exact token sequences. XLM-RoBERTa tokenizes a word differently right after a quotation mark, so that form of each forced word is matched too (a name opening a line of speech); this goes beyond Python llmlingua.
- Selection: `drop_consecutive` pre-pass, then keep words above the `int(100 * (1 - rate) + 1)` percentile of cl100k-weighted word probs (js-tiktoken `cl100k_base` count per merged word, mirroring Python `oai_tokenizer.encode(word)`; XLM words keep their leading U+2581), with consecutive-force dedupe at recombination.
- Recombination mirrors HF fast-tokenizer decode per kind (`convert_tokens_to_string`): BERT WordPiece space-join with `##` removal plus Rust cleanup replacements in order (` .`->`.`, ` ,`->`,`, ` !`->`!`, ` ?`->`?`, ` 's`/` 'm`/` 're`/` 've`/` n't` attached; `:`/`;`/`'ll`/`'d` stay spaced; no trim); XLM-RoBERTa Rust Metaspace prepend-always (first token: every U+2581 removed; later tokens: U+2581->space; no trim); chunk outputs join directly.

## Invariants

- Model bytes persist ONLY through the transformers.js Cache API; Dexie is never used for model bytes (Dexie stays the disposable sync mirror in `sync/`).
- Downloads are revision-pinned and immutable: the pinned sha in `manifest.ts` is the cache identity; a new model version is a new manifest entry, never a floating `main` fetch.
- ORT WASM binaries are self-hosted from the npm package (`ort/` build output / dev middleware); the HF model download is the only external runtime fetch -- no CDN.
- Bundled ORT caveat: `@huggingface/transformers@3.8.1` bundles `onnxruntime-web 1.22.0-dev.20250409-89f8206ba4`; fp16 WebGPU graphs need ORT >= 1.30, so on the bundled runtime an fp16 init fails as `not_supported` instead of silently changing precision (fp16 never falls back to WASM).
- Canary: after session creation the worker compresses `CANARY_TEXT` (rate 0.5, default force tokens/drop-consecutive, the loaded tier's pinned model file) and requires token similarity >= 0.9 against the tier golden in `manifest.ts` (`CANARY_GOLDENS`, the exact sidecar `canary` outputs recorded in `tests/fixtures/compression-parity.json`), else `unavailable{error:'integrity'}` -- a mismatch is a hard failure, never a silent pass.
- The compression worker entry gets a hashed filename (`assets/compression-worker-[hash].js`); the sync worker keeps deterministic `assets/worker.js`. `runtime.ts` is the only file importing `@huggingface/transformers` (dynamic import in init; unit tests inject a fake runtime and never load ORT binaries).
- Layer boundary: only `src/compression/**` and the single designated importer `src/stores/compression.ts` may import the layer or use worker/transport globals for it (enforced in `scripts/boundary-lint.mjs`); components read the store only.

## Failure modes

- Tier is decided ONCE at init: a forced init `model` tier wins; otherwise probing `navigator.gpu.requestAdapter()` (bounded, 4s) decides -- adapter present -> `large` tier; absent/`null`/rejected/timed-out -> `base` tier. EP follows dtype, also decided once (q8 -> `wasm` always, fp16 -> reserved `webgpu`); the canary backstops runtime-level integrity failures (wrong-EP logits fail it closed). A session-creation failure after the probe -> `unavailable{error}` (fp16 -> `not_supported`); there is no cross-device retry in one worker lifetime (ORT caches the failed backend init, so a second EP re-throws the original error).
- Offline/blocked model host -> `unavailable` with the load error; compress answers `not_ready`.
- Compress before ready / after unavailable -> result `kind: 'not_ready'`; foreign quantize -> `kind: 'not_supported'`; scorer/inference throw -> `kind: 'inference'` with the message. No silent fallbacks.
