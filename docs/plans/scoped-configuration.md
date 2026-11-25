# Scoped configuration: application, profile, local

**Status:** Complete 2026-11-25. C0 **landed**, C1 **decided**, C2 **landed**
(seed machinery + routes + Profile UI) 2026-11-24, C3 **landed** (prompt +
Scroll + compression materialization, profile v20), C4 **landed** (runtime
duplicates removed), C5 **landed** 2026-11-25 (`GET /profile/effective` + UI
provenance), C6 **landed** 2026-11-25 (seed lifecycle/outdated tests,
per-family effective/absence tests, last client baselines removed).
[docs/subsystems/configuration.md](../subsystems/configuration.md) holds the
scope/owner matrix, resolution chains, seed sources, `CO-*` verdicts, and the
materialized seed model.
Absorbs [config-ownership.md](config-ownership.md) as its audit appendix (D-145),
the materialization/seed work in D-138, the seed-update notification project
D-143, and D-148/D-151; D-155 (starter selection) and `CO-25` landed after the
plan closed, and D-158 records the remaining guided content scopes.
**Audit source:** [archived source audit](../archive/audits/source-audit-2026-11-24.md)
`CO-*`, `D-201`, `D-206`, `B-205`, `R-207`, `R-215`.
**Re-review:** every item in this plan is provisional until the inventory phase
below confirms the current code and the intended ownership. Do not refactor
runtime values while reading this plan alone.

## Why

Configuration currently has three overlapping mechanisms:

1. shipped files under `defaults/` read as runtime fallbacks,
2. a `profile_defaults` snapshot seeded once per profile,
3. `user.config`/`universe_settings`/`chatsettings` overrides, plus connection
   and card/scenario fields.

The result is that a value can be application-level in one path, profile-level
in another, and local-level in a third. `defaults/fallback.go` is a second copy
of the shipped text, `space.seedProfileDefaults` backfills a hand-listed subset,
and the WebUI mirrors several server defaults. See `CO-05`, `CO-14..CO-19`,
`D-201`, `R-207`.

This plan defines **one scope model** and makes the profile the owner of every
value a user may want to see or edit. Application configuration is deliberately
small and hard.

## Goal

Three durable scopes with one inheritance path:

```
application (hard, boot-level)
    -> profile (seeded/owned, editable)
        -> profile domain (selected connection / card / scenario)
            -> local (chat)
                -> request (one-shot, explicit)
```

The durable scopes are **three**: application, profile, local. `profile domain`
is profile-owned data selected locally; `request` is a transient local value that
is never persisted. Neither is a fourth scope.

- **Application** values are deployment/process values. They are read once at
  boot, are not seeded, and are changed only by flags/env/system config. This
  surface should stay rare.
- **Profile** values live in `profile.db` and are inserted there on profile
  creation, reset, or explicit reimport. The runtime reads the profile copy, not
  the shipped file.
- **Local** values live with a chat or a single direct generation (chat
  settings, image overrides, guided request overrides, probes). They store only
  deltas and always resolve against the profile.
- **Profile domain** layers (connection, card/scenario) are not a fourth scope:
  they are profile-owned values whose applicability is chosen locally. Their
  precedence within the profile is recorded per value family, never flattened.

Missing local value = inherit. Explicit local value = override. There is no
hidden third fallback between them.

**Scope authority test (decided 2026-11-24):** if an average user should not be
editing it, it is application-level; if it is useful for a user to configure,
it is profile-level and seeded from a default. Profile data (connections, APIs,
secrets, cards, chats) is user data, not a seed. A hardcoded value may exist in
the profile layer for a user-owned concept, but if it is certain to never
change, prefer application level.

**Compression split (decided 2026-11-24):** server-side backup/optional
compression is application-level and admin-only; the client-side optional
compression preference is profile-level (and may be overridden locally per
chat). They are different settings even when they share a keep-rate concept.

## Scope definitions (to verify in Phase 0)

