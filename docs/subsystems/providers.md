# Providers

## Status

current

## Scope

Provider accounts and connections, protocol registry, endpoint resolution, outbound transport, secrets, token counting, and the model catalog.
Image and media pipeline behavior belongs to `generation.md` (P3).

## Owners

`api` (rows, protocols, transport), `tokenizer` (counters), `secrets` (keys at rest), `modelinfo` (catalog cache).

## Overview

An API row is the provider account: protocol, base URL or endpoint policy, auth, headers, and absolute concurrency.
A connection is one usable configuration on that account: type, model, tokenizer, params, extra headers, and concurrency.
One API backs many connections; a connection never overrides the base URL or auth.

## Precedence

- Connection fields supply model, tokenizer, params, and headers; API headers merge first and `extra_header` overrides per key.
- Concurrency enforces both the API cap (default 2) and the connection cap (default 1), so effective parallelism is the lower.
- Protocol is a closed set: `openai`, `koboldcpp`, `openrouter`, `nanogpt`; write paths reject unknown keys and readers fall back to the OpenAI dialect for legacy rows.
- Endpoint modes: `api` uses the stored base URL; `fixed` uses host and port; `client` resolves the requesting client IP plus port; `bridge` is rejected as unimplemented.
- Tokenizer: explicit connection tokenizer -> model-name inference -> `cl100k_base`; non-BPE values count runes.
- Secrets: API config stores a secret name only; AES-256-GCM with a per-secret nonce and a per-profile 32-byte key file.
- Model catalog: LiteLLM snapshot at `<data>/cache/litellm-models.json`, 24h TTL; a failed refresh keeps the previous catalog.
- Upstream provider catalog: OpenRouter lists providers per account; NanoGPT lists them per model; cached at `<data>/cache/upstream-providers.json` on the same TTL, and a failed refresh keeps the previous list.
- Direct OpenAI/Kobold connections ignore the upstream provider selector; only aggregate routers send `provider`.
- Connection `config.scroll` carries budget and cache lifecycle; lore, grouping, and the compression profile stay profile-owned ([prompting-scroll.md](prompting-scroll.md)). The model catalog `context_window` seeds the editor's required Context size default, not a runtime fallback.

## Ownership

| Value | Owner | Notes |
|---|---|---|
| API row | `api.API` / `APIConfig` | protocol, base URL, endpoint, auth, headers, max concurrency |
| Connection row | `api.Connection` / `ConnectionConfig` | type, model, tokenizer, params, extra headers, max concurrency, `config.scroll` budget/cache |
| Connection scroll | `api.ResolveConnection` -> `ResolvedConnection.Scroll` | nil uses shipped `connection.scroll`; no profile budget fallback ([prompting-scroll.md](prompting-scroll.md)) |
| Resolved target | `api.ResolveAPI` / `ResolveConnection` | folds API plus connection; no caller re-implements |
| Chat options | `api.ChatOptions` | one parser; `OutputCap()` merges both cap spellings |
| Image options | `api.ImageOptions` | path, timeout, request JSON at the transport boundary |
| Protocol registry | `api.protocols` | OpenAI, KoboldCpp, OpenRouter, NanoGPT |
| Secret at rest | `secrets.Manager` | encrypted blob plus nonce; list never returns plaintext |
| Token counter | `tokenizer.ForConnection` | per connection, cached per encoding |
| Catalog | `modelinfo.Service` | cache plus background refresh |
| Upstream provider catalog | `modelinfo.Service.LoadProviders` | protocol/model cache; failed refresh keeps the previous list |

## Invariants

- No provider-level field on a connection and no type or model on an API row.
- A connection type must be supported by the parent protocol: OpenAI, OpenRouter, and NanoGPT support chat, image, multimodal, and image_textgen; KoboldCpp supports chat.
- Chat-capable types are `chat` and `multimodal`; image targets are `image` or `multimodal` with `multimodal.image`; `image_textgen` is a text stage.
- Transport owns SSE parsing: idle cap 180s; in-band error objects and non-SSE 200 bodies fail as `apperr.ErrUpstream`.
- Cache identity is `base URL + secret account + model` joined by NUL; `CacheKey` adds `CacheVariant`, which hashes reasoning, canonical `request_json`/`provider_config`, `upstream_provider`, and `provider_sticky`; sampling and limit options never split it.
- Deletion is guarded: an API in use by connections -> 409; a secret referenced by an API config -> 409.
- Losing a profile `secret.key` makes stored secrets unreadable with an explicit decrypt error.

## Interface

- `GET /providers`, `GET /client-info`, `/apis`, `/apis/{id}/providers?model=`, `/connections`, `/connections/{id}/models`, `/connections/{id}/test`, and `/connections/{id}/health`.
- `api.ResolveAPI` / `ResolveConnection`, `api.NewClient`, `api.ListUpstreamProviders`, `tokenizer.ForConnection`, `secrets.Manager`, and `modelinfo.Lookup`.
- `GET /connections/{id}/models` uses the provider path for the connection type, so image and text catalogs stay separate.

## Failure modes

- Unknown protocol on write -> `400`; a legacy unknown row still dials as OpenAI.
- Missing secret reference -> `400`; deleting a referenced secret or a parent API -> `409`.
- Provider error, malformed stream, or empty reply -> `apperr.ErrUpstream` (`502`).
- A stalled stream closes at the idle cap instead of hanging the job.
- A wrong or missing `secret.key` reports `secrets.ErrDecrypt`, never silent garbage.
- A provider that cannot enumerate returns an empty cached list plus a warning (`200`), so the connection editor still accepts a typed slug.
