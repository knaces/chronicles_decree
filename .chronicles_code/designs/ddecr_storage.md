---
id: ddecr_storage
kind: design
---
# Storage, configuration, seeding and UI state

## Storage <!-- id: ddecr_storage.1 -->

**Purpose.** Persist all durable state in three isolated SQLite tiers with one owning manager, one handle per file, and transactional writes. Storage defines how state is organized and committed; domain managers decide what a write means.

refs: server/internal/backup/, server/internal/storage/

### Tiers and ownership <!-- id: ddecr_storage.2 -->

| Tier | File | Owns |
|---|---|---|
| System | `App_Core.db` | accounts, roles, sessions/token families, invitations, system config, home access settings and its token (`home_access`, `secret`, system migration 7); minutes to log out after without activity and when a session was last used (system migration 9) |
| Profile | `users/<id>/profile.db` | profile config, chat registry (`chat`, profile migration 3), secrets, API/connection rows, promptbook, quick replies, universes/characters/lorebooks (including card extension definitions), favorites (`entity_favorite`, profile migration 8), sources (`entity_source`, profile migration 23), media index (`entity_media` gallery, ordered by `position` + `owner_action` durable action rows, profile migration 4), seed provenance, generic UI-state rows (`ui_state`, compound key `(ui, namespace, key, scope)`) |
| Chat | `users/<id>/chats/Chat_<id>.db` | chat settings (values copied at creation + the chat's own), chat log rows, chat lorebook, party roster, images (`chat_image`) and durable chat action rows (`chat_action`) added by chat migration 3, favorites/starred refs, rows held by a running regenerate (`replaced_row`), search index, card extension data (extension store compound key `(ext_uid, namespace, entry)`) |

- **System tier stays SQLite:** small, but accounts/session rotation/invitations/system config need atomic transactions; a JSON file would add locking/rewrite risk for no benefit.
- **Timestamps and revisions are first-class:** every durable table/entity carries `created_at`/`updated_at` and a compare token (integer revision, or `updated_at` for sparsely edited entities); internal state lives in real columns, not hidden `meta`/KV blobs when a domain owns it. Stored-shape exceptions: `chat_settings.data_json` holds the sparse settings object and `chat_row.meta_json` holds exposed `phase`/`job_id` plus the internal greeting `author` and reply `stage` keys, and `chat_row.variants_json` holds a reply's alternative texts, read and written only with their row.
- **Generic scoped stores:** UI state (profile DB: `(ui, namespace, key, scope)`) and card extension data (chat DB: `(ext_uid, namespace, entry)`) share the same single-table compound-key pattern: one table per database, namespace/entry grouping, revision/timestamp columns, no runtime DDL or per-UI/per-extension physical tables.

- One account = one profile space directory; every path addresses ids inside that space; cross-tier references are explicit ids, never joins.
- Each tier owns its schema version. A fresh install creates the baseline schema; every later change is an appended migration. Versions escalate independently; opening a newer schema than the binary knows fails loudly.
- Until 1.0 stored content is not converted when its shape changes. `oldestReadable` in `storage` names the version from which a tier's data has the shape the server reads (the numbers are there). `storage.Open` refuses an older file before writing to it. For the profile, requests then answer 503 `not_configured` with a plain message, and a backup with such a file is not restored; a chat concerns itself alone (next point). A profile stores every shipped setting, so removing one or taking a value away from it counts too: docsgen compares the settings with the committed `defaults.json` and fails until the profile version is raised.
- **One chat never stops the rest.** A chat whose database is too old, too new or damaged stays in the list, marked (`unreadable`: `older`, `newer`, `damaged`); opening it answers 422 `chat_unreadable`, and it can be renamed and deleted. Its file is never changed or removed by itself, and a backup holds and restores it as it is. Every loop over all chats asks `chat.Skip` whether to go on without one; any other error, such as a full disk, still ends the loop. What such a chat refers to can be deleted, since nobody can read the reference.
- `storage` is the only package importing `database/sql`. Repositories serve the owning manager; no other package reaches around an owner.

### Handles and transactions <!-- id: ddecr_storage.3 -->

- One connection per open database; pragmas (WAL, foreign keys, busy timeout) live in the DSN so pool reopens keep them.
- Writes use immediate transactions. Multi-statement reads use a read transaction (`query_only`) restored before the connection returns.
- Optimistic concurrency is the standard for durable updates: writes supply the known expected revision/timestamp (absent only for creation); a mismatch fails with a typed 409 conflict returning the current row. This covers entities, config, UI state, extension records, and chat rows/settings; chat state also serializes through per-chat locking.
- Commit hooks (`storage.CommitHooks`: `AfterCommit`/`AfterRollback`) let an owning manager tie compensating file cleanup (e.g. media bytes) to the transaction outcome; hooks never open handles or run SQL.
- BEGIN and COMMIT ignore cancellation: a cancelled request stops its statements, but a write that reached COMMIT is reported as what it was, and the connection is never left inside a half-open transaction.
- Handles open lazily: profile on first space use, chats on demand; idle chats close after a TTL with a checkpoint; idle spaces close when not serving requests or jobs; closing never leaves a handle referenced by another owner. Close blocks in-flight Read/Write operations (lifecycle lock) and rejects new ones as closed; a checkpoint that cannot acquire the database returns the typed busy error rather than ignoring SQLite's busy result.
- Backup/restore and integrity inspection run through the backup owner's contract; no second handle opens a live database outside the storage manager lifecycle. The integrity check (`storage.DB.QuickCheck`, SQLite `quick_check`) reads an open database through its own connection under the handle's lifecycle lock: writes continue, close waits. The backup owner checks one database at a time with a 10 s limit each and reaches profile and chat databases through the space manager, which refuses an account delete meanwhile.
- A profile space is a manager stack; active requests and jobs pin it (`BeginUse`/`EndUse`); deletion refuses busy spaces and closes handles before removing files.

### Owners beyond repositories <!-- id: ddecr_storage.4 -->

| Concern | Owner | Rule |
|---|---|---|
| Schema, migrations, typed repos, snapshot/checkpoint helpers | storage | only SQL writer |
| Profile config aggregate (`user.config`) | profile-config manager | single writer; domains mutate through it |
| Profile lifecycle (seeding, materialization, backfills) | profile bootstrap manager | idempotent steps, transactional per step |
| System config (`system_config`) | system-config manager | one owner for listen/auth/limits keys |
| Backup/restore state machine | backup manager | snapshot (files are copied before the databases and again after them when changed; when a media file that a copied row names is still missing, the databases are copied once more, and one newly missing then ends the backup with 409 `busy`, while one the app itself has lost is only logged; closed DB snapshots checkpoint WAL into single-file databases; manifest v2 rejects sidecars), manifest, staged restore, apply-pending, validation, rollback. A marker that cannot be replaced keeps its former content |
| Chat log positions | chat manager | single allocator for chat rows and image rows |
| Card extension data | extension manager | definitions on cards; per-chat records validated/revisioned; branch/delete hooks |
| Commands/actions | command/action manager | registry/parser; mutate only through owning managers |
| Durable action rows | generation manager | sole writer of `chat_action` (via chat sessions) and `owner_action` (profile tx); terminal records retained by bounded TTL; restart marks non-terminal rows `error` `job_lost` |
| Entity gallery media index | media manager | sole writer of `entity_media`; normalization caps; entity delete cleanup hook; catalog assets through `catalog.AssetPort` |
| Chat images | image manager | sole writer of `chat_image` via held chat sessions and shared allocator helpers; conditional status transitions/revisions |
| Media bytes | media store (`internal/media`), which also holds the media limit (ddecr_media.10) | root `<spaceDataDir>/media/`; relative paths `<kind>/<owner>/<name><ext>` (`images/<chatID>/...`, `gallery/<entityKind>/<entityID>/...`, future `audio/<chatID>/...`); containment guard |
| Entity-scope cleanup | owning entity manager | deleting a chat/entity removes scoped rows in the same logical operation |

refs: server/internal/media/

### Invariants <!-- id: ddecr_storage.5 -->

- A new staged restore is built beside the one already waiting (`.restore-staging`, `.restore-staging-next`); only the pending marker says which is applied, so a failure keeps the former.
- One writer per aggregate; transactions are short; no provider, HTTP, or lock wait inside a write transaction.
- No cross-tier transactions: cross-tier effects are ordered (write tier A, then tier B) and reconciled by idempotent operations.
- Every handle opens with the same pragmas; read-only opens never migrate or checkpoint.
- Fresh baseline plus append-only migrations until 1.0, folded into one base schema there; retired tables/columns are dropped in a migration, never kept.
- Deleting a chat removes its database files and its profile-scoped rows; failure leaves no silent partial record.

### Failure modes <!-- id: ddecr_storage.6 -->

- A name for a backup or for the replaced data is tried again only when it is taken; any other error of the file system ends the operation before anything is moved.
- A restore rolled back at its very end may have changed its staged files: they are checked again, and if so the user is told to stage from the backup again.
- Lock contention -> busy timeout then typed conflict/timeout error; never an unbounded retry loop.
- Crash mid-migration -> all missing migrations share one transaction, so the database stays at the prior version, or empty when it was new.
- Disk or handle failure -> typed error; manager state stays consistent; callers see failure, not partial success.
- Stale system schema -> startup fails loudly. Profile data from an older version that is no longer read, or from a newer version -> the app says which of the two it is; nothing in it changes. A chat like that -> only that chat cannot be opened (above).
- Interrupted restore -> journaled swap rolls back or blocks startup with a failed marker; no half-restored state is served.
- `POST /admin/backups/pending/apply` applies a staged restore by reloading the server in the same process: the swap replaces every database, so it runs with all of them closed, as at start. When the staged files are refused or the swap is rolled back, a reload continues on the previous data and reports `restore_error` in `GET /admin/status`; a start stops with the error instead.

### Future hooks <!-- id: ddecr_storage.7 -->

- 1.0 release gates: migrations, previous-format import, and operator backup/restore become compatibility contracts; manifest checksums and cross-DB consistency can be added in the backup owner.
- New entities get an owning manager and a migration; profile reset derives its content set from registered owners, not a hard-coded table list.
- Generic UI-state rows and entity-scope cleanup share one scope primitive.

## Configuration <!-- id: ddecr_storage.8 -->

**Purpose.** Resolve runtime values from four scopes with one precedence chain and one owner per key, materialize shipped defaults into profile config with provenance, and validate shipped content strictly. Configuration exists so no feature invents its own fallback or writes another domain's settings.

refs: server/internal/config/, server/internal/space/

### Scope chain <!-- id: ddecr_storage.9 -->

`application -> profile -> profile domain (selected connection / card / scenario) -> local (chat / request)`

- What a chat or a connection can change for itself is copied from the profile when it is made (creation defaults (ddecr_storage.10)). Everything else reads broad to narrow: a missing narrow value inherits; an explicit clear/null restores inheritance; request scope is one-shot.
- `application`: flags/env, `system_config`, shipped `server/defaults/configs`. `profile`: `user.config`. `local`: chat settings and per-chat overrides.
- **Standard ownership boundary:** the server (application scope) owns server-operation settings (listen, auth policy, HTTP transport limits, process controls, server compression policy) plus shipped server defaults; the profile owns user settings and user-facing defaults, including user-owned LLM connections/API accounts (their concurrency/capacity limits such as generation slots/caps), never server operations; the chat owns its own settings, most of them copied from the profile when it is made. A key in the wrong tier is rejected, not silently honored.
- **One owner per key:** every key has one resolving owner and one reader path. Adding a key means adding its reader and an owner-matrix entry; a key without both is not added.
- Domain snapshots (connection image/scroll fields, card overrides) are stored values, not live reads of shipped defaults; editing a default never silently changes an existing snapshot.
- **Model behavior lives with the model:** the connection is a complete usable profile: model, options, tokenizer, context size, scroll/party/image behavior (`party.specialize`,; see providers.md (ddecr_providers.1)). Profile defaults are capability-level role connections: normal chat (`chat.connection_id`), party text (pair keys `party.role.response_connection_id` + `party.role.generation_connection_id` written together), optional universe reaction (defaults to the generation role), image (`image.connection_id`), image text (`image.text_connection_id`), guided (`guided.connection_id`); profile config schema owns the role keys. Prompt text/content comes from cards/scenarios/lore/promptbook, never from loose anchors attached to a chat.

refs: server/defaults/configs/

### Creation defaults <!-- id: ddecr_storage.10 -->

A profile setting is the start of a new chat or connection, not a live parent of it. The test for each setting: would someone want to change it for one chat? Then the chat copies the value when it is made and holds it from there on; changing Settings later reaches only chats made after that. If not, the chat reads the profile value as it is.

| Copied when made | Read live from the profile |
|---|---|
| **Chat, from the profile:** the connections for chat, party replies, party consolidated calls, pictures, picture descriptions, speech and music; `party.world_advance`; `party.chat.reading_speed`, `party.chat.world`, `party.chat.world_triggers`; `image.auto_every`, `auto_max`, `auto_turns`, `auto_rest`, `auto_per_speaker`, `scene_backgrounds`, `scenes_per_place`, `max_tokens`, `max_turns`, `width`, `height`, `steps`, `cfg`; `speech.auto`, `speech.read`, `speech.narrator_voice`; `music.mode`, `music.categories`, `music.per_mood`, `music.auto_max`, `music.auto_turns`, `music.auto_rest`; `expressions.mode`; `chat.internet_pictures`; `scroll.lore.percent`, `scroll.lore.tokens`, `scroll.recall.max_tokens`, `scroll.examples.mode`, `scroll.examples.turns` | Prompt texts (`prompting.*`) and regex rules: a corrected text reaches every chat |
| **Chat, from the card and the attachment lists:** `universe_id`, `scenario`, `greetings`, `promptbook.refs`, `lorebook.refs`, `toggles.lorebook` | Picture style: the profile text is the weakest of several (profile, scenario, connection, then the chat's own), so a copy in the chat would outrank the card |
| **Connection, from the profile:** the context split `scroll.connection.budget` (providers.md (ddecr_providers.1)) | The other lore limits, turn grouping, page sizes (`history.*`), feeling words, compression, generation queue, guided add, prompt cache policy, looks |

- One table in code (`space.chatSettingDefaults`) lists the keys a chat copies; creation, import and clear all read it. A new chat setting with a profile default joins it.
- `POST /chats` takes `settings`: values for keys of this table instead of the profile's, checked like a settings change. Any other key is refused, and the main connection has its own field.
- An empty copied value means none for this chat: a chat made while no picture connection was set does not pick one up later. The main connection is the exception, because a chat cannot run without it: with no default nothing is copied, and the profile value counts once there is one.
- Clearing a copied key takes the profile value of that moment and holds it.
- A branch copies the settings of its chat. An import fills keys the file lacks, or whose connection does not exist here, from the defaults.
- A copied key that is absent (a chat made by an earlier version) reads the profile value until it is set or cleared.
- A connection that something uses cannot be deleted. `GET /connections/{id}/uses` lists the profile defaults and chats (with their party members), and `POST /connections/{id}/replace` moves all of them to another connection of the same type.

### Ownership <!-- id: ddecr_storage.11 -->

| Concern | Owner | Rule |
|---|---|---|
| Load, merge, validate shipped defaults | defaults manager | strict schema; provenance per leaf |
| Profile config aggregate + patch/clear | profile-config manager | single writer for `user.config`; sparse merge |
| Chat settings overrides | chat settings manager | typed patch; clearing a copied key takes the current default; unknown keys rejected |
| Chat built-in settings keys | chat settings manager | copied at creation `universe_id`, `scenario`, `promptbook.refs`, `lorebook.refs`, `greetings`, `toggles.lorebook` (the choice for the universe's lorebook; chat.md (ddecr_chat.1)); from the New chat form, else unset, `toggles.lore_entries` and `toggles.instructions`; `connection_id` (copied from `chat.connection_id`; none blocks with a typed error); the chat's own `greeting_index`, `toggles.instructions`, `toggles.promptbook`, `lorebook.changes` (the chat's own version of entries it does not own; chat.md (ddecr_chat.1)), `regex.disabled`, `actions.toggles.db`, `actions.toggles.texts` (absent = off; rewording.md (ddecr_chat.42)) |
| Chat party keys | party manager keys registered in chat settings registry | `party.enabled` sparse bool (absent = enabled, explicit false disables, no creation snapshot); `party.response_connection_id`/`party.generation_connection_id` copied from the party role defaults; chat/party party+universe instruction append overrides are live strings layered after profile (clear restores); provider delete guard scans all registered chat `ConnectionRef` keys plus profile role refs and party member ids/overrides |
| Chat image/speech/history settings | image/history owners registered in chat settings registry | copied at creation except `image.style` and `history.*`, which are overrides of the live value: `speech.*`, `expressions.mode`, `chat.internet_pictures` (never taken from a chat file), `image.connection_id` (`ConnectionRef`), `image.auto_every`/`auto_max`/`auto_rest`/`scenes_per_place` int>=0, `image.auto_turns` int>=1, `image.auto_per_speaker`/`scene_backgrounds` bool, `image.text_connection_id` (`ConnectionRef`, chat type), `image.style` string style bias override, `image.max_tokens`/`max_turns`/`width`/`height`/`steps` int>=1, `image.cfg` float>0, `history.main_turns`/`older_turns`/`main_images`/`older_images` int>=1; no connection blocks with a typed error |
| Chat example messages | prompt resolver keys registered in chat settings registry | copied at creation: `scroll.examples.mode` `once`, `always`, `periodic`; `scroll.examples.turns` 0 or more |
| Chat lore and recall sizes | prompt resolver keys registered in chat settings registry | copied at creation: `scroll.lore.percent` 0-80, `scroll.lore.tokens` and `scroll.recall.max_tokens` 0-64000 |
| Profile connection refs + capability roles + patch validation | profile-config manager + space validator hook | capability default roles: normal chat `chat.connection_id`, party text pair `party.role.response_connection_id`+`generation_connection_id` (written together), optional universe reaction (uses the generation role), image `image.connection_id`, image text `image.text_connection_id`, guided `guided.connection_id`, rewording `reword.connection_id`; non-empty refs validated on patch; delete guard refuses referenced connections 409; missing default blocks at resolution with typed error |
| System config (`system_config`) | system-config manager | listen/auth/http/limits/`media.new_profile_limit_bytes`/`sharing.public_links`/compression (`compression.server.*`, `compression.browser.*`) keys; one writer; patch validators run inside the transaction; effects classify restart-required vs live |
| Effective profile read (`/profile/effective`) | config resolver | single inherited-value read for editors; rejects stale/unknown stored keys |
| Seeds and reimport | seed manager | one mechanism: missing leaves, provenance, reset |

Every write to `user.config` goes through the profile-config manager (seed, promptbook refs, compression settings, guided overrides, reset). Domain managers request a patch; they never assemble the aggregate themselves.

### Merge semantics <!-- id: ddecr_storage.12 -->

- Sparse patch: objects merge recursively; `null` deletes; arrays/scalars replace; dotted clear paths allowed; clear wins over value.
- Chat settings are a typed flat form: only known keys accepted; `0` is a meaningful value distinct from absent; clear removes the value, or takes the current default of a copied one.
- Shipped defaults use lenient JSONC syntax (comments, trailing commas, text blocks) with **strict schema validation**: unknown keys or wrong types fail startup naming file and dotted key. No built-in Go fallback copy; missing defaults are an error. Deployment overrides are restricted to declared namespaces.

### Seeds and provenance <!-- id: ddecr_storage.13 -->

- Units: profile domains (party, image, history, generation, guided, compression, prompting), scroll, and the `promptbook` preset unit (stable seeded ids `user_agency`, `image_trigger`, `music_trigger`, `choices` from `defines/promptbook.jsonc`; missing-leaf/provenance semantics). One seed manager owns all of them; no separate marker-based preset seeding.
- Apply missing: writes only absent leaves; idempotent; reruns never overwrite an edited leaf.
- Provenance per leaf: status (`seeded|edited|missing`) plus source version/hash; catalog version is a hash of unit ids and versions.
- Skip marker: writing a skip marker suppresses prompt-update prompts for that catalog version.
- Reimport: selected leaves/subtrees reset to shipped values; object subtree reset uses null deletions to drop profile-only keys.
- Profile reset restores shipped defaults (re-applies missing seeds), clears profile content, seed provenance, and generic UI-state rows, and preserves API connections/credentials and secrets.

refs: server/defaults/defines/promptbook.jsonc

### Profile prompt and default keys (catalog v8) <!-- id: ddecr_storage.14 -->

- `chat.connection_id`: normal-chat capability role default (chat connection, empty). Copied into new chats; absent/empty blocks scene resolution with typed `not_configured` (never a silent substitute). `chat.new_type`: `auto`, `story` or `party`, what the New chat window starts with (party-chat.md (ddecr_party.10)); read by the window only, never copied. `chat.internet_pictures`: `ask` (default), `always` or `never`, for pictures in message text that lie outside the app (security.md (ddecr_access.16)); copied into new chats. `party.user_character_id`: persona character id; chat create initializes the party user row from it (empty -> empty user row; unknown id fails create); the rest of the first roster comes from the creation request (party.md (ddecr_party.1)). `party.role.response_connection_id`/`generation_connection_id`: party text role default pair (written together; optional universe reaction default uses the generation role; empty = unset and blocks when no configured candidate) for the call-kind precedence table in party.md (ddecr_party.1).
- `prompting.scene.*`: `action_writer_enabled` (shipped `false`: the `/db` action writer block is not sent), `action_writer` (its text, ready to turn on), `image_model`, `cot_instruction` (asks for the `<preplan>` block; sent only while COT is on (ddecr_prompting.26)), `final_instruction` (shipped empty), `final_role` (system|user|assistant), `continue_instruction`, `draft_instruction`. `prompting.party.*`, `prompting.universe.*`, `prompting.image.*` as in prompting-blocks.md (ddecr_prompting.6); `prompting.regex.request`/`response` are arrays of strict rule objects (same fields as `regex.Rule`); shipped `response` seeds are `image_tag` (`<image>` -> `/image $1`), `music_tag` (`<music>` -> `/music $1`), `preplan_summary` (`<preplan>` -> `/lastreply self $1`), and `reword_replies` (every reply -> `/reword`, off). `prompting.promptbook` is the default promptbook attachment list (shipped `[]`; shipped presets are library entries, not auto-attached refs); `prompting.lorebook` is the default user-lorebook attachment list alongside it (shipped `[]`; user lorebook ids). New chats materialize both lists merged with caller refs into creation snapshots `promptbook.refs` and `lorebook.refs`; clearing profile leaves restores shipped defaults. `prompting.party.example` owns party example (card `party_example` dropped); party/universe instruction append layering ships -> profile -> chat/party overrides.
- `image.*`: `connection_id` (image connection role ref, empty; a chat or action may select a chat-type connection for the native chat backend), `auto_every` (a picture after every N main replies, 0 = off), `auto_max` (0 = no limit) in `auto_turns` (5) and `auto_rest` (0), counted per speaker with `auto_per_speaker` (false; limit (ddecr_media.1)), `scene_backgrounds` (false) and `scenes_per_place` (1, 0 = no limit; backgrounds (ddecr_media.29)), `text_connection_id` (image-text capability role ref, chat connection, empty), `max_tokens` (4000), `max_turns` (8), `width`/`height` (1024), `steps` (28), `cfg` (>0, 6.5); image admission resolves the chat's values -> action/row overrides once per job and snapshots it into the job; chat image textgen resolves the image-text capability role connection (none blocks with a typed error), entity images use deterministic metadata prompts and support character/universe owners. `history.*`: `main_turns` (200), `older_turns` (100), `main_images` (50), `older_images` (50); chat state/paging defaults clamp main page sizes (images state page and explicit older image page use `main_images`/`older_images`).
- `expressions.*`: `mode` (`auto`, copied into new chats), `several` (`first`), `keywords` (list of `{name, words}`) (expressions.md (ddecr_media.21)); `prompting.scene.expression_writer` is the instruction for the model.
- `speech.*`: `connection_id` (tts connection, empty), `auto` (`false`), `read` (`all`), `narrator_voice` (empty); copied into new chats (speech.md (ddecr_media.46)).
- `music.*`: `mode` (`off`, `me`, `choose`, `create`; `off`), `categories` (names, empty = all), `connection_id` (music connection, empty), and the limits of tracks made for the story: `per_mood` (1), `auto_max` (0 = no limit) in `auto_turns`, `auto_rest`; copied into new chats, where `music.pick` holds what the user chose by hand. `prompting.music.*`: `moods` (list of `{name, sound}`) and `style`, read live (music.md (ddecr_media.38)).
- `usage.details_days` (14): days that requests and error texts of model calls are kept (usage.md (ddecr_providers.24)). Two weeks is long enough to report a problem noticed later, and old requests hold chat text.
- `generation.*`: `api_slots` (0 = none), `connection_slots` (0 = none), `max_global_jobs` (32), `max_chat_jobs` (32) plus `generation.adaptive.*` (`enabled:true`, `min_concurrency:1`, `pool_max:0`, 0 = no ceiling, `increment_timer_secs:60`, `initial_cooldown_secs:5`, `max_cooldown_secs:60`, `max_retry_wait_secs:60`, `max_attempts:5`); scheduler reads effective values per admission.
- `guided.*`: `connection_id` (guided capability role connection ref, chat connection, empty) and `guided.<kind>.template`/`.schema` strings for `universe|scenario|greeting|character` (empty = shipped define under `defaults/defines/guided_<kind>.jsonc`); effective precedence shipped -> profile -> per-request, never persisted per request; profile patch validates refs and template/schema parse.
- `reword.*`: `connection_id` (chat connection, empty = no rewording) and `instruction` (shipped text); read live, never copied into chats (rewording.md (ddecr_chat.40)).
- `compression.*`: profile-owned server compression opt-in and scan thresholds (`use_server`, `server_profile`, `server_rate`, `keep_turns`, `min_chars`) plus `engines` (priority-ordered `{id, enabled}` registry, `server|browser|llm`; first enabled entry wins arbitration, all-off = no compression; ships browser first but off, server on). The browser entry is the profile's own opt-in; the server entry works only while the administrator has app `compression.server.enabled` on and the profile keeps `use_server` on. Server and browser compression policy stay in app/system config; shipped values in [defaults.md](../../docs/generated/defaults.md). Browser engine settings are app-owned (`compression.browser.*`); no browser keys live in the profile.
- `compression.llm.*`: the optional LLM method (`connection_id` chat connection ref, `mode` trim|summary, `min_chars` 400, `context_rows` 6, `trim_prompt`, `summary_prompt`); see companion.md (ddecr_companion.5).
- Resolver mapping to scroll snapshot pieces: `space/prompt_resolve.go`; a connection holds its own `budget`, copied from profile `scroll.connection.budget` when it is made, and its `cache` block is laid over the profile's key by key; prompt composition: prompting.md (ddecr_prompting.1).
- `scroll.examples.mode` (`once`) and `scroll.examples.turns` (0 = automatic, for `periodic`), copied into new chats: how long example messages stay (prompting-examples.md (ddecr_prompting.36)).
- `scroll.recall.max_tokens` (0 = off, copied into new chats): room for quoted old turns (prompting-scroll.md (ddecr_prompting.29)).
- `scroll.connection.cache`: `ttl_secs` (86400), `death_secs` (604800), `previous_response_id`/`prompt_cache_key` (auto|on|off; auto response id sends nothing, see prompting-cache.md (ddecr_prompting.16)), `breakpoints` (auto|on|off, default auto) and `breakpoint_ttl` (5m|1h, default 5m) for explicit `cache_control` markers, plus cache-cost policy fields `billing_mode` (payg|subscription, default payg; a subscription plan bills cached tokens as full input), `keepalive` (auto|off, default auto), and `override` (reference profile id, partial bands/capabilities/pricing/economics). Policy interpretation lives in the `cachekeep` package; provider cache behavior ships as data in `configs/cache.jsonc` (provider names never appear in Go).

refs: server/defaults/configs/cache.jsonc, server/internal/space/prompt_resolve.go

### Application keys and effects <!-- id: ddecr_storage.15 -->

- Application config (`configs/app.jsonc` overlays from `system_config`/flags/env): `server.listen` (restart reason `listen`, or at once with `POST /admin/relisten`: the listener moves, running requests finish, and open connections to an address no longer listened on close after a second; when the new address cannot be used the old one stays and the answer is 409 with the reason); `http.max_body_bytes` (live) and `http.trusted_proxies` (array of IPs/CIDRs whose `X-Forwarded-*` headers are trusted; empty = never trust; flag `-trusted-proxies`/`CHRONICLES_TRUSTED_PROXIES`; restart reason `http`); `auth.*` policy (restart reason `auth`; `auth.refresh_grace_seconds=0` disables replay; auth mode is derived from account rows, never configured); `compression.server.*` (live); `compression.browser.*` (`rate`, `quantize`, `model`, `force_tokens`, `drop_consecutive`; live; served to the browser engine by the claim route); `companion.*` (restart reason `companion`; `companion.enabled` applies at once).
- HTTPS for other devices is not system config: its row, token, and live state belong to home-access.md (ddecr_access.21). `CHRONICLES_ACME_DIRECTORY` (env only) replaces Let's Encrypt for trials.
- System config patch classifies changed resolved leaves through `config.SystemConfigEffects` and marks restart reasons on the status owner; cross-aggregate checks (trusted-proxy parsing) are patch validators running inside the patch write transaction.

Restart and shutdown cancel request contexts to end streaming responses, drain for a bounded time, then close remaining connections; a drain timeout never blocks a restart.

refs: server/defaults/configs/app.jsonc

### Change notifications <!-- id: ddecr_storage.16 -->

- ProfileConfig notifier fires after a committed `Patch`; seed manager invokes it after committed ApplyMissing/Reimport/ResetProfile; space publishes `ChangeProfile` (all entries dirty).
- Provider manager notifier fires after committed connection/API create/update/delete; space publishes `ChangeConnection` with connection id (empty for all/API-wide); callbacks run after DB commit outside write locks. Secret account label changes notify provider identity consumers and publish `ChangeConnection` (profile-wide) after commit.
- Library managers publish `library.changed` kind/id; space scroll subscriber maps universe/character/promptbook/lorebook to `card`/`character`/`promptbook`/`lorebook` profile-wide changes and ignores `quick_reply`; `chat.changed` stays chat-origin.

### Reads <!-- id: ddecr_storage.17 -->

- `GET /defaults`: shipped defaults plus sources/provenance view; never profile overrides.
- `GET /profile/effective`: effective (inherited) profile values for editors, plus `server_compression_available` (the administrator's `compression.server.enabled`) and `server_compression_ready` (whether the server engine can compress right now) and `server_compression_block` (`not_installed` while the companion is missing, else empty; the rest of the app config stays admin-only).
- Unknown/stale stored keys are rejected (never silently returned) on application resolution and both reads (`/defaults`, `/profile/effective`, `/profile/config`); a clear patch may target an existing stale path to remove it.

### Future hooks <!-- id: ddecr_storage.18 -->

- New domains register an owner and a seed unit; reset and listing derive from the registry.
- New domains (e.g. image stage hooks) add keys by owner + reader entries, not ad hoc reads.

## Defaults and seeding <!-- id: ddecr_storage.19 -->

**Purpose.** Ship the content the server runs on (prompt definitions, guided templates/schemas, runtime config defaults, template catalogs) and materialize it into profile config with provenance, so updates never clobber user edits and every value has an origin.

refs: server/defaults/, server/internal/defaults/, server/internal/seed/

### Shipped content <!-- id: ddecr_storage.20 -->

- Layout under `server/defaults/` (copied next to the binary as `defaults/` in packaged builds): prompt definitions (`defines/`: `guided_{universe,scenario,greeting,character,lorebook,lore_entry}.jsonc` strict `{kind,version,template,schema}` and `promptbook.jsonc` strict `{version, entries:[...]}`), runtime config catalogs (`configs/`: app, profile catalog v8, scroll, cache reference catalog v1 - served via `GET /defaults`, never seeded into profile units), and import/template catalogs (`universes/`, `characters/`, `lorebooks/`); the shipped response regex rules (`image_tag`, `preplan_summary`) are part of the profile catalog values.
- A shipped card brings its pictures in a folder with its file's name beside it, laid out as in a [card archive](../../server/docs/card-pictures.md#one-file-with-everything): `universes/7L7_Tavern.json` and `universes/7L7_Tavern/media/`. They go into the gallery when the card is imported. A library that has the card without pictures gets them; a gallery that has some is never replaced. A folder without a card fails startup.
- These pictures were generated with AI: Z-Image Turbo (Apache 2.0) through NanoGPT, whose terms leave the output to the user. The prompt and model of each are in its `media/manifest.json` and in the gallery. Universes have a cover, characters an emblem instead of a face, since most of them are real people or known figures. 640 x 640 WebP, 12 to 42 KB each, small because they are part of the repository.
- JSONC syntax is lenient (comments, trailing commas, text blocks); schema validation is strict: unknown keys, wrong types, empty schema/invalid guided or promptbook define shapes fail startup naming file and dotted key. No built-in Go fallback copy; a missing defaults directory is an error.
- Guided define template contract: single-pass `{{NAME}}`, at most one `{{IF NAME}}...{{END}}`, exactly one `{{BRIEF}}`, runtime macros pass through literally; profile overrides `guided.<kind>.template`/`.schema` override shipped define; unresolved tags fail typed at render/preview.
- Deployment overrides merge after shipped configs and are restricted to declared namespaces; prompt/define files are shipped-only.

refs: server/defaults/, server/defaults/characters/, server/defaults/configs/, server/defaults/defines/, server/defaults/defines/promptbook.jsonc, server/defaults/lorebooks/, server/defaults/universes/, server/defaults/universes/7L7_Tavern.json, server/defaults/universes/7L7_Tavern/media/

### Seeding <!-- id: ddecr_storage.21 -->

- One seed manager owns all seed units: profile domains (chat, party, image, history, generation, guided, compression, prompting), scroll, and the `promptbook` preset unit (shipped entries seeded into profile `promptbook_entry` with stable ids `user_agency`, `image_trigger`, `music_trigger`, `choices`, through the promptbook manager within seed transactions; shipped `prompting.promptbook` and `prompting.lorebook` stay `[]`; no auto-attach). Profile defaults include the default promptbook attachment list and a default lorebook attachment list alongside it; new chats materialize default attachments into `promptbook.refs`/`lorebook.refs` and clear restores shipped defaults.
- **Quick replies** (`defines/quick_replies.jsonc`, unit `quick_replies`, ids kept in every profile) come with a new profile or a profile reset only. After that they are the user's: a deleted one does not return, and one that ships later, or that an older profile never had, is listed as missing under Settings > Account > Shipped defaults until the user restores it. They come in button order, with full words as names, because short ones such as C or TS are clear only to who chose them; the texts say `OOC` because most cards forbid the narrator to play the user, and Image spells out the `<image>` tag that the regex rule `image_tag` turns into a picture, so it needs that rule and a picture connection.
- **What a new profile starts with is asked, not decided.** Shipped universes and characters are never added by themselves. `GET /library/templates` says `choice_pending` until the first successful `POST /library/templates/import`, which marks the choice in `seed_provenance` (unit `templates`); an empty selection is valid and means nothing. A failed import leaves the question open. Any row of that unit counts as chosen, so a profile that got the cards on creation is not asked. Cards that ship later wait in the list like any other one, and deleted cards stay deleted. A profile reset clears the mark, so it asks again.
- **Shipped lorebooks** (`lorebooks/`) wait under Templates and where a lorebook is attached. They are optional tools, so no choice of the start names them, none is attached by itself, and an import gives the user a copy to change. `Occasional instructions` holds instructions that join by chance or keyword for one reply: a standing instruction leaves it to the model when to follow it, a triggered one is only there when it is meant. Each entry is transient and has a `note` with what it does, what it needs and which trigger to change first; the list shows them (`entries`). One that needs something a profile may lack ships off. What must hold on every reply belongs in the promptbook, and what a setting does stays there.
- The list describes each card (its note or description, what a universe holds, whether a character is a persona) from the shipped file, so a new card needs nothing else. `picture` says that the card brings pictures; `GET /library/templates/{kind}/{name}/picture` streams the first.
- What the app needs to work is not part of the choice: settings and the promptbook entries above always apply, and the quick replies come along.
- What came in, also from an import, is the source (ddecr_library.6) of the card, so `GET /library/templates` can say `newer` (the app ships another one) and `edited` (the library's differs from what came in). Neither updates anything by itself; a reset to the source or an import in skip mode updates a `newer` card that is not `edited`, and an import leaves an edited one alone.
- **Regex rules** are offered one by one (`prompting.regex.<list>.<id>`), because the lists also hold the user's own rules. A new profile gets the shipped lists whole. After that a shipped rule that is missing or changed is listed under Shipped defaults; restoring it replaces the rule with the same id or adds it at the end. No restore, not even of the whole `prompting` unit, removes a rule of the user's own; only a profile reset does.
- `ApplyMissing` writes only leaves absent from profile config and only absent seeded promptbook ids; reruns are idempotent and never overwrite edited config leaves or edited promptbook entries.
- Provenance per leaf (including `promptbook.<id>` entries and default attachment list leaves): status (`seeded|edited|missing`), source version, leaf hash/fingerprint (normalizing line endings/trailing spaces). Catalog version = hash of unit ids and versions (including promptbook define version). Reimport/reset can restore selected units including `promptbook`; profile reset clears promptbook entries via libraries reset hook then re-applies missing seeds.
- Skip: a catalog-hash marker suppresses update prompts for that version; only the explicit skip action writes it.
- Reimport/reset: reimport validates selected unit/leaf ids and resets only those leaves (object subtrees delete profile-only keys via null, own regex rules stay); profile reset clears content, provenance, and UI-state rows, restores shipped defaults (re-applies missing seeds), and preserves API connections/credentials and secrets.
- Prompt updates never silently overwrite edited leaves; outdated units are listed until the user updates or resets them.

refs: server/defaults/defines/quick_replies.jsonc, server/defaults/lorebooks/

### Reads <!-- id: ddecr_storage.22 -->

- `GET /defaults`: shipped view with sources/provenance; never profile overrides.
- `GET /profile/effective`: effective profile values (config resolver).
- Seed/reset operations are explicit routes; startup applies missing seeds idempotently through the profile bootstrap manager.

### Ownership <!-- id: ddecr_storage.23 -->

| Concern | Owner | Rule |
|---|---|---|
| Load and validate shipped content | defaults manager | strict, source-labeled |
| Apply, diff, reset, skip seeds | seed manager | only writer of seed markers and provenance |
| Profile config values | profile-config manager | seed manager requests patches through it |
| Guided template/schema defaults | defaults (guided) | shipped strict define files loaded/validated by defaults; resolved by guided manager with profile overrides |
| Shipped quick replies | defaults define + seed manager (writer quick reply manager) | created for a new profile, afterwards only restored on request |
| Promptbook preset entries | defaults define + seed manager (writer promptbook manager) | stable seeded ids; missing-only apply + provenance; edits never overwritten |
| Shipped templates in a library | catalog service (writers universe/character/lorebook managers) + seed manager mark | only on an import somebody asked for; the first one answers what the profile starts with |
| Default attachment lists (promptbook, lorebook) | profile catalog defaults + seed manager | shipped defaults seeded with provenance; no auto-attach library drift; reset restores shipped defaults |

### Invariants <!-- id: ddecr_storage.24 -->

- Shipped content is validated at startup; malformed content prevents boot with the exact file/key.
- ApplyMissing never overwrites edited values; reimport touches only selected leaves; profile reset restores shipped defaults and preserves API connections/credentials and secrets.
- No shipped universe or character enters a library without an explicit import, on creation, on an update, or on a reset.
- One seed mechanism and one provenance store; no hidden marker keys in user config.
- Defaults reads are pure; seed and reset operations are explicit and auditable.

### Failure modes <!-- id: ddecr_storage.25 -->

- Missing/invalid defaults or template -> startup failure with file/key.
- Partial write during seed -> per-step transactions; the next open re-applies missing leaves.
- Unknown unit/leaf id in reimport -> 400 with nothing changed.
- Reset failure -> error reported; state remains consistent with its transaction boundary.

### Future hooks <!-- id: ddecr_storage.26 -->

- New domains register seed units and provenance without new marker keys.
- Bundles use library formats; templates use catalog formats.

## Generic UI-state datastore <!-- id: ddecr_storage.27 -->

**Purpose.** A server-side, UI-agnostic JSON datastore for any UI's persistent state (layout, preferences, drafts, per-entity UI data). It uses one table with a compound key `(ui, namespace, key, scope)`, revisioned writes, caps, entity cleanup, and one change feed. The server never interprets values.

refs: server/internal/uistate/

### Model <!-- id: ddecr_storage.28 -->

- **Address:** `(ui, namespace, key, scope)` inside one profile; equality is byte-exact.
  - `ui`: opaque UI owner id supplied by the client (for example `ui_<name>` or the build's UI id); isolates any UI sharing the profile datastore. The server never derives or routes by it.
  - `namespace`: concern group inside that UI (`^[a-z][a-z0-9._-]{0,47}$`). A name that ends in `.prefs` marks preferences of the person: those rows go into a profile file, others (layout, drafts) do not.
  - `key` (entry): opaque row key (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`).
  - `scope`: `ui` (default) or `<kind>:<id>` (entity scope, cleaned with that entity).
- **One physical `ui_state` table, compound key:** no per-UI physical tables (runtime DDL, per-table migrations/caps/feeds would replace one datastore). This is the same single-table compound-key pattern as the card extension store in chat DB `(ext_uid, namespace, entry)` ([extensions.md](../../server/docs/extensions.md)).
- **Row:** opaque JSON value (valid JSON, byte-capped per row), `revision` (monotonic per row; 0 = absent), `schema_version` (UI-owned), `updated_at`, `bytes`.

### API <!-- id: ddecr_storage.29 -->

- `POST /ui-state/read` -- batch read for one `ui` by scopes + namespace/key selectors (bounded scopes per call); returns rows and current limits. Pure read: missing rows are never created.
- `GET /ui-state/{ui}/{namespace}/{key}?scope=` -- single row (404 when missing).
- `PUT /ui-state/{ui}/{namespace}/{key}?scope=` -- write one row with `{value}` or `{patch}` (RFC 7396 merge patch; object guard) plus expected revision (0 = create; match = update; mismatch -> 409 returning the current row) and `schemaVersion`. `overwrite` bypasses compare; patch is applied inside the write transaction.
- `DELETE /ui-state/{ui}/{namespace}/{key}?scope=`, `DELETE /ui-state/{ui}/{namespace}?scope=` -- explicit row/namespace deletion.
- `GET /ui-state/events?after=<seq>` -- one change feed (SSE; below), all UIs in the profile.
- No bulk relabel, migration, or server-interpreted query endpoints.

### Caps and cleanup <!-- id: ddecr_storage.30 -->

- Caps per UI and profile: maximum rows and maximum bytes per UI (checked inside the write transaction; rollback on failure), row cap (413 with caps), limits advertised in read responses.
- Entity-scope cleanup: deleting a chat/entity removes its scope rows across UIs and emits one `scope_removed` event even when zero rows exist; chat delete invokes `DeleteScopeTx` inside the profile registry delete transaction after the registry CAS `DELETE` succeeds (`DeleteChatTx` hook), so rows and event commit atomically with the chat deletion and a hook failure rolls back the registry row retryably; `AfterDeleteChat` calls `PublishChanged` after commit; `DeleteScopeTx` never publishes itself, while `DeleteScope` runs it in its own write transaction and publishes the event seq after commit; profile reset clears all UI-state rows (see configuration).
- UI folders are not a server concept; removing a UI build does not delete rows (re-adoption keeps data); reset is explicit.

### Change feed <!-- id: ddecr_storage.31 -->

- One ordered per-profile feed; each committed put/delete/scope-removal increments a profile change sequence. Events carry `{seq, op, ui, namespace, key, scope, revision}` (or `scope_removed {scope}`).
- Retained bounded; if a client cursor is older than retention or ahead of the feed, the stream emits `reset` requiring a batch read. Server-originated writes (cleanup, migrations) publish like any other.
- The feed is the only cross-client notification path; UI-local broadcast is an in-memory optimization inside the UI's sync layer.

### Ownership and client contract <!-- id: ddecr_storage.32 -->

| Concern | Owner | Rule |
|---|---|---|
| Rows, revisions, patch apply, caps, cleanup | uistate manager + storage | transactional; never interprets values |
| Change feed sequence/retention | uistate manager | ordered per profile |
| Client storage/outbox/conflict UX | any UI client | client owns its sync/storage layer; server exposes only the row/revision/feed contract |

- A UI client reads/writes through the datastore API with its `ui` id; caching, outbox, and reactive stores are client concerns. The server enforces only address syntax, revisions, caps, and cleanup.

### Invariants <!-- id: ddecr_storage.33 -->

- Reads are pure; writes are transactional; revision is monotonic per row; conflict responses always carry the current row.
- Patch is RFC 7396 with an object guard; schema version is client-owned and never enforced by the server.
- The server never parses values for meaning; caps are enforced on bytes/rows inside the transaction.
- Entity-scope cleanup is atomic with the owning deletion and observable on the feed.
- One feed order per profile; missed events are repaired by `reset` + batch read, never merged blindly.

### Failure modes <!-- id: ddecr_storage.34 -->

- Revision mismatch -> 409 with current row; client reconciles or retries with latest revision.
- Caps exceeded -> typed 413 (row too large) or limit error (UI/profile caps) with rollback.
- Cursor outside retention -> `reset` event; client re-reads its address set.
- Feed drop -> client reconnects from last seq or resets; local outbox retries preserve idempotent writes via revision compare.

### Future hooks <!-- id: ddecr_storage.35 -->

- The same feed primitive can carry entity version changes later, letting UI mirrors invalidate/refetch cached entities; namespaces are the extension point for new UI state domains.
- Multi-device conflict UX and offline draft handling are UI-layer concerns over the same revision/patch contract.
- Caps/retention values are configuration; per-namespace quotas can be added without changing the address model.
- The profile-scoped extension case can reuse the same envelope if card extensions later need profile-wide data.