| Scope | Belongs here | Does not belong here |
|---|---|---|
| **Application** | bind/listen/port, TLS, data root, webui/template/universe/character roots, SQLite pragmas, companion launch/process, **server-side compression**, model-catalog URL/TTL, build/version, **auth/system config (admin-only)**, development flags | prompt text, party/universe guidance, user image defaults, user compression preferences, user preferences, connections, content |
| **Profile** | seeded prompt text and guides, regex/promptbook presets, party/universe generation defaults, **client-side compression preferences**, image defaults, scroll defaults, history pull defaults, UI appearance defaults, **connections/APIs/secrets and other user data** | deploy/process values, one-shot request overrides, admin-only application config |
| **Local** | chat/session settings and sparse overrides, selected scenario/connection, promptbook/lorebook refs, prompt toggles, context/compressor/image/history/party overrides, direct-generation overrides (`/image` focus, regenerate size/steps/CFG, guided per-run template/schema, connection probe) | durable profile defaults, content libraries, application flags |

### Profile domain order (record per family, do not flatten)

The current image path is the example to follow: profile image defaults ->
active scenario style -> selected image connection defaults -> chat sparse
override -> request override. Other families differ (party connection is member
override > chat override > profile default > chat connection, for example). The
inventory records each family's order; the plan does not invent one global order
beyond application -> profile -> local -> request.

### Reclassification candidates (verify in C0)

| Current key/group | Current use | Proposed |
|---|---|---|
| `app.listen`/`port`, TLS flags, data/webui/template roots | boot/process | application |
| `app.sqlite.*` (busy/cache/mmap/synchronous/pragmas) | DB handle | application |
| `app.spaces.idle_minutes` | profile reaper | application |
| `app.companion.*` (autolaunch, python, venv, listen/port) | process supervision | application (launch/process only) |
| `app.compression.*` | server-side backup/optional compression | application (admin-only) |
| `user.scroll.*` | Scroll/budget defaults | profile seed |
| `user.config.compressor` | client-side optional compression preference | profile-owned (seeded default; local chat override) |
| `user.party_generation`, `user.universe_generation`, `user.image`, `user.guided`, `user.db`, grouping delimiters | prompt/behaviour defaults | profile seed |
| `user.regex`, `user.promptbook` presets | built-in rules/entries | profile seed (preset rows) |
| `user.config.ui/layout/history` | user preferences | profile-owned; seeded only for a documented default |
| shipped universes/characters | content catalog | application catalog + explicit profile import (not a config seed) |
| connection/API/secrets | profile data | profile (no seed) |
| chat `universe_settings`/`chatsettings` | local deltas | local |

This table is the proposed boundary, not an approval. The C0 matrix will list
every key and its actual reader.

## Seed model

A **seed** is an application-provided creator default that is materialized into
a profile:

- Seed source: shipped `defaults/defines`/`configs`, plus any future built-in
  presets.
- Seeding happens **only** on profile create, reset, or explicit reimport.
- The profile owns the resulting value; runtime resolution never reads the seed
  file.
- Each seeded group/field records provenance: source id, source version/hash,
  seeded value hash, seeded timestamp, and whether the profile value still
  matches the seed (`seeded`) or has been edited (`edited`).
- A reset restores the seed. A reimport shows a diff and offers accept/skip
  (D-143). A shipped-seed update never silently overwrites a profile value.
- Seeded values that a user deletes stay deleted until reset/reimport; the
  current delete-is-permanent seeded-preset rule stays the model.

### What is a seed vs an entity

| Kind | Example | Seeded? |
|---|---|---|
| Default value/field | party `single` prompt, image width, scroll ramp | Yes, into profile config |
| Built-in preset | `User agency`, `Image trigger`, regex presets | Yes, into the owning profile table |
| Built-in content | shipped universes/characters | Application catalog; imported into profile on selection, not a config seed |
| Profile data | connections, APIs, secrets, chats, user-created lorebooks | No; profile-owned from creation |
| Application value | listen port, SQLite synchronous, companion venv | No; boot config |

## Original-values endpoint (`/defaults`)

`GET /defaults` (or a renamed original-values endpoint) is the **seed/original
values** source. It is used by the UI for reset, diff, provenance, and
reimport — not for normal rendering or request resolution.

