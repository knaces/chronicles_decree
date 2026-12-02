# Connection settings and pickers

Open work for D-157, D-160, D-140, and D-141; deferred lead D-073. Owners: `server/src/api/`, `server/src/scroll/`, `server/src/chat/`, `server/src/user/`, `server/src/httpapi/`, `webui/app/src/components/settings/`, and `webui/app/src/state/connections.ts`.

## D-157 - connection quick set

- Add compact per-type profile connection defaults to the connection surfaces (activity-rail picker and/or Settings -> Connections).
- Write the existing owners `user.config.connections.*` and `user.config.image.image_connection` through the profile sparse patch and the shared capability predicates/pickers.
- No new page or settings store; Settings -> Profile stays the full editor (`_connDefaults` is the only writer).
- Tests cover the write and the absence (unset stays inherited).

## D-160 - connection cache groups

Derived, read-only view over the existing API + connection + chat-options layers; it does not add a third connection layer or a second settings owner.

### Contract

- `api` owns provider cache identity. `ResolvedConnection.CacheIdentity(account)` stays the base `base URL + secret account + model` identity.
- Add `api.CacheVariant(rc, opts)` hashing only options that can change the provider's cached prefix. Add `api.CacheKey(rc, account, opts)` = base identity + variant.
- `scroll.identityFor` and `chat.generationIdentity` switch to `CacheKey`, so editing reasoning creates a new engine/cache entry. No new notify kind is needed: the next pull resolves the new identity and old engines age out by cache TTL.
- Cache-affecting options: `reasoning_effort`, `reasoning_min_tokens`, `reasoning_max_tokens`, `request_reasoning`, `request_json`, `provider_config`, `upstream_provider`, and `provider_sticky`.
- Non-affecting options stay out of the key: `temperature`, `top_p`, `top_k`, `min_p`, `top_a`, penalties, `seed`, `stop`, `stream`, `max_tokens`/`max_completion_tokens`, `context_size`, `timeout_secs`, and `path`.
- Canonicalize `request_json` and `provider_config` before hashing so whitespace-only edits do not split a group.
- `GET /connections/cache-groups` returns base groups and their cache variants. It resolves the secret account label, never the secret value.
- Groups cover text-capable connections (`chat`, `multimodal`, `image_textgen`). `image`-only rows do not share a text prefix cache and are excluded from the table.
- The route resolves each connection best-effort; an unresolved connection is skipped and the response stays `200`. It never fails the whole list.
- Settings -> Connections adds a read-only Cache groups view. Selecting a connection highlights every connection with the same `CacheKey`; a member of the same base group with a different variant is labeled "separate cache".
- No new settings store, page, or connection editor. The table is derived data over the existing connections, APIs, secrets, and chat options.

### Option matrix

| Option | Affects cache key | Reason |
|---|---|---|
| `reasoning_effort`, `reasoning_min_tokens`, `reasoning_max_tokens`, `request_reasoning` | yes | Providers may partition or alter the cached prefix by reasoning mode |
| `upstream_provider`, `provider_sticky` | yes | Aggregate routers may route to a different provider cache |
| `request_json`, `provider_config` | yes | Opaque body/template changes can change the prefix or cache controls |
| `temperature`, `top_p`, `top_k`, `min_p`, `top_a` | no | Sampling does not change the prompt prefix |
| Penalties, `seed`, `stop`, `stream` | no | Decoding options only |
| `max_tokens`, `max_completion_tokens`, `context_size`, `timeout_secs`, `path` | no | Limits/transport only |

### Response shape

```json
{
  "groups": [
    {
      "key": "cg-...",
      "endpoint": "https://api.example.com/v1",
      "provider": "openai",
      "model": "gpt-5",
      "variants": [
        {
          "key": "ck-...",
          "label": "reasoning high",
          "connections": [
            { "id": 1, "name": "Main", "type": "chat", "reasoning": "high" }
          ]
        }
      ]
    }
  ]
}
```

