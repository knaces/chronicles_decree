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
Other application values come from explicit flags/env or `defaults/configs` (`app.sqlite.*`, spaces, companion, `app.compression.server.*`).
Browser compression: `user.config.compressor` is seeded from `app.compression` at profile creation; the browser never reads the shipped block.
Profile values: `defaults/defines` plus `defaults/configs` materialize into `user.config`; the profile copy is the runtime value and shipped files are never re-read per request.
Deployment overrides (`<data>/defaults/configs`) layer after shipped configs and may set only `app.*`, `connection.*`, and `user.scroll.*`; defines stay shipped-only.
JSONC templates accept `//`/`/* */` comments and `<<< ... >>>` raw text blocks; `jsonc.Expand` runs before strict JSON decode.
Layered values: `builtin defaults -> user.config.<domain> -> domain customize -> universe_settings.<key>`.
Connection image fields are stored snapshots of the profile image layer; a connection never resolves `defaults/defines` itself.
`PATCH /user` uses `sparse.MergeDeep`: objects merge, `null` deletes, arrays/scalars replace, and `clear` wins over a value in the same patch.
`chatsettings.Merge` applies the same precedence to typed chat override structs; clear and unknown keys are rejected.

## Ownership

| Scope | Store | Writer | Reader |
|---|---|---|---|
| Application | flags/env, `system_config`, `defaults/configs` | `main`, admin routes | managers, UI |
| Profile | `profile.db` `user.config` | `user.Patch`, `seed.Service` | profile managers |
| Profile domain | api/connection, universe card, party row | owning managers | `chat`, `scroll` |
| Connection image | `connections.config` image keys | `api.Manager` create + one-time backfill | `chat` image pipeline |
| Local | chat `universe_settings` | `chatsettings` | `chat`, `scroll` |
| Request | request body | `httpapi` | one manager call |

## Invariants

- One `user.config` store plus `profile_seed` provenance; there is no `profile_defaults` table and the one-time `legacy_prompt_snapshot` key is consumed at open.
- `seed.Service.ApplyMissing` writes only leaves a profile lacks; a second open is a no-op, and a shipped version bump never overwrites an edited leaf.
- `POST /profile/seeds/reimport` rewrites only selected units and optional dotted leaves or object subtrees; a subtree reset replaces the shipped object and drops profile-only keys; `mode:"skip"` previews and is idempotent.
- A leaf reset updates only that leaf's provenance hash; the unit stays outdated until every shipped leaf matches the catalog.
- The seed-update prompt compares a catalog hash (unit ids + versions) with `user.config.seed_update_skipped`; only `POST /profile/seeds/skip` writes the marker, and it stays unset when nothing is outdated.
- `GET /profile/seeds` returns server-computed shipped-vs-current leaves for every edited or outdated unit; the browser never maps a seed id to a config path or resolves a shipped baseline.
- Per-universe generation overrides live in the profile `universe_override` table, never on a card.
- Profile reset clears content and `profile_seed`, then re-applies missing values; API connections, secrets, and account state survive unless `clear_connections` is set; `ui`, `layout`, `history`, `debug`, and the `connection_image_materialized` marker survive.
- Existing connection image snapshots are not rewritten by a profile reset; a per-field reset writes the current profile image value when the user asks.
- `api.Manager` seeds empty image/multimodal connection fields from `chat.ProfileImageDefaults` on create; the one-time `connection_image_materialized` sweep fills only empty fields and missing focus keys on existing rows.
- `GET /profile/effective` is the one inherited-value read; its `defaults.image` block is the profile image layer (before connection customization), while `defaults.party` stays the built-in baseline; the client caches it and never mirrors a shipped baseline.
- `user.config.party_generation`/`.universe_generation` are full values: profile replaces (empty disables), chat appends, `clear` restores profile.
- Prompt seed units keep empty shipped strings as explicit leaves; an empty header, footer, or delimiter is a reset target, not an untracked key.
- `user.config.defaults_promptbook_names` maps a shipped preset display name to its canonical entry; `shipped` requires that mapping, and reset rewrites only that existing entry. Deletion clears the mapping, so a re-created same-display entry is never shipped; profile reset clears the map and reseeds the presets.
- `defaults_promptbook_names` is internal lifecycle state: never seeded, and a `clear` naming it is rejected.
- `chat` `profileApply` replaces materialized profile domains; the chat patch keeps sparse inherit/append/zero rules.
- Missing `configs/profile.json` is a startup error; there is no Go fallback prompt copy.
- `0` is a real stored value in connection Scroll settings (`scroll.budget.rebuild_turns: 0` means auto on that connection's budget); absent and `0` both resolve as documented by the engine.

## Interface

- `GET /defaults` (seed/origin view), `GET`/`PATCH`/`PUT /user`, `GET /profile/effective`, `GET /profile/seeds`, `POST /profile/seeds/reimport` (unit + optional leaf scope), `POST /profile/seeds/skip`, `POST /profile/reset`, `DELETE /guided/{kind}` (guide reset), and `POST /promptbook/{name}/reset`.
- `defaults.LoadWithOverride`, `user.Patch` / `PatchGuided` / `ClearGuided`, `seed.Reimport`, `chatsettings.Merge`.
- Registration points: `user.ConfigDomains` for clear-name validation; `defaults/defines` and `defaults/configs` for shipped keys.

## Failure modes

- Unknown shipped key or unknown `guided_*.txt` scope -> startup error naming the file and key.
- Unknown `clear` name -> `400` validation error; a key with no reader is dead and must be removed.
- A client baseline or hand-built resolver drifts from the server; see the second-owner table in [configuration-owners.md](configuration-owners.md).