- Normal profile reads come from the profile copy only (one place to get data).
- Chat/local values store **overrides only**; inherited values are resolved from
  the profile rather than materialized as shadow copies in the chat DB.
- `/defaults` may return application seed data so a profile can reset a setting
  or the whole profile. It is not the runtime owner.
- The previous finding that production serves the app file is therefore
  **reclassified by decision**: serving originals is intended; the defect was
  the missing profile runtime contract and the contradictory docs. See the
  audit decision update.

## Content defaults and guided generation (future)

- Universes/characters continue to be imported when a profile is created; this
  is the current behavior and stays.
- The starter selection is **LIES**, **Tavern**, and **Direct Chat** by default
  (`app.starter`, landed 2026-11-25 with D-155; no characters are starters).
- Guided **character** generation can be individual or connected to universe
  generation. Guided **lorebook** generation can likewise be individual or
  universe-linked. Both are low-priority future feature plans; record them for
  later rather than folding them into the seed refactor.
- These are profile content/import concerns, not configuration seeds.

## Current owners that this plan replaces

| Current path | Problem | Target |
|---|---|---|
| `defaults/defines` read at runtime | profile edits and shipped text compete | Seed source only |
| `defaults/fallback.go` | second copy of shipped text/values, applied on every parse (`CO-05`) | Remove prompt copies; missing seed files fail clearly or seed nothing |
| `profile_defaults` snapshot + manual backfill (`space/seedProfileDefaults`) | partial, hand-maintained, drifts from shipped files | Seed records with provenance, generic backfill |
| `EnsureUser` filling empty profile values from fallback | a blank value cannot mean empty/disabled | Resolve from seeded profile; only truly app-level values fall back |
| `GET /defaults` app file vs profile snapshot (`B-205`/`D-206`) | two contracts, production serves only app file | `/defaults` = original/seed values for reset/diff; normal reads use the profile; no snapshot as runtime owner |
| WebUI mirrors of server defaults (`CO-14..CO-19`, `R-207`) | UI edits or displays can disagree with the request | Server effective views; UI renders provenance/reset, no invented values |
| Dead config (`CO-22..CO-25`, `CO-08`) | stored/validated but unread | Delete in the same slice as the owner cleanup |

## Workstreams

### C0. Inventory and scope matrix (read-only; gate)

**Landed 2026-11-24** in
[docs/subsystems/configuration.md](../subsystems/configuration.md). Result: the
app/profile/local matrix, profile-domain layers, resolution chains, seed
sources, `CO-*` verdicts (most confirmed; `CO-21` already fixed), the dead-key
list, and nine open C1 decisions. No code changed.

- Build `docs/subsystems/configuration.md` with every runtime value: scope,
  owner, storage path, edit surface, resolver, inheritance order, seed source,
  local override, tests, status. This page is Tier 2 canonical (see
  [documentation-refactor.md](documentation-refactor.md)); do not write a
  parallel `config-matrix.md` and migrate it later.
- Include `app.*`, `user.*`, connection `config`/`params`, chat
  `universe_settings`/`chatsettings`, card/scenario fields, image/textgen,
  Scroll/compressor, party, jobs/queue, auth/system, storage paths.
- Re-review every `CO-*` finding; correct the audit where the current design is
  intentional layering. No code changes in C0.

### C1. Define the model and seed contract

**Decided 2026-11-24.** The contract below is settled design; C2-C4 implement
it. Until then the C0 inventory in
[subsystems/configuration.md](../subsystems/configuration.md) remains the
description of what the code does today.

#### 1. Final scope rule

| Scope | Test | Seed? | Runtime read |
|---|---|---|---|
| Application | an average user must not edit it; boot/process/admin | no | flag/env/`app.json`/system config |
| Profile | an average user plausibly wants to see or change it | yes, materialized at create/reset/reimport | the profile value only |
| Local | it is a delta for one chat or one direct generation | no | merged over profile; `clear` returns to profile |

Content (universes, characters) is imported and profile data (connections, APIs,
secrets, chats) is owned from creation — neither is a seed. A value that is
certainly immutable belongs to application scope even if it is conceptually a
default.

