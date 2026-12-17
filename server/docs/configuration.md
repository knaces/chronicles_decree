# Configuration

**Purpose.** Resolve runtime values from four scopes with one precedence chain and one owner per key, materialize shipped defaults into profile config with provenance, and validate shipped content strictly. Configuration exists so no feature invents its own fallback or writes another domain's settings.

## Scope chain

`application -> profile -> profile domain (selected connection / card / scenario) -> local (chat / request)`

- Broad to narrow; a missing narrow value inherits; an explicit clear/null restores inheritance; request scope is one-shot.
- `application`: flags/env, `system_config`, shipped `server/defaults/configs`. `profile`: `user.config`. `local`: chat settings and per-chat overrides.
- **Standard ownership boundary:** the server (application scope) owns server-operation settings (listen, auth policy, HTTP transport limits, process controls, server compression policy) plus shipped server defaults; the profile owns user settings and user-facing defaults, including user-owned LLM connections/API accounts (their concurrency/capacity limits such as generation slots/caps), never server operations; the chat owns chat-specific settings (sparse overrides + creation snapshots). A key in the wrong tier is rejected, not silently honored.
- **One owner per key:** every key has one resolving owner and one reader path. Adding a key means adding its reader and an owner-matrix entry; a key without both is not added.
- Domain snapshots (connection image/scroll fields, card overrides) are stored values, not live reads of shipped defaults; editing a default never silently changes an existing snapshot.
- **Model behavior lives with the model:** the connection is a complete usable profile: model, options, tokenizer, context size, scroll/party/image behavior (`party.specialize`, `party.max_window`; see [providers.md](providers.md)). Profile defaults are capability-level role connections: normal chat (`chat.connection_id`; new-chat preselection and inherited chat override only, never silent server fallback), party text (pair keys `party.role.response_connection_id` + `party.role.generation_connection_id` written together), optional universe reaction (defaults to the generation role), image (`image.connection_id`), image text (`image.text_connection_id`), guided (`guided.connection_id`); profile config schema owns the role keys. Prompt text/content comes from cards/scenarios/lore/promptbook, never from loose anchors attached to a chat.
- **Chat settings: inherit vs creation snapshot:** chat settings are sparse overrides over effective profile/connection values. Creation-snapshot keys (`universe_id`, `scenario`, `promptbook.refs`, `lorebook.refs`, `greetings`) materialize effective values at chat creation (profile defaults merged with caller refs, profile first, deduped) and then act as normal chat values; later profile changes never silently rewrite them. Other keys keep inheriting live; per-chat connection overrides (`connection_id`, party/image and other capability overrides) are live values: clear restores the profile default, and a missing default blocks with explicit error (never a silent substitute); entities such as universe/connection remain references.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Load, merge, validate shipped defaults | defaults manager | strict schema; provenance per leaf |
| Profile config aggregate + patch/clear | profile-config manager | single writer for `user.config`; sparse merge |
| Chat settings overrides | chat settings manager | typed sparse patch over profile values; unknown/clear keys rejected |
| Chat built-in settings keys | chat settings manager | creation snapshots `universe_id`, `scenario`, `promptbook.refs`, `lorebook.refs`, `greetings`; live overrides `connection_id` (chat connection; clear restores profile `chat.connection_id`; missing default blocks typed error), `greeting_index`, `context.settings.max_tokens`, `context.settings.rebuild_turns`, `toggles.instructions`, `toggles.promptbook`, `regex.disabled`, `actions.toggles.db` |
| Chat party keys | party manager keys registered in chat settings registry | `party.enabled` sparse bool (absent = enabled, explicit false disables, no creation snapshot); `party.response_connection_id`/`party.generation_connection_id` live overrides (clear restores profile party role defaults; missing default blocks); chat/party party+universe instruction append overrides are live strings layered after profile (clear restores); provider delete guard scans all registered chat `ConnectionRef` keys plus profile role refs and party member ids/overrides |
| Chat image/history sparse overrides | image/history owners registered in chat settings registry | live overrides (no creation snapshot): `image.connection_id` (`ConnectionRef`), `image.text_connection_id` (`ConnectionRef`, chat-type image-text role override), `image.style` string style bias override, `image.max_tokens`/`max_turns`/`width`/`height`/`steps` int>=1, `image.cfg` float>0, `history.main_turns`/`older_turns`/`main_images`/`older_images` int>=1; clear restores profile default (missing default blocks typed error) |
| Profile connection refs + capability roles + patch validation | profile-config manager + space validator hook | capability default roles: normal chat `chat.connection_id`, party text pair `party.role.response_connection_id`+`generation_connection_id` (written together), optional universe reaction (uses the generation role), image `image.connection_id`, image text `image.text_connection_id`, guided `guided.connection_id`; non-empty refs validated on patch; delete guard refuses referenced connections 409; missing default blocks at resolution with typed error |
| System config (`system_config`) | system-config manager | listen/auth/http/limits keys; one writer; patch validators run inside the transaction; effects classify restart-required vs live |
| Effective profile read (`/profile/effective`) | config resolver | single inherited-value read for editors; rejects stale/unknown stored keys |
| Seeds and reimport | seed manager | one mechanism: missing leaves, provenance, reset |

