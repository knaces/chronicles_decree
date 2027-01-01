---
id: ddecr_providers
kind: design
---
# Providers, connections, models and usage

## Providers, connections, models <!-- id: ddecr_providers.1 -->

**Purpose.** Speak every supported LLM/image protocol through one provider layer, resolve connection and API settings and secrets, and provide model metadata, tokenization, and context limits as shared services. Prompt assembly and chat never touch provider wire formats.

refs: server/internal/api/, server/internal/catalog/, server/internal/modelinfo/, server/internal/provider/, server/internal/tokenizer/

### Protocol and transport <!-- id: ddecr_providers.2 -->

- Closed protocol registry (`openai`, `openrouter`, `nanogpt`, `anthropic` (ddecr_providers.3), `chatgpt` (ddecr_providers.17), `koboldcpp`): each protocol owns request body framing, streaming parse, and model listing. Unknown read protocols never silently become OpenAI at write time; registration is validated.
- `koboldcpp` sends text to KoboldCpp's OpenAI-compatible `/v1/chat/completions`, so KoboldCpp applies the loaded model's chat format and ends the reply where the model does; its own generate address takes one plain string. Its model list also reads `/api/extra/true_max_context_length`, which fills the connection's context size. Pictures use its `/sdapi/v1` address.
- An `openai` API on this computer or the home network is also asked for `/api/v0/models`, where LM Studio names the context size each model is loaded with; its OpenAI-shaped list does not.
- One transport path builds URL/headers/auth (`bearer`, `x-api-key`, or explicit header), applies body merge order (typed fields -> explicit params extension -> provider routing object -> raw request JSON -> per-call overrides), parses SSE tolerantly (keepalives, reasoning/usage aliases, in-band errors as upstream errors, non-SSE 200 bodies rejected, response id surfaced on `done` from OpenAI/Kobold where available), enforces bounded header (2 min), idle (3 min), and overall (1 h) timeouts on every response body (generation calls to a loopback, private, or VPN address or a local host name wait 20 min for the header and between chunks, because local hardware can read a long prompt that long), and surfaces typed upstream errors with retry classification and optional `Retry-After` (retryable: 429, 5xx, network, timeout, non-SSE/read pre-delta; auth/validation/404 non-retryable; a malformed 2xx model list fails with the reason in plain words, while one odd entry in it is reduced to its id or skipped; catalogs are read up to 32 MiB). Provider never retries itself. Error diagnostics carry status, sanitized code/type tokens, and a bounded summary; raw upstream body text is never retained in error messages or logs. Tool/function-call finish responses fail typed unsupported (`tool_calls`) instead of silently returning empty output.
- Streaming seam: `provider.Manager.OpenChat(ctx, OpenChatRequest{ConnectionID, Messages, Stream, PreviousResponseID, PromptCacheKey, Breakpoints})` -> `*ChatStream` (`Next(ctx) (StreamEvent, error)`, `Close() error`, terminal metadata `ResponseID`, `Usage`, `FinalText` after `done`). Open-before-delta: `OpenChat` returns only after connection resolution, request send, and upstream status/stream validation (first event buffered) before any delta is delivered; errors returned from `OpenChat` are pre-delta and retryable by generation, errors after first delta are terminal. Normalized events include `reasoning` chunks (streamed/non-streamed `reasoning_content`/`reasoning`/`thinking` aliases); generation surfaces them through the pre-delta `OnReasoning` chunk callback as provisional raw text (never outcomes, rows, or prompts). Cancel is ctx cancellation closing the upstream body; one `Protocol.ParseChat` framing path; typed request hints pass through normalized typed params.
- Per-call overrides: `OpenChatRequest.Overrides` (`ChatOptionOverrides{MaxTokens *int}`) is a strict per-call option override applied after stored connection options; for its field it wins over typed options, the stored `extra_params` value, and the raw body fragment, and it is translated by the protocol like typed keys (Kobold `repetition_penalty` -> `rep_pen`). Stored options are never mutated; a non-positive value fails typed validation before any upstream work. `provider.Manager.OpenChatOnce(ctx, OpenChatRequest)` performs one non-stream call and returns the normalized `Usage` (including cache-read/cache-creation tokens) plus the response id; it discards the output, never records the response id into scroll, never retries, and does not learn throttle state.
- Cache breakpoints: `api.Message.CacheBreaks` are byte offsets that become `cache_control: {"type":"ephemeral"}` text parts (plus `"ttl":"1h"` for the long TTL) only when `api.Request.CacheControl` is set; the joined part text equals the plain string, unmarked messages stay strings, and at most four markers are sent. `provider.cacheControlFor` decides: `auto` sends them where the protocol documents them for the model (`anthropic`; `openrouter` and `nanogpt` with Claude models) and yields when `extra_params` already sets provider caching; `on` also covers `openai` endpoints known to accept them; `off` and `koboldcpp` never send. Anthropic's OpenAI-compatible endpoint does not support prompt caching, so `auto` sends it nothing. NanoGPT bills a request with markers per token, outside its subscription, and takes them for Claude only, so no other model gets them there, not even with `on`. Its subscription covers no Claude model, so a marked request would have been paid per token anyway, and the markers make it cheaper; cache hits without markers stay in the subscription (docs.nano-gpt.com prompt-caching, nano-gpt.com/subscription, 2026-12-27). NanoGPT documents markers on system and user messages only, so a marker on an assistant message moves back to the nearest earlier one. Image and guided calls send plain strings.
- **Upstream provider of a router** (`provider_config`, OpenRouter and NanoGPT; other protocols ignore it). It is part of the cache identity. `MapRouting` puts it on the wire:
  - `allow` (only these, `provider.only`; the reply fails when they are down), `order` (these first, `provider.order`), `allow_fallbacks`. The form writes one name into `allow` for "show an error", several into `order` with `allow_fallbacks: false`, which both routers take as a list to try in order and nobody else, and any number into `order` alone for "use another".
  - `sticky` unset means what the router does by itself. OpenRouter keeps a conversation on its provider once it sees a cache hit, so unset and true send `session_id` (a hash of the chat id), which makes it hold from the first reply; false sends neither that nor `prompt_cache_key`, which it uses in its place. When the held provider is down it moves on by itself; there is no setting for that.
  - NanoGPT only prefers the last provider, so unset sends nothing. True sends `caching` and `stickyprovider` (true = fail when it is down, false with `allow_fallbacks`), and nothing when `allow` or `order` names a provider. NanoGPT bills a named provider per token outside the subscription; whether `caching` is, its documents leave open.
  - The same field in `extra_params` wins over all of these except the `provider` object.