#### 2. One profile store (decided)

Every profile-owned value lives in **one** place: `user.config` in `profile.db`,
including prompt text and guided guides. `profile_seed` holds provenance only.
The `profile_defaults` blob is removed by migration (its JSON moves into
`user.config` under the same domains) and `Space.Defaults` is parsed from
`user.config` at open, keeping the existing `defaults.User` shape so consumers
do not change.

The snapshot JSON maps almost 1:1 onto existing config domains
(`party_generation`, `universe_generation`, `image`, `guided`,
`instruct_grouping`, `scroll`, `db`); only `party_prefix`/`party_suffix` need a
home, added as config domains. `regex`/`promptbook` stay in their preset tables.

Rationale: today prompt text has three homes (`profile_defaults`, the shipped
file read at parse time, and `defaults/fallback.go`) and the numeric families
have none. One store + one provenance table is the smallest model that still
supports per-field "edited" state, diff, and reset.

Consequences to plan for:

- `EnsureUser` and the Go fallback copy are gone: a read path uses the seeded
  value, and a missing shipped tree fails startup.
- A missing/empty profile value means "empty/disabled", never "use the shipped
  text".
- Migration writes the current effective value per family and marks the seed
  `migrated`, so an existing profile is never silently reset.
- `instruct_grouping` and `party_prefix`/`party_suffix` get one home
  (`user.config`) instead of "snapshot plus patch".

#### 3. Seed record shape (decided)

```text
profile_seed(
  seed_id        TEXT PRIMARY KEY,  -- party_generation, image_numbers, preset.regex.image_tag
  kind           TEXT,              -- config | preset
  source         TEXT,              -- defines/instructions.json#user.party_generation
  source_version TEXT,              -- content hash of the origin unit
  seeded_hash    TEXT,              -- hash of the value written at seed time
  fields         TEXT,              -- JSON {leaf: seeded_hash} for per-field badges
  status         TEXT,              -- seeded | edited | migrated
  seeded_at      INTEGER,
  updated_at     INTEGER
)
```

- One row per **group** (a family or preset), with per-field hashes inside
  `fields`; this gives a per-field "edited" badge without ~80 rows.
- `status = edited` is derived (live hash != `seeded_hash`) and persisted for
  cheap listing.
- `outdated` is derived at open (`source_version` != current origin hash) and
  never stored.
- An origin that is absent (optional prompt) seeds no row; the value is empty by
  design.

**Shipped seed catalog (decided).** Prompt/guide text keeps its current files
(`defaults/defines/*.json`, `guided_*.txt`, `formatting.json`). The numeric and
operational families get one shipped file — `defaults/configs/profile.json` —
covering party structure, image numbers, history windows, and generation
queue/adaptive defaults. The Go literals in `chat/party_settings.go`,
`chat/image_settings.go`, `chat/history_settings.go`, and `chat/jobs.go` are
deleted in C3. A missing seed file is a **startup error** that lists the missing
path; there is no silent fallback text.

#### 4. Provenance states

| State | Meaning | UI |
|---|---|---|
| `seeded` | value equals the origin written at seed time | no badge |
| `edited` | profile value differs from the seeded value | "edited" + reimport |
| `migrated` | kept from a pre-C1 profile during migration | "kept" + reimport |
| `outdated` | the shipped origin changed after seeding | "update available" (D-143) |
| `missing` | origin absent; no seed row | nothing |

#### 5. Reset and reimport (scoped by item)

There are two different operations, and they must never be conflated:

- **Scoped reset (the normal one).** Importing or reimporting a seed resets
  **only that unit** — the selected family, preset, or field — from its origin.
  No other value is touched, no content is touched, and the profile is never
  wiped to re-apply one thing. Importing three families resets exactly those
  three. This is the expected workflow; it is not a fallback for a whole-profile
  reset.
- **Full profile reset (rare, explicit).** `POST /profile/reset` stays the
  destructive operation: deletes chats, cards, libraries, media, and every
  profile configuration value; re-seeds every unit; clears `defaults_imported`
  so the starter picker runs again. It is a separate intent and a separate
  endpoint, never a prerequisite for importing one item.

