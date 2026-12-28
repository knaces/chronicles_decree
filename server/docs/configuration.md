# Configuration

**Purpose.** Resolve runtime values from four scopes with one precedence chain and one owner per key, materialize shipped defaults into profile config with provenance, and validate shipped content strictly. Configuration exists so no feature invents its own fallback or writes another domain's settings.

## Scope chain

`application -> profile -> profile domain (selected connection / card / scenario) -> local (chat / request)`

- What a chat or a connection can change for itself is copied from the profile when it is made ([creation defaults](#creation-defaults)). Everything else reads broad to narrow: a missing narrow value inherits; an explicit clear/null restores inheritance; request scope is one-shot.
- `application`: flags/env, `system_config`, shipped `server/defaults/configs`. `profile`: `user.config`. `local`: chat settings and per-chat overrides.
- **Standard ownership boundary:** the server (application scope) owns server-operation settings (listen, auth policy, HTTP transport limits, process controls, server compression policy) plus shipped server defaults; the profile owns user settings and user-facing defaults, including user-owned LLM connections/API accounts (their concurrency/capacity limits such as generation slots/caps), never server operations; the chat owns its own settings, most of them copied from the profile when it is made. A key in the wrong tier is rejected, not silently honored.
- **One owner per key:** every key has one resolving owner and one reader path. Adding a key means adding its reader and an owner-matrix entry; a key without both is not added.
- Domain snapshots (connection image/scroll fields, card overrides) are stored values, not live reads of shipped defaults; editing a default never silently changes an existing snapshot.
- **Model behavior lives with the model:** the connection is a complete usable profile: model, options, tokenizer, context size, scroll/party/image behavior (`party.specialize`,; see [providers.md](providers.md)). Profile defaults are capability-level role connections: normal chat (`chat.connection_id`), party text (pair keys `party.role.response_connection_id` + `party.role.generation_connection_id` written together), optional universe reaction (defaults to the generation role), image (`image.connection_id`), image text (`image.text_connection_id`), guided (`guided.connection_id`); profile config schema owns the role keys. Prompt text/content comes from cards/scenarios/lore/promptbook, never from loose anchors attached to a chat.

## Creation defaults

A profile setting is the start of a new chat or connection, not a live parent of it. The test for each setting: would someone want to change it for one chat? Then the chat copies the value when it is made and holds it from there on; changing Settings later reaches only chats made after that. If not, the chat reads the profile value as it is.

| Copied when made | Read live from the profile |
|---|---|
| **Chat, from the profile:** the connections for chat, party replies, party consolidated calls, pictures, picture descriptions and speech; `party.world_advance`; `party.chat.world`, `party.chat.world_triggers`; `image.auto_every`, `auto_max`, `auto_turns`, `auto_rest`, `auto_per_speaker`, `scene_backgrounds`, `max_tokens`, `max_turns`, `width`, `height`, `steps`, `cfg`; `speech.read`, `speech.narrator_voice`; `expressions.mode`; `chat.internet_pictures`; `scroll.lore.percent`, `scroll.lore.tokens`, `scroll.recall.max_tokens` | Prompt texts (`prompting.*`) and regex rules: a corrected text reaches every chat |
| **Chat, from the card and the attachment lists:** `universe_id`, `scenario`, `greetings`, `promptbook.refs`, `lorebook.refs`, `toggles.lorebook` | Picture style: the profile text is the weakest of several (profile, scenario, connection, then the chat's own), so a copy in the chat would outrank the card |
| **Connection, from the profile:** the context split `scroll.connection.budget` ([providers.md](providers.md)) | The other lore limits, turn grouping, page sizes (`history.*`), feeling words, compression, generation queue, guided add, prompt cache policy, looks |

- One table in code (`space.chatSettingDefaults`) lists the keys a chat copies; creation, import and clear all read it. A new chat setting with a profile default joins it.
- `POST /chats` takes `settings`: values for keys of this table instead of the profile's, checked like a settings change. Any other key is refused, and the main connection has its own field.
- An empty copied value means none for this chat: a chat made while no picture connection was set does not pick one up later. The main connection is the exception, because a chat cannot run without it: with no default nothing is copied, and the profile value counts once there is one.
- Clearing a copied key takes the profile value of that moment and holds it.
- A branch copies the settings of its chat. An import fills keys the file lacks, or whose connection does not exist here, from the defaults.
- A copied key that is absent (a chat made by an earlier version) reads the profile value until it is set or cleared.
- A connection that something uses cannot be deleted. `GET /connections/{id}/uses` lists the profile defaults and chats (with their party members), and `POST /connections/{id}/replace` moves all of them to another connection of the same type.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Load, merge, validate shipped defaults | defaults manager | strict schema; provenance per leaf |
| Profile config aggregate + patch/clear | profile-config manager | single writer for `user.config`; sparse merge |
| Chat settings overrides | chat settings manager | typed patch; clearing a copied key takes the current default; unknown keys rejected |
| Chat built-in settings keys | chat settings manager | copied at creation `universe_id`, `scenario`, `promptbook.refs`, `lorebook.refs`, `greetings`, `toggles.lorebook` (the choice for the universe's lorebook; [chat.md](chat.md)); from the New chat form, else unset, `toggles.lore_entries` and `toggles.instructions`; `connection_id` (copied from `chat.connection_id`; none blocks with a typed error); the chat's own `greeting_index`, `toggles.instructions`, `toggles.promptbook`, `lorebook.changes` (the chat's own version of entries it does not own; [chat.md](chat.md)), `regex.disabled`, `actions.toggles.db`, `actions.toggles.texts` (absent = off; [rewording.md](rewording.md#permission)) |
| Chat party keys | party manager keys registered in chat settings registry | `party.enabled` sparse bool (absent = enabled, explicit false disables, no creation snapshot); `party.response_connection_id`/`party.generation_connection_id` copied from the party role defaults; chat/party party+universe instruction append overrides are live strings layered after profile (clear restores); provider delete guard scans all registered chat `ConnectionRef` keys plus profile role refs and party member ids/overrides |
| Chat image/speech/history settings | image/history owners registered in chat settings registry | copied at creation except `image.style` and `history.*`, which are overrides of the live value: `speech.*`, `expressions.mode`, `chat.internet_pictures` (never taken from a chat file), `image.connection_id` (`ConnectionRef`), `image.auto_every`/`auto_max`/`auto_rest` int>=0, `image.auto_turns` int>=1, `image.auto_per_speaker`/`scene_backgrounds` bool, `image.text_connection_id` (`ConnectionRef`, chat type), `image.style` string style bias override, `image.max_tokens`/`max_turns`/`width`/`height`/`steps` int>=1, `image.cfg` float>0, `history.main_turns`/`older_turns`/`main_images`/`older_images` int>=1; no connection blocks with a typed error |
| Chat lore and recall sizes | prompt resolver keys registered in chat settings registry | copied at creation: `scroll.lore.percent` 0-80, `scroll.lore.tokens` and `scroll.recall.max_tokens` 0-64000 |
| Profile connection refs + capability roles + patch validation | profile-config manager + space validator hook | capability default roles: normal chat `chat.connection_id`, party text pair `party.role.response_connection_id`+`generation_connection_id` (written together), optional universe reaction (uses the generation role), image `image.connection_id`, image text `image.text_connection_id`, guided `guided.connection_id`, rewording `reword.connection_id`; non-empty refs validated on patch; delete guard refuses referenced connections 409; missing default blocks at resolution with typed error |
| System config (`system_config`) | system-config manager | listen/auth/http/limits/`sharing.public_links`/compression (`compression.server.*`, `compression.browser.*`) keys; one writer; patch validators run inside the transaction; effects classify restart-required vs live |
| Effective profile read (`/profile/effective`) | config resolver | single inherited-value read for editors; rejects stale/unknown stored keys |
| Seeds and reimport | seed manager | one mechanism: missing leaves, provenance, reset |

Every write to `user.config` goes through the profile-config manager (seed, promptbook refs, compression settings, guided overrides, reset). Domain managers request a patch; they never assemble the aggregate themselves.

## Merge semantics

- Sparse patch: objects merge recursively; `null` deletes; arrays/scalars replace; dotted clear paths allowed; clear wins over value.
- Chat settings are a typed flat form: only known keys accepted; `0` is a meaningful value distinct from absent; clear removes the value, or takes the current default of a copied one.
- Shipped defaults use lenient JSONC syntax (comments, trailing commas, text blocks) with **strict schema validation**: unknown keys or wrong types fail startup naming file and dotted key. No built-in Go fallback copy; missing defaults are an error. Deployment overrides are restricted to declared namespaces.

## Seeds and provenance

- Units: profile domains (party, image, history, generation, guided, compression, prompting), scroll, and the `promptbook` preset unit (stable seeded ids `user_agency`, `image_trigger`, `choices` from `defines/promptbook.jsonc`; missing-leaf/provenance semantics). One seed manager owns all of them; no separate marker-based preset seeding.
- Apply missing: writes only absent leaves; idempotent; reruns never overwrite an edited leaf.
- Provenance per leaf: status (`seeded|edited|missing`) plus source version/hash; catalog version is a hash of unit ids and versions.
- Skip marker: writing a skip marker suppresses prompt-update prompts for that catalog version.
- Reimport: selected leaves/subtrees reset to shipped values; object subtree reset uses null deletions to drop profile-only keys.
- Profile reset restores shipped defaults (re-applies missing seeds), clears profile content, seed provenance, and generic UI-state rows, and preserves API connections/credentials and secrets.

## Profile prompt and default keys (catalog v8)

- `chat.connection_id`: normal-chat capability role default (chat connection, empty). Copied into new chats; absent/empty blocks scene resolution with typed `not_configured` (never a silent substitute). `chat.new_type`: `auto`, `story` or `party`, what the New chat window starts with ([party-chat.md](party-chat.md#type)); read by the window only, never copied. `chat.internet_pictures`: `ask` (default), `always` or `never`, for pictures in message text that lie outside the app ([security.md](security.md#pictures-in-message-text)); copied into new chats. `party.user_character_id`: persona character id; chat create initializes the party user row from it (empty -> empty user row; unknown id fails create); the rest of the first roster comes from the creation request ([party.md](party.md)). `party.role.response_connection_id`/`generation_connection_id`: party text role default pair (written together; optional universe reaction default uses the generation role; empty = unset and blocks when no configured candidate) for the call-kind precedence table in [party.md](party.md).
- `prompting.scene.*`: `action_writer_enabled` (shipped `false`: the `/db` action writer block is not sent), `action_writer` (its text, ready to turn on), `image_model`, `cot_instruction` (asks for the `<preplan>` block; sent only while [COT is on](prompting-scroll.md#dividing-the-room)), `final_instruction` (shipped empty), `final_role` (system|user|assistant), `continue_instruction`, `draft_instruction`. `prompting.party.*`, `prompting.universe.*`, `prompting.image.*` as in [prompting-blocks.md](prompting-blocks.md); `prompting.regex.request`/`response` are arrays of strict rule objects (same fields as `regex.Rule`); shipped `response` seeds are `image_tag` (`<image>` -> `/image $1`), `preplan_summary` (`<preplan>` -> `/lastreply self $1`), and `reword_replies` (every reply -> `/reword`, off). `prompting.promptbook` is the default promptbook attachment list (shipped `[]`; shipped presets are library entries, not auto-attached refs); `prompting.lorebook` is the default user-lorebook attachment list alongside it (shipped `[]`; user lorebook ids). New chats materialize both lists merged with caller refs into creation snapshots `promptbook.refs` and `lorebook.refs`; clearing profile leaves restores shipped defaults. `prompting.party.example` owns party example (card `party_example` dropped); party/universe instruction append layering ships -> profile -> chat/party overrides.
- `image.*`: `connection_id` (image connection role ref, empty; a chat or action may select a chat-type connection for the native chat backend), `auto_every` (a picture after every N main replies, 0 = off), `auto_max` (0 = no limit) in `auto_turns` (5) and `auto_rest` (0), counted per speaker with `auto_per_speaker` (false; [limit](images-media.md)), `scene_backgrounds` (false; [backgrounds](backgrounds.md)), `text_connection_id` (image-text capability role ref, chat connection, empty), `max_tokens` (4000), `max_turns` (8), `width`/`height` (1024), `steps` (28), `cfg` (>0, 6.5); image admission resolves the chat's values -> action/row overrides once per job and snapshots it into the job; chat image textgen resolves the image-text capability role connection (none blocks with a typed error), entity images use deterministic metadata prompts and support character/universe owners. `history.*`: `main_turns` (200), `older_turns` (100), `main_images` (50), `older_images` (50); chat state/paging defaults clamp main page sizes (images state page and explicit older image page use `main_images`/`older_images`).
- `expressions.*`: `mode` (`auto`, copied into new chats), `several` (`first`), `keywords` (list of `{name, words}`) ([expressions.md](expressions.md)); `prompting.scene.expression_writer` is the instruction for the model.
- `speech.*`: `connection_id` (tts connection, empty), `read` (`all`), `narrator_voice` (empty); copied into new chats ([speech.md](speech.md)).
- `usage.details_days` (14): days that requests and error texts of model calls are kept ([usage.md](usage.md)). Two weeks is long enough to report a problem noticed later, and old requests hold chat text.
- `generation.*`: `api_slots` (0 = none), `connection_slots` (0 = none), `max_global_jobs` (32), `max_chat_jobs` (32) plus `generation.adaptive.*` (`enabled:true`, `min_concurrency:1`, `pool_max:0`, 0 = no ceiling, `increment_timer_secs:60`, `initial_cooldown_secs:5`, `max_cooldown_secs:60`, `max_retry_wait_secs:60`, `max_attempts:5`); scheduler reads effective values per admission.
- `guided.*`: `connection_id` (guided capability role connection ref, chat connection, empty) and `guided.<kind>.template`/`.schema` strings for `universe|scenario|greeting|character` (empty = shipped define under `defaults/defines/guided_<kind>.jsonc`); effective precedence shipped -> profile -> per-request, never persisted per request; profile patch validates refs and template/schema parse.
- `reword.*`: `connection_id` (chat connection, empty = no rewording) and `instruction` (shipped text); read live, never copied into chats ([rewording.md](rewording.md)).
- `compression.*`: profile-owned server compression opt-in and scan thresholds (`use_server`, `server_profile`, `server_rate`, `keep_turns`, `min_chars`) plus `engines` (priority-ordered `{id, enabled}` registry, `server|browser|llm`; first enabled entry wins arbitration, all-off = no compression; ships browser first but off, server on). The browser entry is the profile's own opt-in; the server entry works only while the administrator has app `compression.server.enabled` on and the profile keeps `use_server` on. Server and browser compression policy stay in app/system config; shipped values in [defaults.md](../../docs/generated/defaults.md). Browser engine settings are app-owned (`compression.browser.*`); no browser keys live in the profile.
- `compression.llm.*`: the optional LLM method (`connection_id` chat connection ref, `mode` trim|summary, `min_chars` 400, `context_rows` 6, `trim_prompt`, `summary_prompt`); see [companion.md](companion.md#llm-method).
- Resolver mapping to scroll snapshot pieces: `space/prompt_resolve.go`; a connection holds its own `budget`, copied from profile `scroll.connection.budget` when it is made, and its `cache` block is laid over the profile's key by key; prompt composition: [prompting.md](prompting.md).
- `scroll.recall.max_tokens` (0 = off, copied into new chats): room for quoted old turns ([prompting-scroll.md](prompting-scroll.md#recall)).
- `scroll.connection.cache`: `ttl_secs` (86400), `death_secs` (604800), `previous_response_id`/`prompt_cache_key` (auto|on|off; auto response id sends nothing, see [prompting-cache.md](prompting-cache.md)), `breakpoints` (auto|on|off, default auto) and `breakpoint_ttl` (5m|1h, default 5m) for explicit `cache_control` markers, plus cache-cost policy fields `billing_mode` (payg|subscription, default payg; a subscription plan bills cached tokens as full input), `keepalive` (auto|off, default auto), and `override` (reference profile id, partial bands/capabilities/pricing/economics). Policy interpretation lives in the `cachekeep` package; provider cache behavior ships as data in `configs/cache.jsonc` (provider names never appear in Go).

## Application keys and effects

- Application config (`configs/app.jsonc` overlays from `system_config`/flags/env): `server.listen`; `http.max_body_bytes` (live) and `http.trusted_proxies` (array of IPs/CIDRs whose `X-Forwarded-*` headers are trusted; empty = never trust; flag `-trusted-proxies`/`CHRONICLES_TRUSTED_PROXIES`; restart reason `http`); `auth.*` policy (restart reason `auth`; `auth.refresh_grace_seconds=0` disables replay; auth mode is derived from account rows, never configured); `compression.server.*` (live); `compression.browser.*` (`rate`, `quantize`, `model`, `force_tokens`, `drop_consecutive`; live; served to the browser engine by the claim route); `companion.*` (restart reason `companion`).
- HTTPS for other devices is not system config: its row, token, and live state belong to [home-access.md](home-access.md). `CHRONICLES_ACME_DIRECTORY` (env only) replaces Let's Encrypt for trials.
- System config patch classifies changed resolved leaves through `config.SystemConfigEffects` and marks restart reasons on the status owner; cross-aggregate checks (trusted-proxy parsing) are patch validators running inside the patch write transaction. System migration v4 drops legacy `auth_state`/`auth_dormant` and clears any stored `auth.mode` override.

Restart and shutdown cancel request contexts to end streaming responses, drain for a bounded time, then close remaining connections; a drain timeout never blocks a restart.

## Change notifications

- ProfileConfig notifier fires after a committed `Patch`; seed manager invokes it after committed ApplyMissing/Reimport/ResetProfile; space publishes `ChangeProfile` (all entries dirty).
- Provider manager notifier fires after committed connection/API create/update/delete; space publishes `ChangeConnection` with connection id (empty for all/API-wide); callbacks run after DB commit outside write locks. Secret account label changes notify provider identity consumers and publish `ChangeConnection` (profile-wide) after commit.
- Library managers publish `library.changed` kind/id; space scroll subscriber maps universe/character/promptbook/lorebook to `card`/`character`/`promptbook`/`lorebook` profile-wide changes and ignores `quick_reply`; `chat.changed` stays chat-origin.

## Reads

- `GET /defaults`: shipped defaults plus sources/provenance view; never profile overrides.
- `GET /profile/effective`: effective (inherited) profile values for editors, plus `server_compression_available` (the administrator's `compression.server.enabled`) and `server_compression_ready` (whether the server engine can compress right now; the rest of the app config stays admin-only).
- Unknown/stale stored keys are rejected (never silently returned) on application resolution and both reads (`/defaults`, `/profile/effective`, `/profile/config`); a clear patch may target an existing stale path to remove it.

## Future hooks

- New domains register an owner and a seed unit; reset and listing derive from the registry.
- New domains (e.g. image stage hooks) add keys by owner + reader entries, not ad hoc reads.
