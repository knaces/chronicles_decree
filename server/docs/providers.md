# Providers, connections, models

**Purpose.** Speak every supported LLM/image protocol through one provider layer, resolve connection and API settings and secrets, and provide model metadata, tokenization, and context limits as shared services. Prompt assembly and chat never touch provider wire formats.

## Protocol and transport

- Closed protocol registry (`openai`, `openrouter`, `nanogpt`, `koboldcpp`): each protocol owns request body framing, streaming parse, model listing, and health check. Unknown read protocols never silently become OpenAI at write time; registration is validated.
- One transport path builds URL/headers/auth (`bearer`, `x-api-key`, or explicit header), applies body merge order (typed fields -> explicit params extension -> provider routing object -> raw request JSON -> per-call overrides), parses SSE tolerantly (keepalives, reasoning/usage aliases, in-band errors as upstream errors, non-SSE 200 bodies rejected, response id surfaced on `done` from OpenAI/Kobold where available), enforces bounded header/idle/overall timeouts on every chat/stream/models/health/images/providers response body, and surfaces typed upstream errors with retry classification and optional `Retry-After` (retryable: 429, 5xx, network, timeout, non-SSE/read pre-delta; auth/validation/404 non-retryable; malformed 2xx models/health fail explicitly). Provider never retries itself. Error diagnostics carry status, sanitized code/type tokens, and a bounded summary; raw upstream body text is never retained in error messages or logs. Tool/function-call finish responses fail typed unsupported (`tool_calls`) instead of silently returning empty output.
- Streaming seam: `provider.Manager.OpenChat(ctx, OpenChatRequest{ConnectionID, Messages, Stream, PreviousResponseID, PromptCacheKey, Breakpoints})` -> `*ChatStream` (`Next(ctx) (StreamEvent, error)`, `Close() error`, terminal metadata `ResponseID`, `Usage`, `FinalText` after `done`). Open-before-delta: `OpenChat` returns only after connection resolution, request send, and upstream status/stream validation (first event buffered) before any delta is delivered; errors returned from `OpenChat` are pre-delta and retryable by generation, errors after first delta are terminal. Normalized events include `reasoning` chunks (streamed/non-streamed `reasoning_content`/`reasoning`/`thinking` aliases); generation surfaces them through the pre-delta `OnReasoning` chunk callback as provisional raw text (never outcomes, rows, or prompts). Cancel is ctx cancellation closing the upstream body; one `Protocol.ParseChat` framing path; typed request hints pass through normalized typed params.
- Per-call overrides: `OpenChatRequest.Overrides` (`ChatOptionOverrides{MaxTokens *int}`) is a strict per-call option override applied after stored connection options; for its field it wins over typed options, the stored `extra_params` value, and the raw body fragment, and it is translated by the protocol like typed keys (Kobold `max_tokens` -> `max_length`). Stored options are never mutated; a non-positive value fails typed validation before any upstream work. `provider.Manager.OpenChatOnce(ctx, OpenChatRequest)` performs one non-stream call and returns the normalized `Usage` (including cache-read/cache-creation tokens) plus the response id; it discards the output, never records the response id into scroll, never retries, and does not learn throttle state.
- Cache breakpoints: `api.Message.CacheBreaks` are byte offsets that become `cache_control: {"type":"ephemeral"}` text parts (plus `"ttl":"1h"` for the long TTL) only when `api.Request.CacheControl` is set; the joined part text equals the plain string, unmarked messages stay strings, and at most four markers are sent. `provider.cacheControlFor` decides: `auto` sends them where the protocol documents them for the model (`openrouter` and `nanogpt` with Claude models) and yields when `extra_params` already sets provider caching; `on` also covers `openai` endpoints known to accept them; `off` and `koboldcpp` never send. Anthropic's own OpenAI-compatible endpoint does not support prompt caching, so `auto` sends it nothing. NanoGPT documents markers on system and user messages only, so a marker on an assistant message moves back to the nearest earlier one. Image and guided calls send plain strings.
- Provider routing fields (allow/order/fallback) are protocol-owned; sticky provider is part of the cache identity.
- Image generation: `provider.Manager.GenerateImage(ctx, GenerateImageRequest{ConnectionID, Prompt, Negative, Width, Height, Steps, CFG, Seed, Size, Quality, Style, ResponseFormat})` returns decoded image bytes + MIME (`GenerateImageResult`, whose `Provider` is the protocol name, not an aggregate provider slug), resolving connection/API/secret/headers through the same private helpers as `OpenChat`. `CFG`/`Seed` are explicit pointer overrides so zero overrides stored options and stored explicit zero options emit `cfg_scale:0`/`seed:0`; connection `ImageOptions.N` is honored (default 1); options are validated/stored strictly and scroll JSON is schema-validated at write as well as resolution. `provider.ImageBackendFor(snapshot[, registry])` classifies the closed backend set from connection `Type` using the manager registry in the provider path (package callers default to `api.DefaultRegistry()`): `image` -> OpenAI-style `POST /images/generations` (`model, prompt, n, response_format, size/steps/cfg_scale/seed/negative_prompt/quality/style`, `extra_params` merged last); `chat` -> native chat-completions image modality (`modalities:["image","text"]`, images parsed from message images/content parts/data); unsupported protocol (e.g. `koboldcpp`) fails typed; no silent fallback. `api.Client.GenerateImage` owns the wire request/response in the `api` package; provider decodes b64/data URLs and guarded HTTP(S) URL results, sniffs bytes with `http.DetectContentType`, and returns MIME without owning a format allowlist; the media store owns the closed image MIME set (png/jpeg/webp/gif) and image execution rejects unsupported formats typed; provider never retries.
- Regex transforms are not transport concerns: request transforms run in the prompt message renderer and response transforms in the reply/action pipeline. The provider layer is pure wire transport; future raw-body passthrough (D-083) is an explicit protocol seam.