Rules for the scoped path:

- `POST /profile/seeds/reimport {ids, mode}` where `ids` is the selected scope
  (one unit, a family, or `all`) and `mode` is `accept` or `skip`. It applies
  origins only to `ids` and reports added/updated/unchanged/edited per unit.
- An `edited` unit is never overwritten by a background update; only an
  explicit `accept` for that id does it.
- A scope reset is idempotent: running it twice reports `unchanged` the second
  time.
- One write path only. There is no separate `PUT /profile/seeds/{id}` reset
  verb; the scoped call above is the reset, so a third mechanism cannot drift.

#### 6. Endpoints and effective values

- `GET /defaults` remains originals + `sources` (the app-level file). It is
  documented as non-runtime and keeps one UI cache.
- `GET /profile/seeds` returns `{id, status, source, source_version, outdated,
  fields}` per unit. Values are read through the existing value paths
  (`GET /user`, chat/session info) so there is no second value API.
- `POST /profile/seeds/reimport {ids, mode}` is the **only** granular write path
  (a scoped reset of exactly the selected units). There is no per-id reset
  verb. Chat-local overrides keep their existing sparse endpoints; no new chat
  API.

#### 7. Versioning rule (decided)

Per-unit **normalized content hash** is the seed version: trim trailing
whitespace per line and normalize newlines before hashing, so formatting-only
churn does not raise an update. An intended whitespace change is therefore not
reported as an update; that is acceptable because the diff shows the value
anyway. The build version is displayed alongside but never used for comparison.

#### 8. Per-family inheritance (decided)

Every editable family below is seeded. Rows marked `—` are not seeds: server
compression is application/admin, connections/cards/roster are profile data, and
UI appearance is a documented client default.

| Family | Seed | Profile layer | Domain layer | Local | Request |
|---|---|---|---|---|---|
| Party/universe prompt text | `party_generation`, `universe_generation`, `party_wrap` | `user.config.{party_generation,universe_generation,formatting}` | — | chat toggles only | — |
| Party structure | `party` | `user.config.party` | member `party.config.connection_id` | `party.settings` | — |
| Image | `image_text`, `image_numbers` | `user.config.image` | scenario `image_style` -> image connection defaults | `image.settings` | `/image`, `/img`, regenerate, Imagine |
| History | `history` | `user.config.history` | — | `history.settings` | — |
| Scroll | `scroll` | `user.config.scroll` | connection `context_size` / `party_specialized` | `context.settings` | — |
| Compression (browser) | `compressor` | `user.config.compressor` | — | `compressor.settings` | — |
| Compression (server) | — (application) | `user.config.compressor.server` (admin) | — | — | — |
| Generation queue | `generation` | `user.config.generation` | connection/API `max_concurrency` | — | — |
| Guided | `guided` | `user.config.guided` | selected connection options | — | per-run template/schema |
| Regex / promptbook presets | `preset.*` | seeded rows | card rules / attached refs | `regex.disabled`, refs | — |
| Connections, cards, party roster | — (profile data) | rows | selected | chat refs | — |
| UI appearance / layout | — (client default) | `user.config.{ui,layout}` | — | — | — |

#### 9. Decisions (2026-11-24)

1. **Seed store:** one `user.config` store + `profile_seed` provenance; remove
   `profile_defaults`; the Go fallback copy and `EnsureUser` removed (C4).
2. **Scroll:** materialize the full `user.config.scroll`; the `0 = auto`
   sentinel stays as a separate question.
3. **Browser compression:** seed the browser knobs into
   `user.config.compressor`; `app.json` keeps only `compression.server`.
4. **Coverage:** seed the numeric/operational families from one new shipped
   file `defaults/configs/profile.json`; delete the Go literals.
5. **Versioning:** normalized per-unit content hash (build version display
   only).
6. **Missing seeds:** startup error listing the missing path; no fallback text.
7. **Reset:** full profile reset and scoped per-item reset are separate
   operations. Import/reimport resets only the selected units (`ids`); the
   whole-profile reset stays destructive and explicit.