- `key` values are opaque hashes. Do not expose the secret value or raw account identifier; endpoint/model are already visible in the API editor.
- `label` is a short human reason (`default`, `reasoning high`, `router pinned`, `raw request override`, or a combination).
- A group with one connection is still returned so the table can show isolated caches.

### Phases

1. Add `api.CacheVariant`/`CacheKey` and switch `scroll.identityFor` and `chat.generationIdentity` to it. Keep `CacheIdentity` for grouping/display.
2. Add `GET /connections/cache-groups` next to the existing connection routes. Reuse the strict handler pattern; resolve without fetching secret values.
3. Add the client method and a `Cache groups` nav group in `settings-connections.ts`/`connection-editor-views.ts`. Render the table and same-key highlighting; no writes.
4. Update `docs/subsystems/providers.md` (cache key contract) and `docs/subsystems/ui.md` (Settings -> Connections cache view).

### Files

| Area | Owner files | Change |
|---|---|---|
| Cache key | `server/src/api/types.go`, `api/options_test.go` | `CacheVariant`, `CacheKey`, canonical raw JSON |
| Engine identity | `server/src/scroll/engine.go`, `server/src/chat/prompt_identity.go` | use `CacheKey`; reasoning edit yields a new entry |
| Route | `server/src/httpapi/connection_routes.go`, `httpapi.go`, route tests | `GET /connections/cache-groups` |
| UI state | `webui/app/src/api/client.ts`, `state/connections.ts` | cache-groups fetch/cache |
| UI view | `webui/app/src/components/settings/settings-connections.ts`, `connection-editor-views.ts` | nav group, table, highlight |
| Tests | `settings-connections.test.ts`, `connection-editor-views` tests | grouping and highlight |
| Docs | `docs/subsystems/providers.md`, `docs/subsystems/ui.md` | post-implementation contracts |

### Tests

- `api`: two connections differing only in temperature share `CacheKey`; differing reasoning split; differing `request_json`/`provider_config`/router fields split; whitespace-only raw JSON edits do not split.
- `scroll`: two connection rows differing only in reasoning create separate engines; reverting reasoning reuses the original identity.
- `httpapi`: route groups two same-key connections, splits same-base different-reasoning connections, skips an unresolved connection without failing the response, and excludes `image`-only rows.
- UI: table renders a group and its variants; selecting a connection highlights same-key members and marks same-group/different-variant members; empty list renders an empty state.
- Regression: `image`-only connections never appear in a text cache group; `multimodal` and `image_textgen` appear only when they can emit text.

### Failure modes

- Do not hash sampling options. Changing temperature must not split the cache group.
- Do not omit reasoning. Reusing a response id across reasoning levels can resume a chain the provider cached under different conditions.
- A different secret account is a different group even when the base URL and model match.
- One unresolved connection must not fail the whole table; report it as ungrouped/unknown.
- The table is read-only. It must never become a second connection editor or write `params.chat`.
- `CacheKey` changes drop provider cache ids; acceptable pre-1.0, but call it out in the changelog when the formula changes.

## D-140 - upstream provider picker

- Replace the free-text provider slug (aggregate-router upstream; blank = auto) with a cached per-protocol provider list and an editable text selector.
- OpenRouter and NanoGPT expose different provider payloads; add a cached catalog like `model-catalog` and a graceful fallback when a provider cannot enumerate.
- Direct OpenAI/Kobold connections ignore the selector.
- Trigger: aggregate-router users cannot discover a valid upstream provider without external lookup.

## D-141 - connection settings export/import

- Add JSON export/import for connection definitions: the connection, provider endpoint/API row, and chat/image/generation options.
- Secrets stay write-only: export only `secret_name`/account references, never ciphertext or plaintext; import reports unresolved secrets.
- Use existing `library.Resolve` skip/overwrite/copy collision rules and identity allocation for name conflicts.

## D-073 - connection row redesign (deferred lead)

- Connection rows show the name as title and id as meta; the full information-architecture/row redesign is open.
- Verify against the current settings connection list before authorizing.