## Connections and secrets

- **API row:** name (required, trimmed non-empty; PATCH omission preserves the stored name), protocol, base URL, endpoint mode (`api` stored URL or `fixed` host/port; `client` is rejected and absent from the schema until a request-scoped client endpoint contract exists), auth header mode, extra headers, max concurrency.
- **Health/test:** `POST /connections/{id}/test` probes the API behind a stored connection (API + connection headers); `POST /apis/{id}/test` probes the stored API row directly (API auth + extra headers). Both return `{ok, latency_ms, error}`; stored config or missing/undecryptable secret errors return 200 `{ok:false,error}`, unknown ids the standard not-found envelope.
- **Connection:** complete usable profile binding an API row/secret account to type, model, tokenizer, options (chat/image), provider config/routing, multimodal/image fields, extra header, max concurrency, scroll/party-specific fields, context size. `party` behavior is strict typed: `specialize` bool default false, `max_window` int default 0 (= connection context size; negative/unknown keys reject validation).
- **Profile role defaults:** profile config owns capability-level default connections (normal chat new-chat preselection only, never silent server fallback; party text response+generation keys together; universe reaction optional; image; image text; guided); per-chat overrides are live values -- clear restores the profile default, and a missing default blocks with typed error (no silent substitute). Role key ownership in [configuration.md](configuration.md).
- Effective concurrency = min(API, connection), enforced at one point in the generation scheduler. Settings are snapshotted at job admission.
- Secrets are referenced by name/account; plaintext is write-only and encrypted at rest. Deleting an API or secret is blocked while referenced.

- **Export/import:** `GET /bundles/export/connection/{id}` and `POST /bundles/import` carry connection + API row + options. Secrets travel as `secret_name` references only. Credential-shaped headers, `extra_params`, and URL user info/query values are left out and listed in `omitted`. Import validates like create, reuses an identical API row, matches connections by name (`skip`/`overwrite`/`copy`; overwrite keeps stored values of omitted connection headers when the address is unchanged), links a stored secret only when an API row already uses it at the same address (otherwise it stays unset, so a bundle cannot redirect a key), and reports it and every omitted value in `unresolved`.

## Options and context

- Chat and image options are one typed schema each, parsed once and stored canonically (chat includes `min_p`/`top_a`/`repetition_penalty` mapped by Kobold as well as shared OpenAI fields); `max_tokens`/`max_completion_tokens` merge into one output cap; unknown keys reject. Connection scroll JSON is validated strictly on create/update and again at resolution. Cache identity = base URL + secret account + model + cache-affecting option variant; switching identity selects a new cache entry; connection row id, sampling/limits, and connection scroll never split cache ([prompting-cache.md](prompting-cache.md)); connection `scroll.cache` plus the profile scroll fallback is the single cache-lifecycle owner. Connection DTOs expose the derived `cache_identity` for UI cache grouping (empty when the API/secret reference cannot be resolved).
- Context size is required and positive (no implicit numeric fallback); setup may prefill it from model metadata, but the stored value is explicit. Model metadata (`context_window`) is informational.
- Passthrough extension params are explicit and validated; unknown keys are never silently merged into provider bodies.

## Tokenizer and model catalog