- `GET /apis/{id}/providers?model=` lists who serves a model, as the router reports it: name, variant, context size, prices with that of cached input, whether it caches prompts, availability. The id is what `allow` and `order` take. Empty for no router, no model, or a model without a choice; a list that cannot be read is an error.
- Which upstream answered is on the usage record when the reply names it (`served_provider`): OpenRouter does, NanoGPT does not.
- Web search: `OpenChatRequest.WebSearch` adds the field of a protocol that implements `api.WebSearchProtocol` (`openrouter`, `nanogpt`) and is a validation error elsewhere. `url_citation` annotations arrive as `citations` stream events; unknown annotation shapes are ignored. A fee the provider includes in its reported cost is in the usage record; the local estimate counts tokens only.
- Image generation: `provider.Manager.GenerateImage(ctx, GenerateImageRequest{ConnectionID, Prompt, Negative, Width, Height, Steps, CFG, Seed, Size, Quality, Style, ResponseFormat})` returns decoded image bytes + MIME (`GenerateImageResult`, whose `Provider` is the protocol name, not an aggregate provider slug), resolving connection/API/secret/headers through the same private helpers as `OpenChat`. `CFG`/`Seed` are explicit pointer overrides so zero overrides stored options and stored explicit zero options emit `cfg_scale:0`/`seed:0`; connection `ImageOptions.N` is honored (default 1); options are validated/stored strictly and scroll JSON is schema-validated at write as well as resolution. `provider.ImageBackendFor(snapshot[, registry])` classifies the closed backend set from connection `Type` using the manager registry in the provider path (package callers default to `api.DefaultRegistry()`): `image` -> OpenAI-style `POST /images/generations` (`model, prompt, n, response_format, size/steps/cfg_scale/seed/negative_prompt/quality/style`, `extra_params` merged last; NanoGPT calls steps and CFG `num_inference_steps` and `guidance_scale`); `chat` -> native chat-completions image modality (`modalities:["image","text"]`, images parsed from message images/content parts/data); picture programs -> their own API (ddecr_media.16); any other protocol fails typed; no silent fallback. `api.Client.GenerateImage` owns the wire request/response in the `api` package; provider decodes b64/data URLs and guarded HTTP(S) URL results, sniffs bytes with `http.DetectContentType`, and returns MIME without owning a format allowlist; the media store owns the closed image MIME set (png/jpeg/webp/gif) and image execution rejects unsupported formats typed; provider never retries.
- Regex transforms are not transport concerns: request transforms run in the prompt message renderer and response transforms in the reply/action pipeline. The provider layer is pure wire transport; future raw-body passthrough is an explicit protocol seam.

### Anthropic <!-- id: ddecr_providers.3 -->

`anthropic` is Anthropic's Messages API (`POST /messages`, `GET /models`; [platform.claude.com](https://platform.claude.com/docs/en/api/messages/create), read 2026-12-27). It answers chats only. It exists for the cache breakpoints (ddecr_prompting.16), which the OpenAI-compatible address lacks.

