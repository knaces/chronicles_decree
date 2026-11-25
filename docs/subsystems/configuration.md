# Configuration (Tier 2)

**Status:** current (2026-11-25). The C0 inventory was traced through
`editing surface -> storage key -> resolver -> consumer`; C1 decided the seed
contract and C2-C3 implemented it (one `user.config` store, `profile_seed`
provenance, materialized prompt/Scroll/compression values, profile v20).
Verdicts marked `unverified` are audit claims that need a code pass, not facts.
C4 removed the Go fallback copy, the `EnsureUser` read fills, the
legacy `MergeScroll` path, and the dead `CO-*` keys. C5 added
`GET /profile/effective` and moved the editors onto those values. C6
(2026-11-25) completed the verification pass: seed lifecycle and outdated-
shipment tests, per-family effective-value routes tests, the party-window
`0 = unset` test, and the last WebUI client-side baselines removed
(`defaultImageSettings`, `connectionSelectOptions`). A missing
shipped defaults tree is now a startup error.

**Scope:** scope model, owners, storage paths, resolvers, inheritance order,
seed sources, local overrides, tests, and the current second owners.

**Related:** [../plans/scoped-configuration.md](../plans/scoped-configuration.md)
(Plan 1; this page is its C0 gate),
[../plans/config-ownership.md](../plans/config-ownership.md) (audit appendix),
[data.md](data.md) (the DB tiers that hold these values),
[prompting.md](prompting.md) (how Scroll consumes them),
[providers.md](providers.md) (connection fields).

## How to read this page

Three durable scopes, two non-scopes:

```
application  (boot/process; flags/env/admin)
  -> profile      (profile.db: seeds + user data)
      -> profile domain  (selected connection / card / scenario / member)
          -> local       (chat DB: sparse deltas)
              -> request (one-shot, never persisted)
```

`profile domain` and `request` are not scopes: the first is profile-owned data
selected locally, the second is a transient value. A missing local value
**inherits**; an explicit local value overrides; `clear` returns to the profile
value. There is no third fallback between profile and local.