- Tokenizer: explicit connection choice -> model-name inference -> default BPE set -> rune-count fallback. BPE tables load lazily and cache per encoding; failure degrades to rune counts. Counts are connection-specific.
- Model catalog: one modelinfo owner; LiteLLM snapshot cached under the data cache with a 24h TTL and background refresh (fallback services are started by the space manager too); failed refresh preserves the prior cache. Upstream provider catalogs are cached per API identity key (id + protocol + base/fixed endpoint + secret account + model), single-flight concurrent misses, preserve provider name/description/availability metadata, and fall back to the prior/empty list with warnings on failure.
- Metadata fallback chain: what the provider's own model list reports, then the LiteLLM catalog, then models.dev (also filling limits LiteLLM leaves unknown), then the explicit `default` source with limits unset. `metadata_source` and lookup `source` name the answer. models.dev is downloaded only by `POST /models/fallback/refresh` and cached without expiry; a failure keeps the prior cache and is reported in the returned status.
- Typed cache pricing: `Entry` lifts `input_cost_per_token`, `output_cost_per_token`, `cache_read_input_token_cost`, `cache_creation_input_token_cost`, `supports_prompt_caching` from the cached LiteLLM `Raw` (presence-aware pointers; string-encoded numbers tolerated; absent/zero/malformed -> nil = unknown, never a fabricated price; `Raw` stays intact and typed fields re-derive from `Raw` on load and refresh). Persisted entry shape changes bump the modelinfo cache version so stale caches are dropped, not misread.
- Lookup precedence: exact `provider/model`, `model`, base before suffix. `LookupHint(hint, model)` resolves the same candidate chain with a caller-supplied provider slug (a cache reference profile's `catalog_providers`) so provider-namespaced rows match when the protocol is generic. Enrichment happens at the API/model-list boundary, not inside domain calls.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Protocol framing, transport, parsing, errors | provider layer | only package speaking provider protocols |
| API/connection rows, validation, health | provider manager | snapshots settings at job admission |
| Secrets at rest | secrets manager | names/accounts only in listings |
| Model metadata and provider catalogs | modelinfo | cache and lookup precedence |
| Token counting | tokenizer | per-connection counter |
| Concurrency enforcement | generation scheduler | uses min(API, connection) from provider manager |

## Invariants

- Prompting and chat never know provider wire formats; the provider layer never knows prompt structure or chat turns.
- Unknown protocol on write is rejected; parsing failures are typed upstream errors, never partial text.
- Context size is explicit; no hidden fallback constant.
- Cache identity split rules are explicit: base URL, secret account, model, and cache-affecting variant split; connection row id, sampling/limits, and connection scroll never split; switching identity selects a new cache entry; settings changes create a new job snapshot and never mutate a running job.

## Failure modes

- Auth/4xx/5xx/network -> typed upstream error with status; retries only before first delta (policy in generation).
- Timeout -> stream/request error; no silent hang past configured header/idle/overall limits on any response body.
- Raw upstream body -> never echoed; logs and details carry only status/code/type/short summary. The provider's own reason (JSON message fields, including the inner error routers nest in `metadata.raw`) is appended to the user-facing message of failed calls, model lists, and connection tests (`Bad Request: <reason>`) when the account may see it ([security.md](security.md)). `UpstreamError.ProviderText` is its only exit: configured key and header values and anything shaped like a credential become `[redacted]`, URLs keep scheme/host/path, and the text is one line of at most 300 characters. HTML and other non-JSON bodies yield the status only. Tool-call finish -> typed unsupported error.
- Reference/existence guards: connection create/update API existence, API create/update secret existence, secret delete reference check, and connection delete reference check run inside the owning write transaction/CAS; changing connection type requires explicit options.
- Missing or undecryptable secret -> explicit configuration error at admission.
- Catalog refresh failure -> prior cache retained; model unknown -> explicit surfaced absence/default, never a fabricated number.

## Future hooks

- **Client endpoint mode (removed):** `endpoint_mode:"client"` is rejected; request-scoped client endpoint context/identity needs an explicit client-info route and contract before reintroduction.
- **Tool calling (optional):** tool-call finish responses currently fail typed unsupported; a future adapter maps tool calls into the command registry, never the primary mechanism.
- **Connection duplicate:** `POST /connections/{id}/duplicate` `{name?}` copies the connection row (default name `<name> (copy)`); it keeps `api_id`, so the secret reference is shared and no secret value is read or copied.
- **D-005 TTS:** add a `tts` connection type and protocol adapter behind the same registry/options/secret contract.
- **D-083** raw captured request replay via an explicit raw-body seam; **D-153/D-134** image stage/textgen hooks; provider capabilities metadata exposes vision/reasoning today; tool-calling capability metadata/detection remains open (tool-call finishes fail typed `tool_calls`).

## Client identity

Every request names itself with the `chronicles-decree` user agent. Calls to
opencode.ai also carry `x-opencode-session`, a hash that is stable per chat,
which the host requires for routing and prompt caching. A header configured on
the API or connection wins over both.