Every write to `user.config` goes through the profile-config manager (seed, promptbook refs, compression settings, guided overrides, reset). Domain managers request a patch; they never assemble the aggregate themselves.

## Merge semantics

- Sparse patch: objects merge recursively; `null` deletes; arrays/scalars replace; dotted clear paths allowed; clear wins over value.
- Chat overrides are a typed flat form: only known keys accepted; `0` is a meaningful value distinct from absent; clear removes the override.
- Shipped defaults use lenient JSONC syntax (comments, trailing commas, text blocks) with **strict schema validation**: unknown keys or wrong types fail startup naming file and dotted key. No built-in Go fallback copy; missing defaults are an error. Deployment overrides are restricted to declared namespaces.

## Seeds and provenance

- Units: profile domains (party, image, history, generation, guided, compression, prompting), scroll, and the `promptbook` preset unit (stable seeded ids `user_agency`, `image_trigger` from `defines/promptbook.jsonc`; missing-leaf/provenance semantics). One seed manager owns all of them; no separate marker-based preset seeding.
- Apply missing: writes only absent leaves; idempotent; reruns never overwrite an edited leaf.
- Provenance per leaf: status (`seeded|edited|missing`) plus source version/hash; catalog version is a hash of unit ids and versions.
- Skip marker: writing a skip marker suppresses prompt-update prompts for that catalog version.
- Reimport: selected leaves/subtrees reset to shipped values; object subtree reset uses null deletions to drop profile-only keys.
- Profile reset restores shipped defaults (re-applies missing seeds), clears profile content, seed provenance, and generic UI-state rows, and preserves API connections/credentials and secrets.

## Profile prompt and default keys (catalog v7)

- `chat.connection_id`: normal-chat capability role default (chat connection, empty). New-chat preselection and the inheritance target when a chat clears its connection override; absent/empty blocks scene resolution with typed `not_configured` (never a silent substitute). `party.user_character_id`: persona character id; chat create initializes the party user row from it (empty -> empty user row; unknown id fails create); new chats seed roster from card cast (cast `character_id` optional ref else name-only member). `party.role.response_connection_id`/`generation_connection_id`: party text role default pair (written together; optional universe reaction default uses the generation role; empty = unset and blocks when no configured candidate) for the call-kind precedence table in [party.md](party.md).
- `prompting.scene.*`: `action_writer`, `image_model`, `final_instruction`, `final_role` (system|user|assistant). `prompting.party.*`, `prompting.universe.*`, `prompting.image.*` as in [prompting.md](prompting.md); `prompting.regex.request`/`response` are arrays of strict rule objects (same fields as `regex.Rule`); shipped `response` seeds are `image_tag` (`<image>` -> `/image $1`) and `preplan_summary` (`<preplan>` -> `/lastreply self $1`). `prompting.promptbook` is the default promptbook attachment list (shipped `[]`; shipped presets are library entries, not auto-attached refs); `prompting.lorebook` is the default user-lorebook attachment list alongside it (shipped `[]`; user lorebook ids). New chats materialize both lists merged with caller refs into creation snapshots `promptbook.refs` and `lorebook.refs`; clearing profile leaves restores shipped defaults. `prompting.party.example` owns party example (card `party_example` dropped); party/universe instruction append layering ships -> profile -> chat/party overrides.
- `image.*`: `connection_id` (image connection role ref, empty; chat sparse/action override may select a chat-type connection for the native chat backend), `text_connection_id` (image-text capability role ref, chat connection, empty; chat sparse `image.text_connection_id` override clears to this default), `max_tokens` (4000), `max_turns` (8), `width`/`height` (1024), `steps` (28), `cfg` (>0, 6.5); image admission resolves effective profile -> chat sparse overrides -> action/row overrides once per job and snapshots it into the job; chat image textgen resolves the image-text capability role connection (live chat override clears to profile default; missing default blocks typed error), entity images use deterministic metadata prompts and support character/universe owners. `history.*`: `main_turns` (200), `older_turns` (100), `main_images` (50), `older_images` (50); chat state/paging defaults clamp main page sizes (images state page and explicit older image page use `main_images`/`older_images`).
- `generation.*`: `api_slots` (2), `connection_slots` (1), `max_global_jobs` (32), `max_chat_jobs` (32) plus `generation.adaptive.*` (`enabled:true`, `min_concurrency:1`, `pool_max:32`, `increment_timer_secs:60`, `initial_cooldown_secs:5`, `max_cooldown_secs:60`, `max_retry_wait_secs:60`, `max_attempts:5`); scheduler reads effective values per admission.
- `guided.*`: `connection_id` (guided capability role connection ref, chat connection, empty) and `guided.<kind>.template`/`.schema` strings for `universe|scenario|greeting|character` (empty = shipped define under `defaults/defines/guided_<kind>.jsonc`); effective precedence shipped -> profile -> per-request, never persisted per request; profile patch validates refs and template/schema parse.
- `compression.*`: profile-owned default chat compression settings (`enabled`, `profile`, `rate`, `keep_turns`, `min_chars`, `chunk_size`, `chunk_overlap`, `model`, `quantize`) plus opt-in server compression options within profile scope (`use_server`, `server_profile`, `server_rate`); server compression policy itself stays in app/system config (D-170); shipped values in [defaults.md](../../docs/generated/defaults.md).
- Resolver mapping to scroll snapshot pieces: `space/prompt_resolve.go`; profile `scroll.connection.*` values feed the effective connection scroll fallback (a connection scroll block replaces it whole); prompt composition: [prompting.md](prompting.md).