Status legend: `single owner` (one production path), `layered` (intentional
profile-domain/local layering), `second owner` (a value with a competing
definition, see [Second owners](#second-owners)), `dead` (stored/validated but
unread).

## Application scope

Boot and process values. Read once at startup, never seeded, changed by
flags/env or the admin System surface. Owner files: `defaults/configs/app.json`,
`server/src/main.go`, `App_Core.system_config`.

| Value | Stored | Edit surface | Resolver | Precedence / notes | Status |
|---|---|---|---|---|---|
| Listen address + port | `app.listen`, `app.port`; `system.listen`, `system.port` | flags `-listen`/`-port`, `CHRONICLES_LISTEN`/`CHRONICLES_PORT`, admin System page | `main.resolveListen` | `-listen` > `system.listen` > `app.listen`; port `-port` > `system.port` > `app.port`; fallback `127.0.0.1:8080`. `app.listen` may include a host:port; CIDR is invalid | single owner (application, three layers inside it) |
| TLS | flags `-tls-cert`, `-tls-key` only | flags/env | `main.go` | both or neither; otherwise plain HTTP | single owner |
| Data root | flag `-data` (default `data`) | flags/env | `main.go` -> `space.Manager` | not in `app.json`; boot-only | single owner |
| WebUI root | `-webui-root` (default `<exe>/webui`) | flag/env | `main.go` -> `MountStatic` | boot-only | single owner |
| Universe / character roots | `-universe-root`, `-character-root` (defaults `<exe>/defaults/{universe,character}`) | flags/env | `universe.New`, `character.New` | boot-only; read-only catalog | single owner |
| Defaults dir | `-defaults` / `CHRONICLES_DEFAULTS` (default `<exe>/defaults`) | flags/env | `defaults.LoadWithOverride` | also `<data>/defaults/configs/*.json` override for `app.*`/`user.scroll.*` only | single owner (see [Seed sources](#seed-sources)) |
| `app.sqlite.*` (`synchronous`, `busy_timeout_ms`, `cache_size_kib`, `temp_store`, `mmap_size_mb`) | `configs/app.json` | admin System page (read-effective only today) | `storage.OpenWithOptions` / `OpenSystemWithOptions` | one open path per handle; pragmas ride on the DSN | single owner |
| `app.spaces.idle_minutes` | `configs/app.json` | admin System (display) | `space.Manager` reaper | `0` disables | single owner |
| `app.debug.reset_pre_auth` | `configs/app.json` | file only | `bootstrap` | `true` is dev-only and destructive; must be `false` for a release | single owner |
| `app.companion.*` (`autolaunch`, `listen`, `port`, `python`, `venv`) | `configs/app.json` | file + `-companion-*` setup flags | `companion.Supervisor` / `ResolvePython` | interpreter order: `app.companion.python` -> `app.companion.venv` -> `<companion>/.venv` -> launcher/PATH | single owner (launch/process) |
| `app.compression.server.*` (`enabled`, `provider`, `endpoint`, `model`, `quantize`, `timeout_secs`, `max_per_scan`, `force_tokens`, `drop_consecutive`) | `configs/app.json` | profile Settings -> Compression (stored in `user.config.compressor.server`) | `compressor.ConfigFromProfile` / `ConfigFromDefaults` | admin-only server backup compression; separate from the browser preference | layered (see [Compression](#compression-two-runtimes)) |
| `app.compression` browser knobs (`enabled`, `rate`, `keep_turns`, `min_chars`, `chunk_size`, `chunk_overlap`, `model`, `quantize`) | `configs/app.json` (seed origin only) | profile Settings -> Compression (`user.config.compressor`) | `user.config.compressor` + `GET /profile/effective` (`compression`); `app.json` is read only for unset per-key leaves | seeded profile value; see [Effective values](#effective-values-get-profileeffective) | profile seed |
| `app.starter.*` (`universes`, `characters`) | `configs/app.json` | file only | `defaults.Starter.Includes` -> `GET /profile/defaults/catalog` | shipped first-load selection policy, not a seed: the picker preselects flagged rows; an empty list selects nothing | single owner (application) |
| Auth mode | `App_Core.system_config` key `auth.mode` | admin System page | `auth.Manager.Mode`/`SetMode` | `single` (default) or `multi`; setup is loopback-only; multiuser requires every account to have a password | single owner |
| Model catalog URL / TTL | Go constants `modelinfo.DefaultURL`, `modelinfo.DefaultTTL` (24h) | none | `modelinfo.Service` | no config key; offline fallback keeps last catalog | Go constant owner |
| Backups dir | derived `<data>/backups` | admin Backup page | `backup` + `storage.BackupData` | not configurable | single owner |
| Build version | build tag | none | `-version` | version policy in [../versioning.md](../versioning.md) | single owner |

Application non-goals (must not migrate here): prompt text, party/universe
guidance, user image defaults, user compression preferences, UI preferences,
connections, content.

## Profile scope

### A. Seeded prompt/behaviour values (`user.config`, C3)

Prompt text, guides, and grouping now live in the same store as every other
profile value. `seed.Service` materializes the shipped `defaults.User` values
into `user.config` on create/reset and fills missing leaves when a shipped unit's
version changes; `Space.Defaults` is decoded from `user.config`.

- The old `profile_defaults` snapshot table is gone (profile v20). The v20
  migration moved its JSON into the one-time `legacy_prompt_snapshot` config
  key, and `seed.MigrateLegacySnapshot` converts it into the prompt domains on
  the next open, then deletes the key.
- Runtime reads the profile copy; nothing re-reads `defaults/defines` for these
  values.
- The hand-maintained backfill list is gone. A shipped-version bump fills only
  leaves the profile lacks and keeps an edited sibling.

| Family | Leaves | Consumer | Status |
|---|---|---|---|
| Party generation text | `party_generation.{single,single_sticky,group,group_sticky,post_instruct,post_instruct_piggyback}` | `chat` party layer defaults | layered |
| Universe generation text | `universe_generation.user.final_instruct`, `universe_generation.party.{header,footer,pacing.select,pacing.index,post_instruct,final_instruct}` | `chat` universe builder | layered |
| Party message wrap | `party_prefix`, `party_suffix` | `chat/prompt` speaker wrap | layered |
| Image prompt text | `image.{textgen_pre,textgen_post,focus_instructions,prompt,negative}` | image layer defaults | layered |
| Reply-metadata instruction | `db` | action/`<db>` toggle text | layered |
| Guided guides | `guided.<universe|scenario|greeting>.{template,system,schema,user}` | `guided` request builder | layered |
| Instruction grouping | `instruct_grouping.*` (8 delimiter fields) | `scroll` grouping merge | layered |
| Promptbook / regex presets | `defaults.User.Promptbook`, `defaults.User.Regex` | seeded into `promptbook` / `user.config.regex` once | seeded rows |

### B. `user.config` domains (`users/<id>/profile.db`, `user.config` JSON)

`PATCH /user` merges inside one transaction; `PUT /user` is a full replacement.

**Profile write contract (`sparse.MergeDeep`, 2026-11-24):**

| Patch value | Result |
|---|---|
| object | merges into the stored object key by key, recursively |
| `null` | deletes that leaf |
| array / scalar | replaces the stored value |
| `clear: ["domain"]` | removes the whole domain |
| `clear: ["domain.leaf"]` | removes one leaf (dotted path) |

`clear` wins over a value in the same patch. The rule is **shape-driven**, so a
new config domain needs no code change to be written or merged. `user.ConfigDomains`
is the one source of truth for *clear-name validation* only (a typo must not
silently no-op); it is not consulted for merge behavior, so it does not grow a
branch per domain. Internal lifecycle markers (`defaults_*`, `*_migrated`) are
deliberately not clearable: clearing one would re-run a migration or re-add a
preset the user deleted.

The WebUI mirrors this rule in `state/profile.ts mergeConfig` because it updates
its cache before the server response arrives. Any change to the contract must
change both and keep the tests on both sides.

`PUT /user` remains the deliberate full replacement (imports, reset).

| Domain | Leaves (representative) | Reader | Status |
|---|---|---|---|
| `characters` | name list | party roster seed at chat creation | single owner |
| `chat` | `final_message_role` | `chat.finalMessageRole` -> prompt rules | single owner |
| `compressor` | `enabled`, `rate`, `keep_turns`, `min_chars`, `chunk_size`, `chunk_overlap`, `model`, `quantize`, `server.{...}` | browser `state/config.ts`; `compressor.ConfigFromProfile`; seeded from `app.compression` (browser keys) | layered (seeded) |
| `connections` | `party_response_connection`, `party_generation_connection` | party settings / connection chain | layered |
| `debug` | `store_payload` (server also accepts `storePayload`) | `chat.storePayloadEnabled` | second owner (spelling) |
| `defaults_imported` | bool marker | starter picker gate | internal marker |
| `defaults_seeded` | bool marker | promptbook/regex preset seeding | internal marker |
| `generation` | `global_queue_max`, `per_chat_queue_max`, `adaptive.{enabled,min_concurrency,pool_max,increment_timer_secs,initial_cooldown_secs,max_cooldown_secs,max_retry_wait_secs,max_attempts}` | `chat.genConfig` | layered (Go defaults) |
| `guided` | `<scope>.{template,schema}` | guided request builder | layered |
| `history` | `main_turns`, `older_turns`, `main_images`, `older_images`, `default_filter` | history layer profile patch | layered |
| `image` | all `ImageSettingsPatch` fields | image layer profile patch | layered |
| `instruct_grouping` | 8 delimiters | `scroll` grouping merge | layered |
| `layout` | rail widths, prompt height, media row state | WebUI `state/layout.ts` | client-owned (server stores opaque) |
| `party` | structural party settings + generation text appends | party layer profile patch | layered |
| `party_generation` | party prompt appends | party layer defaults overlay | layered |
| `promptbook` | attached preset names | promptbook refs merge | single owner |
| `regex` | `{to_provider, from_provider}` | card+profile rule merge | single owner |
| `scroll` | `turn_grouping`, `party_turn_grouping`, `cache.*`, `lore.*`, `budget.*` | `scroll.scrollSettings` (materialized; legacy partial objects resolve over the fallback) | single owner (C3) |
| `ui` | appearance tokens/presets/CSS | WebUI `state/ui.ts` | client-owned |
| `universe_generation` | universe prompt appends | party layer defaults overlay | layered |

Internal markers not in `configDomains` (a `clear` name typo would be rejected,
which is correct, but they are also undocumented): `defaults_regex_seeded`,
`defaults_promptbook_refs_seeded`, `media_index_migrated`,
`universe_folders_migrated`.

### C. Preset tables (seeded rows, not config keys)

| Preset | Seeded into | Guard | Reset behaviour |
|---|---|---|---|
| `image_tag` regex rule | `user.config.regex.from_provider` | `defaults_regex_seeded` | re-seeded on profile reset; deleting it is permanent otherwise |
| `User agency`, `Image trigger` promptbook entries | `promptbook` table | `defaults_seeded` / `defaults_promptbook_refs_seeded` | re-seeded on reset; deletion is permanent otherwise |

### D. Profile data (not seeds)

APIs, connections, secrets, universes and their character rows, lorebook books,
quick replies, chats, media index, universe overrides. Owned from creation;
never overwritten by a seed, never reset except by an explicit profile reset.

## Profile-domain layers

### Connection (`api` + `connections` rows)

| Field group | Owner | Consumer |
|---|---|---|
| Endpoint/auth/headers/`max_concurrency` | API row `config` | `ResolveAPI`, transport |
| `protocol`, base URL / endpoint mode | API row | `ResolveAPI` |
| `model`, `tokenizer`, `params.chat`, `params.image`, `extra_header`, `max_concurrency` | Connection row `config` | `ResolveConnection`, `ChatOptionsFromParams`, image options |
| `party_specialized.{enabled,min_window,max_window}` | Connection row | party payload window |
| `provider` selector + `provider_sticky` | Connection row | aggregate-router body |

Strict split: nothing provider-level on a connection, nothing connection-level
on an API. `max_concurrency` falls back to Go constants (see [Go
constants](#go-constants-that-currently-act-as-owners)).

### Universe card and scenario

`instructions[*]`, `post_instructions[*]`, `scenarios[*]`
(`instruction`, `post_instruction`, `image_style`, `first_messages`), `regex`,
`lorebook`. Selected per chat (`universe.name`, `scenario.name`); the card is
profile data, its fields are prompt/scenario domain values. `image_style` is the
scenario-scoped image layer.

### Party member

`party.config` JSON: `enabled`, `triggers`, `connection_id`, `state`. Member
connection overrides the chat and profile defaults in the party chain.

### Image target connection defaults

The image layer's `customize` hook overlays the selected image connection's
sizes/templates between the profile patch and the chat patch. No counterpart on
the universe card.

## Local scope (chat DB)

`universe_settings` string map (`chatsettings`). One key per family; the value
is either a scalar/JSON object or a sparse override object.

| Key | Shape | Consumer |
|---|---|---|
| `universe.name`, `scenario.name`, `greeting.index` | scalar | Scroll, greeting seeding |
| `connection.chat` | scalar id | reply pipeline |
| `chat.created`, `chat.last_activity` | timestamps | reaper, cache identity |
| `chat.name`, `chat.branch_of`, `chat.branch_turn` | scalar | summaries |
| `promptbook.refs`, `lorebook.refs` | JSON arrays | prompt composition |
| `toggles.instructions`, `toggles.post_instructions`, `toggles.promptbook` | JSON maps | prompt composition |
| `regex.disabled` | JSON array of rule ids | `chat.regexEngine` |
| `image.settings` | sparse `ImageSettingsPatch` + `clear` | image layer |
| `history.settings` | sparse `HistorySettingsPatch` + `clear` | history layer |
| `party.settings` | sparse `PartySettingsPatch` + `clear` | party layer |
| `context.settings` | `{max_tokens, rebuild_turns}` (0 = inherit) | Scroll MCW |
| `compressor.settings` | opaque sparse browser-compressor patch | compressor controller |

Layer order for image/history/party is one shared engine
(`chat/sparse_settings.go`):

```
builtin defaults -> user.config.<domain> -> domain customize -> universe_settings.<key>
```

`clear` names are validated against the patch struct's JSON keys, so an unknown
name is a 400 instead of a silent no-op.

## Request scope (one-shot, never persisted)

| Surface | Override | Carrier |
|---|---|---|
| Guided generation | per-run `template`/`schema` | `POST /guided/card`, `/guided/preview` |
| Chat image | focus, focus text, prompt, width/height/steps/CFG/seed | reply job request / `/image`, `/img` |
| Image regenerate | size/steps/CFG/seed/prompt override | `POST /chats/{id}/images/{id}/regenerate` |
| Entity Imagine | prompt override captured at admission | `entity_image` job snapshot + `job.gen` |
| Connection test / health | tiny completion, no persisted options | `POST /connections/{id}/test` |
| Payload preview | none (dry run of the real resolver) | `POST /chats/{id}/payload` |

## Seed sources

| Source | Role |
|---|---|
| `defaults/defines/*.json` + `*.txt` | prompt text, schemas, formatting; strict (unknown key fails startup) |
| `defaults/configs/app.json` | application values; its browser compression block is the seed source for `user.config.compressor` (the server block stays application config) |
| `defaults/configs/scroll.json` | profile Scroll seed (materialized into `user.config.scroll`) |
| `defaults/configs/profile.json` | numeric/operational profile seeds: party structure, image numbers, history windows, generation queue (C2) |
| `<data>/defaults/configs/*.json` | deployment overlay for `app.*` / `user.scroll.*` only |
| `user.config` prompt domains | the profile's materialized prompt text/guides (seeded from `defines/`) |
| `promptbook` / `user.config.regex` | materialized preset rows |

`GET /defaults` returns the merged app-level document plus a `sources` map. It
is the original/seed-values view for reset/diff and the guided schema source,
not the runtime owner for inherited settings. Editors read the resolved values
from `GET /profile/effective` instead; the single shared cache
`state/defaults.ts` (`loadDefaults`) serves guided/origin display and the
compressor's shipped seed, and no other client code calls the route directly.

### Seed provenance (`profile_seed`, profile v19)

`profile_seed` records what was materialized and when; the value itself lives in
`user.config` (one store). One row per unit:

| Column | Meaning |
|---|---|
| `seed_id` | numeric: `party`, `image`, `history`, `generation`; prompt: `party_generation`, `universe_generation`, `image_text`, `db`, `guided`, `instruct_grouping`, `party_prefix`, `party_suffix`; engine: `scroll`, `compressor` (later `preset.*`) |
| `kind` | `config` (a preset is the other kind) |
| `source` | `configs/profile.json#profile.<id>` |
| `source_version` | normalized content hash of the shipped unit |
| `seeded_hash` | hash of the unit written at seed time |
| `fields` | JSON `{leaf: hash}` for per-field edited detection |
| `status` | `seeded` / `edited` / `migrated` |
| `seeded_at`, `updated_at` | Unix seconds |

Behaviour today (`server/src/seed`):

- On profile open, `ApplyMissing` writes only leaves the profile does not
  already have and records the row. An upgrade therefore keeps an edited value
  and marks the unit `migrated`; a second open is a no-op.
- `List` derives `edited` (leaf hash differs) and `outdated`
  (`source_version` differs from the current catalog) — neither is stored as a
  guess. `GET /profile/seeds` exposes it.
- `POST /profile/seeds/reimport {ids, mode}` is the scoped reset: it writes only
  the selected units, previews with `mode:"skip"`, and is idempotent
  (`unchanged`). `mode:"accept"` writes and returns the fresh status list.
- The Profile settings tab renders the status list with a per-unit **reimport**
  action and a **reimport outdated** action, so the origin update is visible
  without a whole-profile reset.
- Profile reset clears `profile_seed` and re-applies missing values, so kept
  preferences (`ui`/`layout`/`history`/`debug`) survive while cleared domains
  are re-seeded.
- Startup fails when `configs/profile.json` is absent (`ProfileSeeds.HasAny`).

C3 is complete: Scroll and the browser-compression knobs are materialized too
(see the Scroll and Compression sections). C4 removed the Go prompt fallbacks
and the legacy `MergeScroll` path. C5 exposes the inherited set from
`GET /profile/effective`, so the browser no longer derives compression levels
or image/party bases from the app file.

### Effective values (`GET /profile/effective`)

One read returns what a profile inherits before any local override:

| Field | Resolver |
|---|---|
| `image` | `chat.ProfileImageSettings` (image settings layer with no chat patch) |
| `history` | `chat.ProfileHistorySettings` |
| `party` | `chat.ProfilePartySettings` |
| `scroll` | stored `user.config.scroll`, else the shipped Scroll (engine read rule, no merge) |
| `compression` | `{level, keep_rate}` derived from the effective Scroll budget (`compressor.KeepForLevel`) |
| `seeds` | `seed.Status` list (same payload as `GET /profile/seeds`) |

The WebUI caches this once (`state/effective.ts`) and every successful profile
write invalidates it. Editors use it as the inherited layer: the images editor
prefills `effective.image`, the party editor merges over `effective.party`, and
the compressor config takes `effective.compression`. Local patches still write
sparse deltas and `clear` returns to the inherited value. C6 removed the last
client-side baselines (`defaultImageSettings`, `connectionSelectOptions`); the
chat images panel now inherits from the cached effective layer.

## Compression (two runtimes)

| Runtime | Scope | Owner | Notes |
|---|---|---|---|
| Browser worker | profile seed + local chat override | `user.config.compressor` (seeded from `app.compression`); the level/keep rate comes from `GET /profile/effective`, the stored file only supplies unset per-key values | ONNX checkpoint, quantization, chunk window |
| Server backup worker | application/admin | `app.compression.server` defaults, profile `user.config.compressor.server` | provider `auto` -> companion, else heuristic |

The **keep rate** has one owner (`scroll.budget.compression` level ->
`compressor.KeepForLevel`). The runtime reads the resolved
`compression.keep_rate` from `/profile/effective`. The one remaining WebUI copy
is the Scroll tab's pending-draft hint (`state/scroll.ts` `compressionKeep`):
it is display-only (it labels the percentage for the level the user is
selecting, before the draft is saved) and never feeds the worker.

## Scroll

`scroll.scrollSettings` reads the materialized `user.config.scroll` object
(C3); present keys are the whole value. A missing object falls back to the
space seed defaults for a fixture/bare manager. C4 removed the old
`EnsureScroll`/`MergeScroll` layer, so a stored `0` is never overwritten.

**`0 = auto` is kept** (decided 2026-11-25): a stored `0` keeps its documented
meaning — `rebuild_turns: 0` = auto, `current_turn_tokens: 0` = formula,
`lore_tokens`/`lore_append_tokens: 0` = that side ignored, `shares: 0` =
disabled. The seed omits zero-valued leaves with `omitempty`, so an absent key
and an explicit `0` both read as `0` at runtime; there is no `null` migration.
Chat `context.settings` sets the effective MCW; connection `context_size` is the
fallback; the final constant is `48000`.

`defaults/configs/scroll.json` is the shipped baseline for these leaves:

| Key | Default | Meaning |
|---|---|---|
| `turn_grouping` | `full_round` | default allocator grouping |
| `party_turn_grouping` | `party_rows` | grouping for party/universe->party payloads |
| `cache.ttl_secs` | `86400` | local cache lifetime |
| `cache.death_secs` | `604800` | hard cache expiry |
| `cache.previous_response_id` | `auto` | `auto` / `on` / `off` |
| `cache.prompt_cache_key` | `auto` | `auto` / `on` / `off` |
| `lore.max_tokens` | `12000` | legacy consolidated lore cap (pre-budget profiles migrate into `budget`) |
| `lore.max_percent` | `25` | legacy lore share |
| `budget.mode` | `simple` | `simple` / `advanced` |
| `budget.preset` | `balanced` | `balanced` / `traditional` |
| `budget.compression` | `middle` | level -> keep rate (`high` .5, `middle` .65, `low` .8, `off`) |
| `budget.rebuild_turns` | `0` | `0` = auto (`MCW/4000`, clamp 4..32) |
| `budget.current_turn_tokens` | `0` | `0` = formula |
| `budget.current_turn_percent` | `5` | current-turn share |
| `budget.recent_rounds` | `4` | verbatim rounds |
| `budget.lore_tokens` | `0` | `0` = side ignored |
| `budget.lore_percent` | `25` | lore share |
| `budget.lore_transient_percent` | `40` | transient share |
| `budget.lore_append_tokens` | `0` | per-append cap; `0` = side ignored |
| `budget.lore_append_percent` | `10` | living-append share |
| `budget.allow_lore_overage` | `false` | permit over-budget lore |
| `budget.shares` | `{}` (no leaves) | omit = formula, `0` = disabled |
| `budget.ramp_min` | `8192` | context ramp floor |
| `budget.ramp_max` | `65536` | context ramp ceiling |

## Second owners

Re-review of the audit's `CO-*` items against the code at this revision.
`confirmed` means the duplication was re-read here; `unverified` means only the
audit line reference was checked.

| ID | Value | Second owner(s) found | Verdict |
|---|---|---|---|
| CO-01 | `params.image` decode | `api.ResolvedConnection.ImageOptions` is the one parser | **resolved 2026-11-25** (P3) |
| CO-02 | tokenizer resolution | `guided_routes.go` builds `api.ResolvedConnection{Model,Tokenizer}` by hand | confirmed |
| CO-03 | effective output cap | `ChatOptions.OutputCap()` is the only precedence (`max` of both spellings) | **resolved 2026-11-25** (P4) |
| CO-04 | default request path | `/chat/completions` and image/native paths repeated as literals | confirmed (cosmetic) |
| CO-05 | shipped prompt text | `defaults/fallback.go` was a shorter second copy, applied on every `Parse` | **removed (C4)** |
| CO-06 | Scroll budget constants | `scroll/budget.go DefaultRampMin/Max` (8192/65536) + lore clamps | confirmed |
| CO-07 | compression keep rate | `compressor.KeepForLevel` is the owner; the browser reads `compression.keep_rate` from `/profile/effective` | **resolved (C5/C6)**: the Scroll-tab `compressionKeep` is a display-only level label |
| CO-08 | `scroll.lore.compress_rate` | parsed and merged, no Go reader | **removed (C4)** |
| CO-09 | history pull windows | `chat/history_settings.go` 200/100/50/50 vs `storage/chatlog_read.go` 200/500 and `storage/image.go` 100/200 | confirmed |
| CO-10 | default concurrency | `jobs_config.go` API 2 / connection 1; `pools.go` uses the same fallbacks | confirmed |
| CO-11 | image/stream timeouts | `image/image.go` 120s, `image/native.go` 180s, `api.DefaultStreamIdle` 180s; entity Imagine no longer has a route wait | confirmed |
| CO-12 | party connection chain | `partyConnectionChoice` owns precedence and `resolvePartyGeneration` the stale-id fallback; preview and the universe phase share them | **resolved 2026-11-25** (P6) |
| CO-13 | effective image settings | `EffectiveImageSettings` and `ProfileImageSettings` are two entry points to one layer | confirmed |
| CO-14 | image baseline 1024/28/6.5/4000/8 | `chat/image_settings.go` owns it; the WebUI reads `effective.image` | **resolved (C5/C6)**: `defaultImageSettings()` deleted; the chat images panel uses the cached effective layer |
| CO-15 | party structural defaults | `chat/party_settings.go` owns it; the profile editor merges over `effective.party` | **resolved for editors (C5)** |
| CO-16 | party-specialized window | `connection-forms.ts` wrote `min 24000` when blank | **fixed (C5)**: blank stores `0`, runtime treats `0` as unset |
| CO-17 | compression level -> keep | `state/scroll.ts` mirrors `KeepForLevel` without normalizing case/space | **labelled (C6)**: display-only pending-draft hint; runtime reads the server value |
| CO-18 | SQLite cache summary | `settings-system.ts` invents a 1 GiB reserve and repeats 8000/30/5000/16 | confirmed |
| CO-19 | `/defaults` payload | two UI caches (`state/defaults.ts`, `state/config.ts`) | **resolved 2026-11-25**: editors use `/profile/effective`; `/defaults` stays the origin/guided/compressor-seed source through the one `loadDefaults` cache |
| CO-20 | debug switch spelling | server accepts `store_payload` and `storePayload`; UI writes camelCase | **removed (C4)**: snake only, UI encodes snake |
| CO-21 | guided output reserve labels | no literal 4096/1024 labels found in the WebUI | **already fixed** (B-203) |
| CO-22 | `ChatOptions.IgnoreTypedKeys` | declared, documented, never read | **removed (C4)** |
| CO-23 | `ImageOptions` reserved fields | prompt/negative/prefix/scene/focus fields have no reader | **removed (C4)** |
| CO-24 | `user.config.{tokens,state,lorebook}` | allowed clear names, no reader/writer | **removed (C4)** |
| CO-25 | flat lorebook matcher fields | top-level `match_turns`/`match_token_window`/`keyword`/`score_match` were parsed as a fallback | **removed 2026-11-25**: `match` is the only block; old flat keys are ignored on read and rejected by strict write decode (no migration, unreleased) |
| CO-26 | cache identity string | `api.ResolvedConnection.CacheIdentity` is the one formula (`scroll`/`chat` delegate) | **resolved 2026-11-25** (P1) |
| CO-27 | "is this endpoint local" | `api.IsLocalHost`/`api.IsLocalAddress` are the owners; `chat` delegates, `image` adds the unspecified-address guard | **resolved 2026-11-25** (P5) |
| CO-28 | lore section headers | `lorebooks.BakedHeader`/`TransientHeader` are the only strings; renderer, selectors, and `scroll` budget math share them | **resolved 2026-11-25** (P2) |
| CO-29 | number/JSON coercion | each package coerces `any` differently (`compressor`, `party*`, `lorebooks`) | unverified |

## Dead or unread config

Removed in C4: `scroll.lore.compress_rate`, `ChatOptions.IgnoreTypedKeys`, the
reserved `ImageOptions` prompt/focus fields, the `user.config` domains
`tokens`/`state`/`lorebook`, and the camelCase debug spelling (`store_payload`
only; the WebUI encodes snake).

Still read but only as an override: `app.compression.server.endpoint` (used when
the companion is not launched).

No compatibility surface remains for the lorebook matcher block (`CO-25`): the
flat keys are gone from `lorebooks.Spec`/`ScoreSpec` and from the WebUI types,
`character.Entry` keeps its flat *sheet* trigger object as an authoring shape
and maps it to `match` at the boundary, and the character trigger columns now
store the nested form. No migration was written (unreleased software): a stored
pre-nested blob keeps only the documented defaults, and a write that still sends
the flat keys fails strict decoding with 400 instead of being silently dropped.

## Go constants that currently act as owners

No config path today; each is an application/arithmetic constant. Keep and
document it here rather than moving it into a seed:

| Constant | Value | Where |
|---|---|---|
| Model catalog URL / TTL | LiteLLM JSON / 24h | `modelinfo` |
| Tokenizer default | `cl100k_base` | `tokenizer` |
| MCW final fallback | 48000 | `scroll` |
| Rebuild auto clamp | `MCW/4000`, 4..32 | `scroll` budget |
| Default concurrency | API 2, connection 1 | `chat/jobs_config.go` |
| Finished job retention | 50 per chat | `chat` job manager |
| Request dedupe TTL | 10 min | `chat/jobs.go` |
| Stream idle / header timeout | 180s / transport default | `api` |
| Image timeouts | two-step 120s, native 180s | `image` |
| Entity Imagine route wait | none (returns `202` + job) | `httpapi`, WebUI |
| Native image instruction | two prompt strings | `chat/image_settings.go` |
| Final message role | `user` | `chat/prompt_rules.go` |
| Party/history/image/scroll numeric baselines | see [Second owners](#second-owners) | `chat`, `scroll`, WebUI |

## Tests

| Family | Authoritative tests |
|---|---|
| Scope merge / sparse policy | `sparse` tests, `user.TestPatchSparse`, `user.TestConcurrentPatchKeepsAllDomains` |
| Chat override merge | `chatsettings.TestMerge*`, `chatsettings.TestMergeClearWins` |
| Image layering | `chat.TestEffectiveImageSettingsPrecedence`, `TestImageConnectionOverrideUsesThatConnectionsDefaults`, `TestImageOverrideClearAndNone` |
| Party layering | `chat.TestEffectivePartySettingsPrecedence`, `TestPartyOverrideMerges`, `TestPartyConnectionZeroClearsOverride`, `TestPartySeedFromProfile` |
| History layer | `chat` history settings tests |
| Scroll settings | `scroll/grouping_test.go`, `scroll/budget_test.go`, `seed` Scroll tests |
| Seeding lifecycle | `seed.TestSeedLifecycleResetAndReimport` (seed -> edit -> reset -> scoped reimport), `seed.TestListFlagsOutdatedShipment` (outdated notice, no silent overwrite), `seed.TestApplyMissing*`/`TestReimport*`, `space.TestSpaceSeedsProfileDefaults`, `TestSpaceMaterializesScroll`, `TestSpaceResetKeepsConnections`, `httpapi.TestProfileSeedRoutes` |
| Defaults loading/strictness | `defaults.TestShippedDefaultsParse`, `TestLoadRejectsUnknownGuidedTemplate`, `strict_test.go`, `TestShippedDefaultsProvenance` |
| Preset seeding | `space` promptbook/regex seeding tests |
| `/defaults` | `httpapi` defaults routes tests, WebUI `state/defaults.test.ts` |
| Effective profile values | `httpapi.TestEffectiveConfig` (image/history/party/scroll/compression edit + dotted clear); WebUI `state/effective.test.ts` (cache/share/force), `state/config.test.ts` (server keep rate), `state/party-helpers.test.ts` (base inheritance) |
| Absence / no invented default | `chat.TestPartySpecializedWindowZeroMeansUnset` (`0` = unset), plus the layer tests above (a missing chat/local value resolves to the inherited one); `seed` Scroll test pins zero budget leaves staying absent |

C6 coverage note: "one end-to-end per family" is proven at the resolver
boundary — the same accessor the request path calls (`Profile*Settings`,
`scroll.scrollSettings`, `compressor.KeepForLevel`) is what `/profile/effective`
and the layer tests assert, and the provider-level paths stay covered by the
reply/jobs/image tests cited in [generation.md](generation.md) and
[prompting.md](prompting.md). There is no second prompt assembly to test.

## C1 outcomes (decided 2026-11-24)

The contract is in [the plan](../plans/scoped-configuration.md#c1-define-the-model-and-seed-contract).
Summary, for this page's readers:

| Former open item | Decision |
|---|---|
| Seed store | One `user.config` + `profile_seed` provenance; `profile_defaults` and the Go fallback copy removed; read paths use the seeded value |
| Scroll | Materialized full block in `user.config.scroll`; `0 = auto` sentinel unchanged for now |
| Browser compression | Profile seed in `user.config.compressor`; `app.json` keeps only `compression.server` |
| Numeric families | Seeded from a new `defaults/configs/profile.json`; Go literals deleted |
| Versioning | Normalized per-unit content hash |
| Missing shipped seeds | Startup error listing the missing path; no fallback text |
| Reset | Scoped per-item reimport (D-156) is the normal path; destructive full reset stays separate |
| Markers | Keep in `user.config`, documented as internal |
| Debug key | `store_payload` only |
| UI preferences | Profile-owned, no seed |

`system.listen`/`system.port` being admin-editable application values that
outrank `app.json` but lose to flags is confirmed as intended, not a bug.

Settled since: the reduced starter-import selection landed 2026-11-25 (D-155) as
`app.starter` (shipped application policy; the catalog route flags items, the
picker preselects them). Still genuinely open: whether `0 = auto` sentinels
should become `null` (a C3 detail).

## Keeping this page current

- A new config key must be added to the owning scope table in the same change,
  with its reader named. A key without a reader is `dead` until it is removed.
- **Shipped config coverage (checked 2026-11-24):** `defaults/configs/*.json` has
  84 leaves — 31 `app.*` (application table), 24 `user.scroll.*` (Scroll table),
  and 29 `profile.*` (seed catalog, see
  [Seed provenance](#seed-provenance-profile_seed-profile-v19)). Shipped
  `defaults/defines/*` leaves are covered at family level (party/universe text,
  image text, `db`, guided, grouping, promptbook, regex).
- `docs/generated/defaults.md` lists the effective shipped leaves but **omits
  zero/empty values** (`budget.rebuild_turns`, `lore_tokens`,
  `allow_lore_overage`, `shares`, `compression.server.endpoint`), so it is not
  complete on its own; this page is the human matrix.
- The C6 coverage check should diff `defaults/**/*.json` leaf keys,
  `user.configDomains`, and `chatsettings` constants against this page and fail
  on an unlisted key.