8. **Markers:** keep in `user.config`, document as internal, add the missing
   names to the clear-name list. Revisit a `profile_meta` table only if another
   meta concern appears.
9. **Debug key:** `store_payload` only; drop the camelCase read.
10. **UI preferences** (`ui`, `layout`): profile-owned, no seed, documented
    client default.
11. **`0 = auto` sentinels stay** (2026-11-25): no `null` migration; a stored
    `0` keeps its documented meaning for `rebuild_turns`,
    `current_turn_tokens`, `lore_tokens`, `lore_append_tokens`, and `shares`.

The contract above is the implementation target for C2-C4. When those land, its
invariants move into
[subsystems/configuration.md](../subsystems/configuration.md) and this section
stays as the design record.

### C2. Seed service and profile lifecycle

**Slice 1 landed 2026-11-24.** Live: `defaults/configs/profile.json` +
`defaults.ProfileSeeds` (strict loader), the `profile_seed` table (profile v19)
with provenance, the `server/src/seed` service (`ApplyMissing`, `Reset`,
`List`, `Reimport`), space wiring on open/reset, the startup check for a
missing catalog, and scoped reimport at the service level. Prompt text,
Scroll, and browser compression are still on their old paths (C3).

**Slice 2 landed 2026-11-24 (write contract).** `PATCH /user` now deep-merges
config objects via `sparse.MergeDeep`: a partial domain write keeps its
siblings, `null` deletes a leaf, arrays/scalars replace, and `clear` accepts a
dotted leaf. `user.ConfigDomains` is the only per-domain list and is used for
clear-name validation only, so new domains need no route change. The WebUI
mirror (`state/profile.ts mergeConfig`) implements the same rule with tests on
both sides.

Remaining in C2:

- The update notice (D-143) on open when a unit is `outdated`; the Profile tab
  already surfaces `outdated` with a **reimport outdated** action, so only the
  one-time prompt is left.
- Seed units for `scroll` (after C3 materializes it) and `compressor`.

Landed in C2 (routes/UI):

- `GET /profile/seeds` returns the provenance view and
  `POST /profile/seeds/reimport {ids, mode}` is the scoped reimport, both wired
  through `DepsFromSpace`.
- Settings → Profile → **Shipped defaults** lists each unit with its status and
  a per-unit reimport plus **reimport outdated**. Only the picked units change.

Original bullets:

- One seed service reads the shipped seed catalog and applies it on profile
  create and on scoped reimport; it also owns the full reset re-seed.
- Replace the hand-written `seedProfileDefaults` backfill list with the generic
  seed application.
- On profile open, compare seed versions; mark `outdated` and queue an update
  notice (D-143) rather than rewriting values.
- **Scoped reimport is the primary write path** (D-156): `ids` selects exactly
  the units to reset, `mode` is accept/skip, and a unit outside `ids` is never
  touched. It must be idempotent and report added/updated/unchanged/edited.
- Full reset stays destructive and explicit: it deletes content, re-seeds every
  unit, and clears `defaults_imported` so the starter picker runs. That is
  intentional, not an accident.
- Add `defaults/configs/profile.json` (party structure, image numbers, history
  windows, generation queue) and make a missing seed file a startup error.

### C3. Migrate prompt and generation seeds

**Slice 1 landed 2026-11-24 (prompt text).** `seed.Service` now materializes
`defaults.User` into `user.config` (`party_generation`, `universe_generation`,
`image_text`, `db`, `guided`, `instruct_grouping`, `party_prefix`,
`party_suffix`). `Space.Defaults` decodes from `user.config`; `profile_defaults`
is dropped by profile v20 (its JSON moves through a one-time
`legacy_prompt_snapshot` key that the seed service consumes and deletes); the
hand-maintained backfill list is gone. A shipped-version bump fills missing
leaves and keeps edited siblings.

**Slice 2 landed 2026-11-25 (engine values).** `scroll` is a materialized seed
(the engine reads the profile object; `0 = auto` is kept) and `compressor` seeds the browser
knobs from `app.compression` (the server block stays application config). A
profile opened after
C3 backfills both units on first open without touching an edit.

