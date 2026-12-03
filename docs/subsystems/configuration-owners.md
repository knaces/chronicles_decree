# Configuration owners

## Status

current

## Scope

Per-key ownership for runtime settings, including keys that intentionally have no config path.
The scope chain, seeding, and materialization contract is [configuration.md](configuration.md).

## Owners

No additional package; every resolver below is owned by [configuration.md](configuration.md).

## Overview

A runtime key has exactly one resolver and one consuming surface.
Editors read resolved values; they never recompute defaults or caps.
A key with a stored value and no reader is dead, not a fallback.

## Precedence

`application -> profile -> profile domain (selected connection/card/scenario) -> local (chat/request)`.
A missing local value inherits; `clear` returns to the inherited value; no third layer exists between profile and local.

## Ownership

| Key family | Owner (resolver) | Consumer |
|---|---|---|
| Listen, port, TLS, data/webui/root paths | `main.resolveListen`, `main` flags | HTTP server, spaces |
| `app.sqlite.*`, `app.spaces.idle_minutes`, `app.debug.reset_pre_auth` | `main` -> `storage.Options`, `space.Manager`, `bootstrap` | storage, reaper, bootstrap |
| `app.companion.*`, `app.compression.server.*`, `app.starter.*` | `main` -> `companion`, `compressor`, `defaults.Starter` | supervisor, server worker, starter picker |
| `user.config.compressor.profile` / `.rate` (seeded from `app.compression`) | `compressor.ProfileFromConfig` / `ConfigFromProfile`, Settings -> Compression | Scroll C share, browser compression worker |
| `user.config.scroll` (grouping + lore) | `scroll.profileScroll` ([prompting-scroll.md](prompting-scroll.md)) | lore ceiling, grouping, budget composition |
| connection `config.scroll.budget` / `.cache` | `api.ResolveConnection` -> `scroll.connectionScroll` ([prompting-scroll.md](prompting-scroll.md)) | budget and cache engine |
| chat `context.settings` | `chatsettings.ContextSettings` | Scroll max-window override |
| connection `context_size`, `party_specialized` | `api.ChatOptions.ContextSize`, `ConnectionConfig.PartySpecialized` | required connection Context size (editor defaults to model max or 32768); party-window fallbacks |
| `user.config.image`, `.history`, `.party` | `chat` sparse settings layers | image, history, party resolution |
| Connection `image_*` fields | `chat.ProfileImageDefaults` snapshot into `connections.config` at create/backfill; per-field reset copies the current profile value | image pipeline |
| `user.config.connections.party_response_connection`, `.party_generation_connection` | `chat` party connection chain | party and universe generation |
| `user.config.connections.chat_connection` | WebUI `chat-explorer` | new-chat picker preselection only; `chat.CreateSession` never reads it |
| `user.config.guided` + `DELETE /guided/{kind}` seed reimport | `guided` request builder | `/guided` routes |
| `user.config.regex` | `regex` engine | request and response transforms |
| `user.config.promptbook` + `promptbook` table | `promptbook.Manager` | Scroll static and post entries |
| `user.config.defaults_promptbook_names` + `POST /promptbook/{name}/reset` | `space` seed, `promptbook` delete route | promptbook library shipped/edited view |
| `user.config.debug.store_payload` | `chat.storePayloadEnabled` | payload capture |
| `user.config.ui`, `.layout` | WebUI `state/ui.ts`, `state/layout.ts` | client only (server stores opaque) |
| `system_config.auth.mode` | `auth.Manager` | request authentication |
| Model catalog URL and TTL | `modelinfo.DefaultURL`, `modelinfo.DefaultTTL` | catalog cache |

## Invariants

- One owner per key; a second resolver with a different precedence is a bug.
- Profile connection defaults are edited in Settings -> Generation -> Defaults (normal chat, party text, universe reaction, image, image text); the Settings -> Connections quick set reuses the same sparse owners, writes only the selected type, and leaves other defaults absent.
- The profile `image.trust_proxy` toggle lives in Generation -> Images; Chat Settings -> Images keeps the per-chat override.
- Connection chat options have one parser, `api.ResolvedConnection.ChatOptions`; `ChatOptions.OutputCap()` is the only cap merge.
- A connection image field is the stored snapshot; `chat` image resolution may fall back only for a legacy empty value until the one-time `connection_image_materialized` sweep.
- `GET /profile/effective` is the only inherited-value read for editors; its `defaults.image` is the profile image layer, and `/defaults` is origin/seed/guided provenance only.
- Browser compression reads the seeded `user.config.compressor`; only a pre-seed/offline read may use code defaults, never `defaults/configs/app.json`.
- A Go constant with no config path is an owner by definition; document it here instead of adding a seed.
- Compression profile is profile-owned (`user.config.compressor.profile`); `scroll` consumes it for the C share and never stores a keep rate.
- `0` sentinels stay meaningful: connection `scroll.budget.rebuild_turns: 0` = auto on that connection's budget; blank `party_specialized` windows stay unset.
- The connection editor requires Context size and defaults it to the model catalog max or 32768; only legacy blank rows still resolve to the 48000 fallback until the deferred backfill, and a legacy Advanced copy without all shares is normalized to Simple.
- A new key lands in this table with its reader in the same change; otherwise it is dead and removed.

## Interface

- `GET /profile/effective` (image, history, party, defaults, scroll, compression, seeds), `GET /defaults`, `GET`/`POST /profile/seeds*`.
- Shipped leaf values are generated in [../generated/defaults.md](../generated/defaults.md); this page is the owner map, not a value copy.

## Failure modes

- Guided preview builds a partial `api.ResolvedConnection` for token counting only; it must not grow into a second resolver.
- `webui/app/src/components/settings/settings-system.ts` repeats SQLite cache numbers for guidance; server values win.
- `user.config.connections.chat_connection` is a WebUI preselection: a stale id only falls back to last-used/first in the new-chat picker and never creates or resolves a chat.
- WebUI `debug.storePayload` is encoded to snake `store_payload` on write; the server accepts snake only.
- A stored value with no reader (or a mirrored client default) drifts silently; the matrix is the review point.