- **Framing:** the system messages a prompt opens with are the `system` field. Later system text is sent as user text at its place: only some models take a system message inside a conversation, and only before a reply, while the prompt's tail stands before the user's message. Consecutive messages of a role are blocks of one message, an empty line apart. A chat that opens with a greeting gets a one-character user message before it. How a message is framed never depends on what follows it, so the next turn and the keepalive call find the cached prefix.
- **Breakpoints** become `cache_control` on the text block that ends there, on any role, in the `system` field too. The four places are those of the scroll engine.
- **Version:** `anthropic-version: 2023-06-01`. The later 2026-10-21 refuses temperature, top P and top K for every model. An extra header of that name wins.
- **By model** (read from the version in its name; a name without one counts as new): Claude 4.7 and later get no temperature, top P or top K. Earlier ones do while they do not think, temperature up to 1, and top P only without a temperature. Claude 5 and later think by themselves, 4.6 to 4.8 once an effort is set; a summary of the thinking is asked for, because without that it arrives empty (`include_reasoning: false` leaves it out). The effort is `output_config.effort`; `none` turns thinking off and is offered only where the model list allows it.
- **Usage:** `input_tokens` leaves the cached part out; `prompt_tokens` is all three added up. Prices come from the model catalog, since the list has none.
- **Ends:** `refusal` is an error with Anthropic's reason, after the usage. An `overloaded_error`, `rate_limit_error`, `api_error` or `timeout_error` inside a stream counts as its status (529, 429, 500, 504) and can be tried again.
- **Left out:** web search, which needs the server tool's own blocks, and fast mode, batches and message threads.

### PDF files <!-- id: ddecr_providers.4 -->

`api.Message.Files` are PDFs sent beside the text, as `file` parts with a base64 data URL. Only guided `document` requests carry them. `provider.Manager.TakesPDF` decides, and the connection DTO reports it as `takes_pdf`:

- The chat option `pdf_input` (`on`, `off`; unset is automatic) goes first and is not sent to the provider.
- `openrouter` takes them for every model: it passes the file to models that read PDFs and reads it for the others.
- Otherwise what the API's own model list said goes first: Anthropic states `capabilities.pdf_input`, NanoGPT `capabilities.pdf_upload`. Its chat API documents no file part, so sending to it is not proven.
- Then, for `openai`, `chatgpt` and `anthropic`, the model catalog's `supports_pdf_input`. A model nothing lists does not take them.
- KoboldCpp never takes them.