Remaining: `preset.*` provenance (regex/promptbook presets already seed their own
tables) and the C4 fallback removals.

Original bullets:

- Party/universe generation text, image textgen/focus/prompt/negative, `<db>`
  instruction, guided templates/schemas, grouping delimiters.
- Party structural defaults, image baseline (width/height/steps/CFG/max
  tokens/turns), scroll budget/compression, history pull windows, UI appearance
  defaults.
- Seed idempotency tests: create -> value present; delete -> stays deleted;
  reset -> restored; reimport -> diff; edited -> not overwritten.

### C4. Remove runtime duplicates

**Slice 1 landed 2026-11-25 (dead keys + spelling).** Removed
`scroll.lore.compress_rate` (Go, `scroll.json`, TS), `ChatOptions.IgnoreTypedKeys`,
the unused `ImageOptions` prompt/focus fields, the `user.config` domains
`tokens`/`state`/`lorebook`, and the camelCase debug read (server accepts
`store_payload` only; the WebUI encodes snake keys while keeping its camelCase
object). Tests and the generated defaults updated.

**Slice 2 landed 2026-11-25 (Go fallbacks removed).** `defaults/fallback.go` is
deleted; `Parse` no longer backfills and a missing shipped tree is a startup
error. `EnsureUser`/`EnsureScroll`/`DefaultCompression`/`MergeScroll` and the
`Budget` merge helpers are gone: chat image/party use the seeded `m.defaults`,
space/scroll use the profile Scroll object, and `EnsureBudget` keeps only the
arithmetic floor for an absent side. The chat and scroll test fixtures now
declare their own prompt/scroll defaults instead of relying on the Go copy.

Reclassified, not done here:

- **`CO-25` (flat lorebook matcher fields)** — resolved 2026-11-25 after the
  plan closed: the flat fields are deleted (no migration, by decision), the
  character sheet keeps its flat *authoring* object and maps it to `match` at
  the boundary, and the WebUI types/summary/filter read only `match`.
- **The second `/defaults` cache** in `state/config.ts` was retired in C5: the
  Compression UI now uses `GET /profile/effective`.

Original bullets:

### C5. Effective values and UI provenance

**Landed 2026-11-25.** The server resolves every profile family through the same
layers the request path uses and returns them from one read:

- `GET /profile/effective` (`httpapi/seed_routes.go` → `getEffectiveConfig`)
  returns `{image, history, party, scroll, compression, seeds}`. Image/history/
  party come from the `Effective*Settings` layer with no chat patch; Scroll is
  the stored profile copy (or the shipped value when absent, matching the engine
  read); compression is the derived `{level, keep_rate}` topic
  (`compressor.KeepForLevel`).
- `chat.ProfileHistorySettings`/`ProfilePartySettings` expose the inherited
  layer (`ProfileImageSettings` already existed); no new resolution engine.
- WebUI keeps one cache (`state/effective.ts`) invalidated by every successful
  profile write; the images editor uses `effective.image` as its inherited
  fallback, the party editor merges over `effective.party`, and
  `state/config.ts` takes the keep rate from the server instead of mirroring
  `scroll.CompressionKeep`.
- `CO-16` fixed: the profile chat-connection form stores a blank
  `party_specialized_min/max` as `0` (unset), not the old `24000/48000`
  literals.
- `/defaults` stays the original/seed-values view (reset/diff and guided
  schemas); it is no longer the compression-level source.

Remaining for C6: nothing — closed 2026-11-25 (lifecycle, outdated notice,
per-family effective/absence tests, cleanup).

### C6. Verification and cleanup

**Landed 2026-11-25.** C6 closed the plan: the seed lifecycle and outdated-
shipment contracts are pinned, every family's effective value is asserted
through the same resolver the request path uses, the `0 = unset` party-window
contract has a test, and the last WebUI client baselines are gone.

