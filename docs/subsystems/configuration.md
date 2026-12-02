# Configuration

## Status

current

## Scope

Runtime settings from process boot to one request; the per-key owner inventory is [configuration-owners.md](configuration-owners.md).
The shipped prompt text itself belongs to the defining subsystem; `defaults/defines` is only its seed source.

## Owners

`defaults` (strict load and merge), `jsonc` (template comments and text blocks), `user` (profile store and sparse patch), `chatsettings` (chat keys), `sparse` (merge policy), `seed` (materialization and provenance).

## Overview

Three durable scopes: application, profile, local.
`profile domain` selects profile-owned data; `request` is one-shot and never persisted.
A missing local value inherits, an explicit local value overrides, and `clear` returns to the inherited value.

## Precedence

Application listen host: `-listen` > `CHRONICLES_LISTEN` > `system.listen` > `app.listen`.
Application port: `-port` > `CHRONICLES_PORT` > `system.port` > `app.port`; `-listen` cannot be combined with a nonzero `-port`.
Other application values come from explicit flags/env or `defaults/configs` (`app.sqlite.*`, spaces, companion, server compression).
Profile values: `defaults/defines` plus `defaults/configs` materialize into `user.config`; the profile copy is the runtime value and shipped files are never re-read per request.
JSONC templates accept `//`/`/* */` comments and `<<< ... >>>` raw text blocks; `jsonc.Expand` runs before strict JSON decode.
Layered values: `builtin defaults -> user.config.<domain> -> domain customize -> universe_settings.<key>`.
`PATCH /user` uses `sparse.MergeDeep`: objects merge, `null` deletes, arrays/scalars replace, and `clear` wins over a value in the same patch.
`chatsettings.Merge` applies the same precedence to typed chat override structs; clear and unknown keys are rejected.

## Ownership

| Scope | Store | Writer | Reader |
|---|---|---|---|
| Application | flags/env, `system_config`, `defaults/configs` | `main`, admin routes | managers, UI |
| Profile | `profile.db` `user.config` | `user.Patch`, `seed.Service` | profile managers |
| Profile domain | api/connection, universe card, party row | owning managers | `chat`, `scroll` |
| Local | chat `universe_settings` | `chatsettings` | `chat`, `scroll` |
| Request | request body | `httpapi` | one manager call |

## Invariants

- One `user.config` store plus `profile_seed` provenance; there is no `profile_defaults` table and the one-time `legacy_prompt_snapshot` key is consumed at open.
- `seed.Service.ApplyMissing` writes only leaves a profile lacks; a second open is a no-op, and a shipped version bump never overwrites an edited leaf.
- `POST /profile/seeds/reimport` rewrites only selected units; `mode:"skip"` previews and is idempotent.
- The seed-update prompt compares a catalog hash (unit ids + versions) with `user.config.seed_update_skipped`; only `POST /profile/seeds/skip` writes the marker, and it stays unset when nothing is outdated.
- `GET /profile/seeds` returns each outdated unit's server-computed shipped-vs-current leaves; the browser never maps a seed id to a config path or resolves a shipped baseline.
- Per-universe generation overrides live in the profile `universe_override` table, never on a card.
- Profile reset clears content and `profile_seed`, then re-applies missing values; API connections, secrets, and account state survive unless `clear_connections` is set; `ui`, `layout`, `history`, and `debug` survive.
- `GET /profile/effective` is the one inherited-value read; the client caches it and never mirrors a shipped baseline.
- Missing `configs/profile.json` is a startup error; there is no Go fallback prompt copy.
- `0` is a real stored value in Scroll settings (`rebuild_turns: 0` means auto); absent and `0` both resolve as documented by the engine.

## Interface

- `GET /defaults` (seed/origin view), `GET`/`PATCH`/`PUT /user`, `GET /profile/effective`, `GET /profile/seeds`, `POST /profile/seeds/reimport`, `POST /profile/seeds/skip`, and `POST /profile/reset`.
- `defaults.LoadWithOverride`, `user.Patch` / `PatchGuided` / `ClearGuided`, `seed.Reimport`, `chatsettings.Merge`.
- Registration points: `user.ConfigDomains` for clear-name validation; `defaults/defines` and `defaults/configs` for shipped keys.

## Failure modes

- Unknown shipped key or unknown `guided_*.txt` scope -> startup error naming the file and key.
- Unknown `clear` name -> `400` validation error; a key with no reader is dead and must be removed.
- A client baseline or hand-built resolver drifts from the server; see the second-owner table in [configuration-owners.md](configuration-owners.md).