What a model list says about PDF files and the largest answer is kept per API in `cache/modelinfo/listed.json` (dropped when the API's address changes), goes before the catalog, and is read without asking the provider again. It is filled when a list is read, which the model picker does.

The catalog is the daily cached LiteLLM file; there is no per-model lookup behind it (LiteLLM's hosted one is discontinued).

### Connections and secrets <!-- id: ddecr_providers.5 -->

- **API row:** name (required, trimmed non-empty; PATCH omission preserves the stored name), protocol, base URL, endpoint mode (`api` stored URL or `fixed` host/port; `client` is rejected and absent from the schema until a request-scoped client endpoint contract exists), auth header mode, extra headers (stored under canonical names, `x-api-key` as `X-Api-Key`, so one name in any upper or lower case is the same header: saving and import refuse a list that holds it twice, and the connection wins over the API), max concurrency.
- **Health/test:** `POST /connections/{id}/test` sends a chat connection's own model a one-line message over the chat path and ends at the first text or reasoning (outside the queue, not recorded as usage, never needs the model list); an image connection only has its API checked, since a picture costs too much. `POST /apis/{id}/test` reads the model list with the stored API row (API auth + extra headers); a provider with a public list passes without a valid key. Both end after 25 s, before the UI gives up at 30 s. Both return `{ok, latency_ms, error}`; stored config or missing/undecryptable secret errors return 200 `{ok:false,error}`, unknown ids the standard not-found envelope.
- **Connection:** complete usable profile binding an API row/secret account to type, model, tokenizer, options (chat/image), provider config/routing, multimodal/image fields, extra header, max concurrency, scroll/party-specific fields, context size. `party` behavior is strict typed: `specialize` bool default false (unknown keys reject validation).
- **One profile, not parts:** model, provider and sampling are stored together, so it is always clear which settings belong to which model; separate presets for each lose that link, and anchoring them to each other does not repair it. The price is less fine control on the fly, which is rarely wanted: a variant is a second connection, one switch away.
- **Profile role defaults:** profile config owns capability-level default connections (normal chat; party text response+generation keys together; universe reaction optional; image; image text; speech; guided). A new chat copies all but guided, and holds them (creation defaults (ddecr_storage.10)); no connection blocks with a typed error (no silent substitute).
- **Context split:** a chat connection holds its own `scroll.budget`. Creating, saving or importing one that has no `mode` copies the profile's: mode and preset, and the advanced values where the profile is on Advanced. A connection with a mode takes nothing of it from the profile afterwards. The `cache` block stays a live fallback, key by key.
- **Deleting:** refused while a profile default, chat or party member names the connection. `/uses` lists them; `/replace` moves them to another connection of the same type, chat by chat, and can be run again after a failure. Role key ownership in configuration.md (ddecr_storage.8).
- Effective concurrency = min(API, connection), enforced at one point in the generation scheduler. Settings are snapshotted at job admission.
- Secrets are referenced by name/account; plaintext is write-only and encrypted at rest. Deleting an API or secret is blocked while referenced.

- **Export/import:** `GET /bundles/export/connection/{id}` and `POST /bundles/import` carry connection + API row + options. Secrets travel as `secret_name` references only. Credential-shaped headers, `extra_params`, and URL user info/query values are left out and listed in `omitted`. Import validates like create, reuses an identical API row, matches connections by name (`skip`/`overwrite`/`copy`; overwrite keeps stored values of omitted connection headers when the address is unchanged), links a stored secret only when an API row already uses it at the same address (otherwise it stays unset, so a bundle cannot redirect a key), and reports it and every omitted value in `unresolved`.

### Options and context <!-- id: ddecr_providers.6 -->

- Chat and image options are one typed schema each, parsed once and stored canonically (chat includes `min_p`/`top_a`/`repetition_penalty` and `seed` mapped by Kobold as well as shared OpenAI fields); `max_tokens`/`max_completion_tokens` merge into one output cap; unknown keys reject. Connection scroll JSON is validated strictly on create/update and again at resolution. Cache identity = base URL + secret account + model + cache-affecting option variant; switching identity selects a new cache entry; connection row id, sampling/limits, and connection scroll never split cache (prompting-cache.md (ddecr_prompting.16)); connection `scroll.cache` plus the profile scroll fallback is the single cache-lifecycle owner. Connection DTOs expose the derived `cache_identity` for UI cache grouping (empty when the API/secret reference cannot be resolved).
- Context size is required and positive (no implicit numeric fallback); setup may prefill it (64k, or the maximum of a smaller model, or 32k when that is unknown), but the stored value is explicit. A size above the model's known maximum is lowered to it on create, update and import, not refused: the maximum may become known or change later and must not make a rename or an import fail. The maximum (`provider.Manager.ModelLimits`, `model_context_window` in the API) is the one rule for the connection, the chat and the prompt: `listed_context` of the connection, else `context_window` of the catalog, else not known; speech has none. Rows saved before are lowered when read, and `context_size` in the API shows that. A chat's size is stored as sent, because each connection that answers has its own maximum, and is held at use (prompting-scroll.md (ddecr_prompting.25)). With no known maximum any size is accepted.
- `listed_context` is what the provider's own model list said when the model was picked (`listed_context` of `GET /apis/{id}/models`; its `context_window` may come from the catalog). The client sends it with the model; 0 says the provider listed none. Left out of a PATCH it is kept while API and model stay, and cleared when either changes. A changed protocol or address of the API clears it on all its connections. Duplicates and bundles carry it.
- No reply limit is added: without `max_tokens` none is sent, except to Anthropic, which requires one and gets the longest answer the model can write (as far as its window has room), and to KoboldCpp, which would stop at its own `--defaultgenamt` and therefore gets the room the prompt leaves as `max_tokens`.
- Passthrough extension params are explicit and validated; unknown keys are never silently merged into provider bodies.
- Configured headers never set `Host`, `Content-Length`, or hop-by-hop headers, and never contain control characters (`api.ValidateHeaders`).

An `embedding` connection turns text into vectors (`POST /embeddings`, the OpenAI shape) for lore matching by meaning (ddecr_prompting.39, "matching-by-meaning"). Its options are `min_similarity` and `extra_params`; its test embeds one word.

### Tokenizer and model catalog <!-- id: ddecr_providers.7 -->

- Tokenizer: explicit connection choice -> model-name inference -> default BPE set -> rune-count fallback. The tables of all four BPE encodings are in the binary (`tokenizer/tables/`, checked against the SHA-256 sums tiktoken pins when read); counting never uses the network or the temp folder, and a new encoding ships its table (`tableSums`). BPE tables cache per encoding and load at the first count, never while a connection is resolved (the scheduler resolves one under the lock every action of the profile needs); the server starts loading the default table when it starts. Failure degrades to rune counts. Counts are connection-specific.
- Model catalog: one modelinfo owner; LiteLLM snapshot cached under the data cache with a 24h TTL and background refresh (fallback services are started by the space manager too); failed refresh preserves the prior cache. Upstream provider catalogs are cached per API identity key (id + protocol + base/fixed endpoint + secret account + model), single-flight concurrent misses, preserve provider name/description/availability metadata, and fall back to the prior/empty list with warnings on failure.
- **Models by connection type:** `GET /apis/{id}/models?type=` (`chat`, `image`, `tts`, `music`; empty = the ordinary list) asks OpenRouter and NanoGPT for the list that holds image, speech or music models, which their ordinary lists leave out. Other APIs answer with their one list. Model names can always be typed.
- **Features from the list:** image input (vision), `reasoning` among the supported settings, PDF files, and the day a model is retired (`retires_on`, from `expiration_date` or `retirement_date`) come from the provider's row and are shown in the model picker; the catalog fills what it leaves out.
- **Reasoning levels:** `reasoning.supported_efforts` or `reasoning_efforts` of the row (no `none` for a model that must reason) is `reasoning_efforts` on the model and on a saved connection; the editor offers only those, or every level where the provider lists none.
- **Generation settings a model takes:** `settings` on the model, `model_settings` on a saved connection, by option name; absent is not known. A protocol that decides itself comes first (`api.ChatSettings`: Anthropic by model, ChatGPT, KoboldCpp), then OpenAI's own address, then the row's `supported_parameters`. NanoGPT says in `sampling_parameters.status` how complete that list is; anything but `declared` is not known. The editor shows what a model takes, or everything when that is not known. A stored setting the model does not take stays stored and is left out of the request (`api.KeepSettings`), except `include_reasoning`: lists often miss it, so a set one is sent unless the protocol or OpenAI's own address rules it out; `extra_params` is always sent.
- **Cost estimate:** a call is priced by the prices the API's own list states (kept with the features above; input, output, cache read and write), and by the catalog for what it leaves out, including long-context tiers. An `openrouter` or `nanogpt` list a day old is read again in the background when a call is made. A cost the reply itself states is recorded beside it and shown first; recorded calls keep their price.
- **Prices and plan** of `GET /apis/{id}/models` are only what the provider's own list says, never the catalog: input, output and cached-input dollars per million tokens, and for NanoGPT whether the subscription includes the model and how often its input counts there. What is not reported stays absent, also a price that depends on the route (OpenRouter lists -1) and one in a unit the list does not name.
- Metadata fallback chain: what the provider's own model list reports, then the LiteLLM catalog, then models.dev (also filling limits LiteLLM leaves unknown), then the explicit `default` source with limits unset. `metadata_source` and lookup `source` name the answer. models.dev is downloaded only by `POST /models/fallback/refresh` and cached without expiry; a failure keeps the prior cache and is reported in the returned status.
- Typed cache pricing: `Entry` lifts `input_cost_per_token`, `output_cost_per_token`, `cache_read_input_token_cost`, `cache_creation_input_token_cost`, `supports_prompt_caching` from the cached LiteLLM `Raw` (presence-aware pointers; string-encoded numbers tolerated; long-context price tiers and the 1 h cache-write price apply when the entry has them; absent/zero/malformed -> nil = unknown, never a fabricated price; `Raw` stays intact and typed fields re-derive from `Raw` on load and refresh). Persisted entry shape changes bump the modelinfo cache version so stale caches are dropped, not misread.
- Lookup precedence: exact `provider/model`, `model`, base before suffix. `LookupHint(hint, model)` resolves the same candidate chain with a caller-supplied provider slug (a cache reference profile's `catalog_providers`) so provider-namespaced rows match when the protocol is generic. Enrichment happens at the API/model-list boundary, not inside domain calls.

refs: server/internal/tokenizer/tables/

### Ownership <!-- id: ddecr_providers.8 -->

| Concern | Owner | Rule |
|---|---|---|
| Protocol framing, transport, parsing, errors | provider layer | only package speaking provider protocols |
| API/connection rows, validation, health | provider manager | snapshots settings at job admission |
| Secrets at rest | secrets manager | names/accounts only in listings |
| Model metadata and provider catalogs | modelinfo | cache and lookup precedence |
| Token counting | tokenizer | per-connection counter |
| Concurrency enforcement | generation scheduler | uses min(API, connection) from provider manager |

### Invariants <!-- id: ddecr_providers.9 -->

- Prompting and chat never know provider wire formats; the provider layer never knows prompt structure or chat turns.
- Unknown protocol on write is rejected; parsing failures are typed upstream errors, never partial text.
- Context size is explicit; no hidden fallback constant.
- Cache identity split rules are explicit: base URL, secret account, model, and cache-affecting variant split; connection row id, sampling/limits, and connection scroll never split; switching identity selects a new cache entry; settings changes create a new job snapshot and never mutate a running job.

### Failure modes <!-- id: ddecr_providers.10 -->

- Auth/4xx/5xx/network -> typed upstream error with status; retries only before first delta (policy in generation).
- Timeout -> stream/request error; no silent hang past configured header/idle/overall limits on any response body.
- Raw upstream body -> never echoed; logs and details carry only status/code/type/short summary. The provider's own reason (JSON message fields, including the inner error routers nest in `metadata.raw`) is appended to the user-facing message of failed calls, model lists, and connection tests (`Bad Request: <reason>`) when the account may see it (security.md (ddecr_access.9)). `UpstreamError.ProviderText` is its only exit: configured key and header values and anything shaped like a credential become `[redacted]`, URLs keep scheme/host/path, and the text is one line of at most 300 characters. HTML and other non-JSON bodies yield the status only. Tool-call finish -> typed unsupported error.
- Reference/existence guards: connection create/update API existence, API create/update secret existence, secret delete reference check, and connection delete reference check run inside the owning write transaction/CAS; changing connection type requires explicit options.
- Missing or undecryptable secret -> explicit configuration error at admission.
- Catalog refresh failure -> prior cache retained; model unknown -> explicit surfaced absence/default, never a fabricated number.

### Future hooks <!-- id: ddecr_providers.11 -->

- **Tool calling (optional):** tool-call finish responses currently fail typed unsupported; a future adapter maps tool calls into the command registry, never the primary mechanism.
- **Connection duplicate:** `POST /connections/{id}/duplicate` `{name?}` copies the connection row (default name `<name> (copy)`); it keeps `api_id`, so the secret reference is shared and no secret value is read or copied.
- **Stored-request replay** via an explicit raw-body seam; provider capabilities metadata exposes vision/reasoning today; tool-calling capability metadata/detection remains open (tool-call finishes fail typed `tool_calls`).

### A model on the user's computer <!-- id: ddecr_providers.12 -->

The host `my-computer` in an API base URL (`http://my-computer:11434/v1`) means the computer the user is using; the server calls it directly. The space's provider manager keeps the address that user last acted from: the connection's peer, or the client named by a trusted proxy. Only loopback and private addresses are used, it is held in memory, and reads do not move it between open devices. Behind an untrusted proxy or before the first request after a restart, calls fail with a message saying so. The model program must accept network connections from the server. The API editor offers it as "The computer I'm using" with the usual port of the chosen program (provider presets (ddecr_providers.14)).

### Client identity <!-- id: ddecr_providers.13 -->

Every request names itself with the `chronicles-decree` user agent. Calls to opencode.ai also carry `x-opencode-session`, a hash that is stable per chat, which the host requires for routing and prompt caching; a ChatGPT plan gets the prompt cache key as `session_id` (ddecr_providers.22). A header configured on the API or connection wins over these.

## Provider presets <!-- id: ddecr_providers.14 -->

**Purpose.** Reach a known service or local program without looking up its address. The API editor starts with a provider: a preset of protocol and address in `ui/nuxtui/src/stores/api-providers.ts`. It is not saved; the row keeps protocol and address, and the editor finds the provider back from them. The most used ones come first: OpenRouter, NanoGPT, then DeepSeek, Anthropic, xAI and OpenAI directly, then the ChatGPT plan (ddecr_providers.17); the others follow by name. All presets but OpenRouter, NanoGPT, Anthropic, the ChatGPT plan, KoboldCpp and the picture programs use the `openai` protocol; what a service adds on top of it is not covered. Addresses are the ones in each provider's documentation, checked 2026-12-26 and 2026-12-27:

| Provider | Address | Documentation |
|---|---|---|
| Anthropic | `https://api.anthropic.com/v1` | platform.claude.com, Messages API: own protocol (ddecr_providers.3) with prompt caching; the key goes in `x-api-key` |
| ArliAI | `https://api.arliai.com/v1` | arliai.com/quick-start |
| Chutes | `https://llm.chutes.ai/v1` | chutes.ai/llms.txt |
| Cohere | `https://api.cohere.ai/compatibility/v1` | docs.cohere.com/docs/compatibility-api |
| DeepInfra | `https://api.deepinfra.com/v1/openai` | docs.deepinfra.com |
| DeepSeek | `https://api.deepseek.com` | api-docs.deepseek.com |
| Featherless | `https://api.featherless.ai/v1` | featherless.ai/llms.txt |
| Fireworks | `https://api.fireworks.ai/inference/v1` | docs.fireworks.ai/tools-sdks/openai-compatibility |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | aistudio.google.com/docs/openai |
| Groq | `https://api.groq.com/openai/v1` | console.groq.com/docs/openai |
| Infermatic | `https://api.totalgpt.ai/v1` | infermatic.ai/docs |
| LLM Gateway | `https://api.llmgateway.io/v1` | docs.llmgateway.io; its terms allow keeping copies of flagged requests, which the form says |
| Mancer | `https://neuro.mancer.tech/oai/v1` | mancer.tech/resources/api-docs-webui.yml; prices in credits, so none are shown |
| MiniMax | `https://api.minimax.io/v1` | platform.minimax.io |
| Mistral | `https://api.mistral.ai/v1` | docs.mistral.ai/openapi.yaml |
| Moonshot (Kimi) | `https://api.moonshot.ai/v1` | platform.kimi.ai/docs/api/chat |
| Novita | `https://api.novita.ai/openai/v1` | docs.novita.ai/guides/llm-api |
| OpenAI | `https://api.openai.com/v1` | platform.openai.com |
| OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | opencode.ai/docs/go |
| Together | `https://api.together.ai/v1` | docs.together.ai/docs/openai-api-compatibility |
| xAI | `https://api.grok.com/v1` | docs.grok.com |
| Z.AI (GLM) | `https://api.z.ai/api/paas/v4` | docs.z.ai/api-reference/introduction; the Coding Plan's address is for coding tools and not offered |
| llama.cpp server | port 9931 (8080 in older versions) | tools/server/README.md |
| LM Studio, Ollama | ports 1234, 11434 | lmstudio.ai/docs, docs.ollama.com |
| TabbyAPI, text-generation-webui | port 5000 | config_sample.yml, OpenAI API wiki page |
| KoboldCpp | port 5001, own protocol | project wiki |
| Automatic1111, Forge, SD.Next | port 7860, `a1111` protocol; the first two need `--api` | API wiki page, `/docs` of the program |
| ComfyUI | port 8188 (8000 in the desktop app), `comfyui` protocol | docs.comfy.org |
| SwarmUI | port 7801, `swarmui` protocol | docs/API.md of the project |

- A bare host and port (`fixed`) means `/v1` below it for the `openai` and `anthropic` protocols, where all these programs keep the API; the other protocols carry their own paths.
- Mistral's published request schema allows no unknown fields and lacks `stream_options`, so requests to `api.mistral.ai` leave it out.
- Test on an API reads the model list. OpenRouter, NanoGPT, Chutes, DeepInfra, Featherless, LLM Gateway, Mancer, Novita and OpenCode Go show that list without a key, so a passed test says nothing about the key; the editor says so. Test on a chat connection uses the key.
- Each model list names limits, prices and abilities its own way; `server/internal/api/openai.go` reads the names of these providers. A price in an unknown unit is not shown.
- Left out: Perplexity, whose own chat models have ended there; Cerebras, Nebius, Qwen and SiliconFlow, which work through Other.

refs: server/internal/api/openai.go, ui/nuxtui/src/stores/api-providers.ts

### Tried for real <!-- id: ddecr_providers.15 -->

- KoboldCpp 1.127.1 (2026-12-30): chat, Stop, swipe, party reply, loaded context size, pictures. Its thinking switch needs `--jinja` on its side and was not tried; its transcription is not used by the app.
- LM Studio 0.4.32 (2026-12-30): chat, Stop, swipe, party reply, reasoning, loaded context size. A thinking model spends the reply's token limit on its thoughts first, so a low `max_tokens` can leave no answer.

### Future hooks <!-- id: ddecr_providers.16 -->

- Web search through Anthropic's own server tool.

## ChatGPT plan <!-- id: ddecr_providers.17 -->

**Purpose.** Pay chats with the ChatGPT plan the user already has. OpenAI offers this as [Sign in with ChatGPT, plan usage](https://developers.openai.com/siwc/token-sharing-open-source) for open-source and locally hosted apps. It is a preview and may change. Checked 2026-12-27.

refs: server/internal/chatgpt/

### What OpenAI allows <!-- id: ddecr_providers.18 -->

- A locally hosted app may use it without asking. A paid or remotely hosted one needs OpenAI's approval, so an installation shared with other people is not covered, and a plan is for its owner only.
- The app registers itself at the first sign-in (`dynamic_agent_client`). Another program's client id, such as the Codex one, is never used.
- Uses count toward the plan's own limits, together with ChatGPT. OpenAI decides what share another app gets.

### Ownership <!-- id: ddecr_providers.19 -->

| Concern | Owner |
|---|---|
| OAuth steps, token refresh, sign-out | `server/internal/chatgpt` |
| Tokens at rest | `secrets`, one record per account under `chatgpt:<id>`; `chatgpt:host` names this installation to OpenAI |
| Requests, streams, model list | `chatgpt` protocol in `server/internal/api/chatgpt.go` |
| Which API uses which account | the API row's `secret_name` |
| Sign-in form | `ui/nuxtui/src/components/connections/ChatGptSignIn.vue`; wording from [OpenAI's guidelines](https://developers.openai.com/siwc/ui-ux-guidelines) |

refs: server/internal/api/chatgpt.go, server/internal/chatgpt/, ui/nuxtui/src/components/connections/ChatGptSignIn.vue

### Signing in <!-- id: ddecr_providers.20 -->

1. `POST /chatgpt/sign-ins` starts an attempt (PKCE, state, nonce) and returns OpenAI's page. One attempt waits at a time, for 15 minutes.
2. OpenAI sends the browser back to `http://127.0.0.1:<port>/auth/callback` and accepts no other address, whatever address the app is opened at. A listener there finishes the sign-in when the browser runs on the server's computer.
3. From a phone, another computer, or with the server in a container, the browser shows a page it cannot open. The user pastes its address into the form (`POST /chatgpt/attempts/{id}/finish`). Its code works once, and only with the verifier that stays on the server, so plain HTTP at home does not expose the account.
4. The ID token is checked (RS256 signature, issuer, client, nonce, expiry) before anything is stored.

Access tokens last an hour and are renewed 5 minutes ahead, one renewal at a time because a refresh token works once. A sign-in unused for 30 days ends.

### Guarantees <!-- id: ddecr_providers.21 -->

- Tokens go to OpenAI's address only: a `chatgpt` API has no address of its own to set, and no other protocol takes a `chatgpt:` secret.
- Tokens are in no answer, log, error text, or export. `/secrets` neither lists nor changes these records.
- Signing out revokes the session and drops the tokens. The account stays listed while an API uses it. When OpenAI could not be told, the user is told to disconnect the app in ChatGPT.

### Requests <!-- id: ddecr_providers.22 -->

`POST /responses` with `store: false`, always as a stream. Every message keeps its place; system messages become `developer` ones, because system items are refused. The `instructions` field is not used: in the other program named below, on a real plan, 56% of the prompt was read from the cache with it, and 83% of a possible 83% with the same text as the first `developer` message (2026-12-30, a few conversations). `prompt_cache_breakpoint` and `prompt_cache_options` are refused there and never sent. Of the options only `reasoning_effort` and the prompt cache key are sent: the plan refuses temperature, top P, a reply limit, and `previous_response_id`. It answers chats only. The prompt cache key also goes along as the `session_id` header: with the key in the body alone the plan replaces it with a new one on every request, and nothing is read from the cache (measured in another program of the same author, 2026-12-30: three calls of 7.2k tokens read 0, 0, 0 before and 0, 7206, 7225 after). OpenAI's pages do not mention the header. Calls without a key, such as guided adds, send neither. No cost is shown, as nothing is billed per token.

### Failure modes <!-- id: ddecr_providers.23 -->

- Plan used up: an error that names the usage page, not tried again.
- Plan use not allowed at sign-in: the API says so, and signing in again asks for it.
- Session ended at OpenAI: tokens are dropped and the API asks for a new sign-in.
- Sign-in service unreachable: the current token serves until it ends, then the reply fails and can be tried again.

Not built: reasoning summaries, web search, WebSocket transport.

## Model call usage <!-- id: ddecr_providers.24 -->

Purpose: let the user compare what role play costs and check the app's numbers
against the provider's own records.

refs: server/internal/usage/

### Ownership <!-- id: ddecr_providers.25 -->

- `internal/provider` reports each tagged call once, when it ends
  (`calls.go`; pictures and speech in `media_calls.go`). It is the single point every call passes through,
  so parallel calls and retries each produce their own record.
- `internal/usage` alone writes and reads `llm_call`: in the chat database, or in
  the profile database for a call that belongs to no chat (a library entity's
  picture or guided text, a manual compression).
- Callers only attribute a call (`provider.CallTag`: chat, purpose, job,
  stage). A call without a purpose, such as a connection test, is not recorded.

refs: server/internal/provider/, server/internal/provider/calls.go, server/internal/provider/media_calls.go, server/internal/usage/

### Guarantees <!-- id: ddecr_providers.26 -->

- Provider-reported counts and local estimates are stored apart. Provider
  counts exist only when the response carried usage; a stopped or failed call
  usually has estimates only.
- `prompt_tokens` is the whole prompt, cached part included. Anthropic-shaped
  `input_tokens` has the cache read and write counts added to it.
- The provider's usage object is kept verbatim, with the response id, served
  model and served provider, for matching against provider records. The line of
  a call starts with the served provider ("via DeepInfra"), so that a cache lost
  to a switch of upstream can be seen.
- `cost_usd` is only what the provider reported. `est_cost_usd` prices the call
  from the prices the API's own model list states, else the model catalog's, at call time and is empty when the price is unknown (see providers.md (ddecr_providers.1)).
  On a subscription that charges nothing to the balance, the provider's list
  price (OpenCode `list_cost`) is recorded as its cost.
- NanoGPT states what a picture cost beside the reply (`cost`), so its pictures have a
  billed cost, with reference pictures included.
- Picture and speech calls count what providers bill them by: `images`,
  `input_chars`, and `audio_seconds` (read from MP3, WAV and Ogg Opus; 0 when
  the format does not say). They carry no token estimates. A speech reply has no
  usage object, so its cost is always an estimate; its response id is the
  provider's `X-Generation-Id` header when sent.
- Speech is priced per character, or per second plus input tokens; pictures by
  reported tokens when the model has a picture token price, else per picture. Prices by
  pixel, size or quality are not known, so those calls have no estimate.
- A track is priced by NanoGPT's own music list: per track, per second, or per interval
  begun, with its minimum. A model billed by computing time has no estimate. The list is
  read again with the chat list, once a day.
- The request body (no headers, so no credentials) is kept for the newest 100
  calls of each database that have one; speech calls keep none, as their text is the
  chat row's.
- Requests and error texts are deleted after `usage.details_days` (profile, 14 by default), at
  reads, at new records, and twice a day in all chats. The call stays with its counts, cost and
  timing, marked `details_expired`. Chats, messages and pictures are never touched.

### Rebuilds and appends <!-- id: ddecr_providers.27 -->

- Every call with a chat prompt carries `build`: whether the prompt was rebuilt
  and why (reasons: prompting-scroll.md (ddecr_prompting.28)),
  `build_ms` (the engine's time to put the prompt together), the context size and
  model limit, and the instruction and lore tokens. Older records have none and are
  not counted, so a chat counts from its first tracked turn (`since`).
- `builds` in the chat overview counts turns of the main reply. A turn is a sent
  message with its retries, swipes and continues; a send that got no answer and
  the next one are the same turn. It is a rebuild when any of its calls rebuilt.
- `rebuild_time` and `append_time` take one measurement per turn, from the call
  that set its kind, so fast swipes do not flatter the averages.
  `first_token_ms` is the provider's part of the wait, `build_ms` the app's.
- `hint` (also `rebuild_hint` in the context preview) appears while recent turns
  keep rebuilding for `room`; no other reason counts. `scroll.RebuildHint` owns the
  rule: at least 3 such turns, closer together than a quarter of the automatic interval
  of the context size (2 to 4 turns), at the current context size. Turns that fill the
  room and then cause a rebuild are the normal cycle and never raise it. It is information
  only; a client may offer to hide it.

### Failure <!-- id: ddecr_providers.28 -->

Recording is diagnostic: a failed write is logged and dropped and never fails
the reply. Records are deleted with their chat and are not copied to branches.

### Routes <!-- id: ddecr_providers.29 -->

`GET /chats/{id}/usage`, `GET /chats/{id}/usage/{call}`, `GET /usage`
(totals per chat, and `other` for calls that belong to no chat), `GET /usage/other`,
`GET /usage/other/{call}`.
