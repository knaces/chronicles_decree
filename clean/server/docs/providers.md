# Providers, connections, models

**Purpose.** Speak every supported LLM/image protocol through one provider layer, resolve connection and API settings and secrets, and provide model metadata, tokenization, and context limits as shared services. Prompt assembly and chat never touch provider wire formats.

## Protocol and transport

- Closed protocol registry (`openai`, `openrouter`, `nanogpt`, `koboldcpp`): each protocol owns request body framing, streaming parse, model listing, and health check. Unknown read protocols never silently become OpenAI at write time; registration is validated.
- One transport path builds URL/headers/auth (`bearer`, `x-api-key`, or explicit header), applies body merge order (typed fields -> explicit params extension -> provider routing object -> raw request JSON), parses SSE tolerantly (keepalives, reasoning/usage aliases, in-band errors as upstream errors, non-SSE 200 bodies rejected), enforces header/idle/overall timeouts, and surfaces typed upstream errors.
- Provider routing fields (allow/order/fallback) are protocol-owned; sticky provider is part of the cache identity.
- Regex transforms are not transport concerns: request transforms run in the prompt message renderer and response transforms in the reply/action pipeline. The provider layer is pure wire transport; future raw-body passthrough (D-083) is an explicit protocol seam.

## Connections and secrets

- **API row:** protocol, base URL, endpoint mode (`api` stored URL, `fixed` host/port, `client` requesting client IP/port; no unimplemented bridge mode), auth header mode, extra headers, max concurrency.
- **Connection:** type, model, tokenizer, options (chat/image), provider config/routing, multimodal/image fields, extra header, max concurrency, scroll/party-specific fields, context size.
- Effective concurrency = min(API, connection), enforced at one point in the generation scheduler. Settings are snapshotted at job admission.
- Secrets are referenced by name/account; plaintext is write-only and encrypted at rest. Deleting an API or secret is blocked while referenced.

## Options and context

- Chat and image options are one typed schema each, parsed once; `max_tokens`/`max_completion_tokens` merge into one output cap; cache identity includes only cache-affecting fields.
- Context size is required and positive (no implicit numeric fallback); setup may prefill it from model metadata, but the stored value is explicit. Model metadata (`context_window`) is informational.
- Passthrough extension params are explicit and validated; unknown keys are never silently merged into provider bodies.

## Tokenizer and model catalog

- Tokenizer: explicit connection choice -> model-name inference -> default BPE set -> rune-count fallback. BPE tables load lazily and cache per encoding; failure degrades to rune counts. Counts are connection-specific.
- Model catalog: one modelinfo owner; LiteLLM snapshot cached under the data cache with a 24h TTL and background refresh; failed refresh preserves the prior cache. Upstream provider catalogs are cached the same way; a miss fetches synchronously and falls back to prior/empty with warnings.
- Lookup precedence: exact `provider/model`, `model`, base before suffix. Enrichment happens at the API/model-list boundary, not inside domain calls.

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
- Cache identity captures exactly the settings that change the resolved provider request; settings changes create a new job snapshot and never mutate a running job.

## Failure modes

- Auth/4xx/5xx/network -> typed upstream error with status; retries only before first delta (policy in generation).
- Timeout -> stream/request error; no silent hang past configured limits.
- Missing or undecryptable secret -> explicit configuration error at admission.
- Catalog refresh failure -> prior cache retained; model unknown -> explicit surfaced absence/default, never a fabricated number.

## Future hooks

- **D-141:** export/import connection + API rows + options with secret references only; unresolved secrets reported; reuse library identity/validation.
- **D-162:** model metadata fallback chain (snapshot -> litellm -> models.dev -> explicit surfaced default) with documented precedence and one owner.
- **Context-size backfill/server requirement:** fill blank context sizes explicitly from model max or an explicit fallback, reject blank at the API, remove the old fallback constant.
- **D-005 TTS:** add a `tts` connection type and protocol adapter behind the same registry/options/secret contract.
- **D-083** raw captured request replay via an explicit raw-body seam; **D-153/D-134** image stage/textgen hooks; provider capabilities (vision, reasoning, tools) exposed as metadata.

## Dropped legacy

- Fake transport-boundary regex claim; unimplemented `bridge` endpoint mode; silent OpenAI fallback on unknown write protocols; hidden context-size constant; opaque params merging; multi-owner model metadata.