## Application keys and effects

- Application config (`configs/app.jsonc` overlays from `system_config`/flags/env): `server.listen`; `http.max_body_bytes` (live) and `http.trusted_proxies` (array of IPs/CIDRs whose `X-Forwarded-*` headers are trusted; empty = never trust; flag `-trusted-proxies`/`CHRONICLES_TRUSTED_PROXIES`; restart reason `http`); `auth.*` policy (restart reason `auth`; `auth.refresh_grace_seconds=0` disables replay; `auth.mode` applies live); `compression.server.*` (live); `companion.*` (restart reason `companion`).
- System config patch classifies changed resolved leaves through `config.SystemConfigEffects` and marks restart reasons on the status owner; cross-aggregate checks (auth mode switches via `ApplyModeSwitchTx` with the active-admin actor and optional `single_account_id`, trusted-proxy parsing) are patch validators running inside the patch write transaction; `auth.single_account_id` is request meta persisted in auth-owned `auth_state`, not system_config.

## Change notifications

- ProfileConfig notifier fires after a committed `Patch`; seed manager invokes it after committed ApplyMissing/Reimport/ResetProfile; space publishes `ChangeProfile` (all entries dirty).
- Provider manager notifier fires after committed connection/API create/update/delete; space publishes `ChangeConnection` with connection id (empty for all/API-wide); callbacks run after DB commit outside write locks. Secret account label changes notify provider identity consumers and publish `ChangeConnection` (profile-wide) after commit.
- Library managers publish `library.changed` kind/id; space scroll subscriber maps universe/character/promptbook/lorebook to `card`/`character`/`promptbook`/`lorebook` profile-wide changes and ignores `quick_reply`; `chat.changed` stays chat-origin.

## Reads

- `GET /defaults`: shipped defaults plus sources/provenance view; never profile overrides.
- `GET /profile/effective`: effective (inherited) profile values for editors.
- Unknown/stale stored keys are rejected (never silently returned) on application resolution and both reads (`/defaults`, `/profile/effective`, `/profile/config`); a clear patch may target an existing stale path to remove it.

## Future hooks

- **D-170 compression split:** admin/system config owns server compression policy and its scope; the profile owns default chat client compression settings (browser worker) and whether to accept/use server compression plus options within that scope (may opt out entirely); profile writes of server policy fields are rejected at the API; compression settings stay separate from scroll buckets (scroll reads only its own budget mode/preset/shares; a zero bucket suppresses stored compressed/summary text even if compression data exists).
- **D-162** model metadata and context-size requirements live with providers/config: an explicit default or error, never a silent number.
- New domains register an owner and a seed unit; reset and listing derive from the registry.
- Future plans (lore surfaces, actions, image stages) add keys by owner + reader entries, not ad hoc reads.

## Dropped legacy

- Multiple writers of `user.config` (seed service, space open, promptbook migration, HTTP routes); marker keys (`defaults_imported`, `defaults_seeded`, ...); legacy lenient single-file defaults and snapshot conversions; legacy compression/scroll migration helpers; legacy `user.config.ui`/`layout`; profile-owned server compression fields; ad hoc seed keys mixed into user config.