- **Seed lifecycle:** `seed.TestSeedLifecycleResetAndReimport` (seed -> edit ->
  `Reset` -> edit -> scoped `Reimport` -> unchanged) and
  `seed.TestListFlagsOutdatedShipment` (a newer shipped catalog reports
  `Outdated` + the recorded `SourceVersion`, `ApplyMissing` keeps the profile
  value, explicit `Reimport` writes the new one and clears the flag).
- **Inheritance/absence per family:** `httpapi.TestEffectiveConfig` now patches
  `image`, `history`, `party`, and `scroll.budget.compression` and asserts each
  reflected by `GET /profile/effective` (plus the existing dotted-clear case);
  `chat.TestPartySpecializedWindowZeroMeansUnset` pins `0`/missing = unset for
  the connection window. Existing layer tests
  (`TestEffectiveImageSettingsPrecedence`, `TestHistorySettingsLayers`,
  `TestEffectivePartySettingsPrecedence`, `TestSettingsLayerOrder`) remain the
  absence proof for a missing local value inheriting.
- **One end-to-end per family:** the effective endpoint and the layer tests
  call the same accessors the reply/image/party/scroll paths call, so there is
  no second assembly to exercise; provider-level paths stay covered by the
  reply, jobs, and image tests.
- **Cleanup:** deleted `defaultImageSettings()` (the chat images panel now
  inherits from `state/effective.ts`) and `connectionSelectOptions` (the
  production-dead native-option builder). The Scroll-tab
  `compressionKeep` remains as a display-only level label and is documented as
  such; it never feeds the worker.
- No old snapshot/fallback code remains: `profile_defaults` was dropped in C3,
  `defaults/fallback.go` and the read fills were deleted in C4, and the App-file
  editor caches were retired in C5.

## Decisions and remaining questions

**Decided 2026-11-24:**

- Auth/system config is **application** scope: global, admin-only, affects the
  whole application. There is no separate per-profile system scope.
- Connections/APIs/secrets are **profile user data**, not seeds. A hardcoded
  profile value is allowed only for a user-owned concept; if it is certainly
  immutable, prefer application level.
- Shipped universes/characters are imported at profile creation. Keep that
  behavior; reduce the default selection to LIES, Tavern, and Direct Chat.
  Guided character/lorebook generation is a future feature note, not part of
  this migration.
- Server-side compression is **application/admin**; client-side optional
  compression is **profile** (with local chat overrides).
- `/defaults` is the original/seed-values endpoint for reset/diff; normal
  rendering and request resolution read the profile only. Local chats store
  overrides only.

**Remaining questions:**

Q1-Q4 were answered by C1 (2026-11-24): reset keeps the destructive content
reset and re-seeds immediately, leaving the starter picker to run again; the
`profile_defaults` blob is replaced by one `user.config` store plus a
`profile_seed` provenance table; seeds are versioned by a normalized per-unit
content hash; UI preferences have no seed (documented client default).

1. ~~How is the reduced starter selection implemented and presented?~~ Answered
   2026-11-25: `app.starter` in the shipped app config, surfaced as a `starter`
   flag by the catalog route and preselected by the picker (D-155 resolved;
   guided content scopes remain D-158).

## Acceptance criteria

- Every runtime value has exactly one scope and one production owner.
- No seeded value is read from a shipped file at request time.
- A missing local value stays inherited; no client or server hidden fallback
  overrides a present profile value.
- Reset/reimport is idempotent and reports every seed outcome.
- Editing a seed marks it edited; a shipped update does not overwrite it.
- The UI shows effective values and provenance from the server, not local
  copies of defaults.
- `GET /defaults` and the profile-seed view have unambiguous, tested contracts.
- Dead/second-owner config from `CO-*` is removed or explicitly classified.

## Risks

- **Scope explosion:** introducing a fourth "system" or "content" scope would
  recreate the problem. Keep the three durable scopes and model domain layers
  explicitly.
- **Seed migration:** existing profiles need a one-time "keep current value and
  mark edited" path, not a silent reset.
- **Large refactor:** land C0/C1 before any runtime change; migrate one family
  at a time with inheritance/absence tests.
- **Over-seeding:** UI preferences and profile data are not content seeds unless
  they have a real shipped default and a reset story.
