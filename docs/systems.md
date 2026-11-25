# Systems

> **Legacy narrative (fold pending).** Current state lives in
> [ARCHITECTURE.md](../ARCHITECTURE.md) and [subsystems/](subsystems/README.md).
> This page is broader but unverified; its unique detail moves into the owning
> subsystem page at that page's verification pass (D-154). Do not cite it as
> current behavior.

Package graph and inventory: [generated/packages.md](generated/packages.md).
Database details: [database.md](database.md). Routing: [routing.md](routing.md).

## Shape

```
Lit UI (webui/app/src)
  → typed REST client + SSE
    → net/http ServeMux (server/src/httpapi)
      → auth middleware (global App_Core.db)
        → per-profile space (users/<id>/profile.db + chats)
          → managers (chat, character, promptbook, lorebookmgr, api, secrets, image)
            → storage (SQLite, the only database/sql importer)
```

`readme.md` is canonical. Dependency direction is
`httpapi → managers → storage`; domain packages may depend on each other but
never on `httpapi` or `main`.

## Auth and profile spaces

- Global `App_Core.db`: accounts, login families/tokens, invitations, system config.
- Per-profile `users/<id>/profile.db`: profile, APIs/connections, secrets,
  promptbook, characters, user lorebooks, and chats.
- `space.Manager` lazily builds a full manager stack per profile.
- Normal requests resolve the account from the session or single-mode
  autologin; there are no user IDs in profile/library/chat routes.
- Single mode autologins user 1 only while it has no password. Setting a
  password requires login; clearing it restores autologin.
- Admin role manages accounts/invites/system settings; they do not read other
  profiles' libraries. The last remaining admin cannot be demoted or deleted.
- Account deletion closes the space and removes `users/<id>/` completely.
- Invites create passwordless pending accounts with single-use hashed tokens.
- Global `defaults/universe` is read-only; each profile can add private
  universes that override templates by name.


## Request lifecycle

1. The UI calls a typed client method with the session cookie.
2. `httpapi.Wrap` adds panic recovery, `X-Request-ID`, security headers, and
   request logging.
3. The global dispatcher resolves auth, then the profile space, then the app
   route. Public routes are health/defaults/auth/static.
4. Handlers parse/validate (`apperr.ErrValidation` → 400), call a manager, and
   map errors (404/409/408/504/500).
4. Managers take striped per-chat locks where needed, validate, and call
   storage.
5. Responses are JSON; streamed replies/jobs use SSE.

Write routes require `application/json`, cap bodies at 64 MB, reject trailing
JSON, and disallow unknown fields.

## Configuration defaults

- `defaults/` is split by ownership: `defines/` is prompt/formatted text the
  server inserts (changing it changes model behavior) and `configs/` is runtime
  settings (listen/port, companion, compression, scroll). Both decode into one
  `defaults.Defaults`; `sources` records which file last set each group so the
  UI can label fields (`GET /defaults`).
- Loading is layered: shipped `defines` (alphabetical), shipped `configs`
  (alphabetical), then an optional deployment override
  `<data>/defaults/configs/` (alphabetical). Scalars and arrays replace,
  objects merge; a missing shipped tree is a startup error (there is no
  built-in fallback copy since C4).
- Shipped and override files are strict: unknown keys and type mismatches fail
  startup with the file and dotted key. Profile/chat overrides stay lenient.
  Override files may only set `app.*` and `user.scroll.*`; defines are
  shipped-only.
- The full key reference (type, source, effective value) is generated at
  [generated/defaults.md](generated/defaults.md); backups carry the override
  directory with the rest of the data directory.

## Universes and characters

- Global `defaults/universe/<Name>/` cards are read-only, stored as `<Name>.json` (preferred; shared cards keep their names) or the legacy `universe.json` (both load; writes normalize to the folder name).
- Each profile has `users/<id>/universes/`; private cards override templates with
  the same name.
- `universe.Manager` loads both roots, writes/deletes only the private root, and
  reports `source: user|template` in list responses.
- A card holds instructions, post-instructions, scenarios, an embedded
  lorebook map, and the folder's static character cards. Instruction sets carry
  `default_toggle` (starting state) and `required` (always on; per-chat toggles
  cannot disable it).
- **Character-card authoring:** `characters/<key>.json` is written through the
  manager for private universes (`CreateCharacter`/`UpdateCharacter`/
  `CopyCharacter`/`DeleteCharacter`), so hand-authored and app-authored cards are
  the same on-disk format. A created card takes today's identity code
  (`<code>_<display>`); the key is the stable card id (allocated from the display
  name, never renamed, so `(source, source_key)` imports stay linked) and the
  display name may change on save. A duplicate is a new entity (today's code plus
  the next identity slot); a manual duplicate name in the same folder is a
  conflict. Saving bumps a dotted `version` when the author left it at the stored
  revision, so a host's re-import upgrades instead of duplicating. Prose blocks
  and extra-lore entries pass the same `character.NormalizeEntry`/lorebook
  contract as library sheets; templates stay read-only (copy first).
- Character sheets are per-profile (`profile.db.character`); party membership is
  per-chat. Each sheet is a **specialized lorebook**: flat metadata (`name`,
  `note`, `created_by`, `version`, `persona`, `tags`), a `description` object, a
  `notes` object, and an optional `entries` map of full lorebook specs. The
  description and notes objects combine the prompt text (`content`) with the
  lorebook trigger that places it; every field is optional and defaults to an
  empty content plus the documented trigger defaults (description: enabled /
  every turn / chat+active_party; notes: enabled / transient / fuzzy
  display-name keyword / chat only). Description/notes/entries are inserted
  through the same G5 reference pipeline as lorebooks; the normal `# Party`
  block is a names-only cast list, while party reaction prompts still use the
  full descriptions. Universe `characters/` cards are predefined party members
  (static assets, imported or reset into the profile library and tracked by
  `(source, source_key)`; a card that already carries an identity code keeps it
  on first import, while a hand-authored plain name gets today's code); they are
  never references, and per-chat edits live in the user/chat database. `created_by` + `version` drive shared-sheet imports
  with the same duplicate/upgrade rules as universe cards.
- **Template characters:** `<character-root>/` (default
  `<exe>/defaults/character`) is scanned when a profile space opens, one folder
  per sheet (the same shape as universe folders). The card file is
  `<folder>.json` (preferred), `character.json` (fallback), or a lone other
  JSON (legacy), and the folder name is the stable `source_key`; renaming the
  file keeps the row (a legacy `folder/file.json` key is adopted in place, IDs
  stay stable). Root-level `*.json` files (except `template.json`) stay
  supported as legacy sheets keyed by file name, and an ambiguous folder
  (multiple JSON files, no known name) is reported instead of guessed.
  `source=template` rows follow the shared update rules: missing cards are
  added, identical content is a duplicate, a same-creator higher `version`
  updates in place, and otherwise the library row is kept.
  `POST /characters/reload` forces template-sourced rows to match the files;
  rows the user created/imported are untouched, deleting a file does not delete
  a row, and broken files are warnings. The library UI has a **reload
  templates** button and a `template` badge.
- **Image galleries:** characters and universes own a tagged gallery
  (`imageasset.Asset{file, tags, note}`); the first asset is the default
  avatar/cover. Character galleries persist as `character.images` JSON
  (profile schema v4) with files in `<data>/characters/<slug>/` (renaming a
  sheet moves the folder; deleting it removes the folder); universe galleries
  round-trip in the card file with files in `<root>/<folder>/images/`, so
  folder copy and `.tar.zst` bundles carry them. Templates serve their shipped
  images but reject uploads. Uploads are capped at 8 MiB and sniffed to
  png/jpeg/webp/gif; file names are generated, validated, and confined to the
  owning directory. Per-entity routes are `POST .../images`,
  `POST .../images/generate` (Imagine), `GET/PATCH/DELETE .../images/{file}`,
  and `PUT .../images/primary`; each mutation returns the updated entity.
  Imagine resolves only the profile image layer (`user.config.image` plus
  image-target defaults), writes a textgen prompt when
  `image_text_connection` is set (otherwise a deterministic metadata prompt),
  queues an `entity_image` job, and returns `202 {job}` immediately. The runner
  uses the generation admitted with the job (model/endpoint/secret/pool), calls
  the image driver, and stores the result as a `generated` gallery asset with
  the final prompt as its note; failures write nothing. The shared
  `image-gallery` editor polls `GET /jobs/{jobID}` and re-reads the entity on
  completion, so a queued Imagine never holds the request or blocks chat
  generation. `entity-avatar` (initials fallback) is used in library rows, the
  character picker, and the party roster. Tags such as
  `expression:*`/`state:*` are the hook for the future LLM expression system.

## Quick replies

- Profile-scoped snippets in `profile.db.quick_reply` (`name` unique, `text`,
  optional `shortcut` + `category`, `position`). Name/text are required;
  shortcuts auto-prefix `/`, are lowercased, cannot contain spaces, must be
  unique case-insensitively, and every prompt-command token (`/image`, `/img`,
  `/search`, `/party`, `/db`, `/roll`) is reserved (the UI derives the set from
  `PROMPT_COMMANDS`; the server validates the same list).
- `quickreplies.Manager` owns list/get/upsert/delete/reorder; PUT-by-name
  upserts in place (creation time/position kept) and reorder is stale-client
  safe (unlisted entries keep their order).
- Routes: `GET /quickreplies`, `POST /quickreplies/reorder`,
  `GET/PUT/DELETE /quickreplies/{name}`.
- The prompt bar menu inserts a snippet into the composer or sends it
  immediately. A leading slash token (`/hi rest`) expands at send time in the
  shell, so prompt macros (`{{user}}`, `{{party}}`, …) resolve server-side and
  `/image` inside a snippet still queues an image.
- The composer also offers **slash autocomplete**: typing `/` (or a shortcut
  prefix) with no trailing text opens a suggestion list; ArrowUp/Down moves,
  Enter/Tab inserts the snippet, Escape closes; a reserved command token is
  never suggested or expanded.
- The WebUI keeps one cached list (`state/quick-replies.ts`, local subscribers
  plus a `quick-replies` data-change broadcast) and edits it in the dedicated
  **Settings → Quick replies** tab (`settings-quick-replies`: filter, new,
  create/save/reorder/delete, shortcut validation).

## Promptbook

- Promptbook entries are profile-private instruction supplements referenced by
  name from the profile (`user.config.promptbook`) and per chat
  (`promptbook.refs`); `toggles.promptbook` mutes one per chat.
- Each entry has a `placement`: `instruction` (static, after card instructions
  and before the scenario) or `post` (volatile tail). Post entries carry a
  multi-select `scope` of `user`, `party`, `universe` (all three default) and are
  inserted after the card/scenario post instructions and before the final
  instruction; the main reply sees `user`, party calls see `party`, and separate
  universe reactions see `universe`.
- `SourceUserPostSupplement` blocks never enter the cached piggyback prefix;
  `splitUniversePayload` skips them and `promptbookPostsFor` filters by surface.
- The shipped `User agency` and `Image trigger` presets are `post`/`user` for
  new or reset profiles; existing entries are not rewritten.

## Sharing

- Promptbooks are private to a profile.
- Two layers: versioned JSON bundles (`/export`, `/import`) are the primary
  single-file path (no assets), and optional tar.zst folder archives
  (`/export/bundle`, `/import/bundle`) carry a universe's characters/assets or a
  character's reserved images. `data/shared/` holds public files/notes for
  cross-profile exchange; `users/<id>/shared/` is the profile-private drop area
  with the same `.json`/`.md`/`.txt`/`.zst` rules.
- Both layers use `skip|overwrite|copy` through one import contract
  (`server/src/library`): identical content is reported `duplicate` and never
  copied, a same-creator higher version is `updated` even in skip mode, and
  copy allocates the next identity slot for universes/characters/promptbooks or
  a `(n)` suffix for lorebook names. Bundle responses count actions through one
  tally.
- Bundles never include secrets or connection credentials. Chat sharing is
  bundle-dependent and deferred.
- See [sharing.md](sharing.md).

## Chat branches

- Every chat has a name (`chat.name`, defaulting to the scenario, else the
  universe) plus optional `branch_of`/`branch_turn` provenance.
- `POST /chats/{id}/branch {turn_id, name}` copies the story through one
  committed turn into a new chat: settings (minus pending reactions), turns with
  fresh ids and remapped metadata, party roster, chat lorebook, starred
  lorebook references, and images anchored at/before the turn. The source chat
  is untouched.
- Branching is internal only; it does not use the sharing bundle layer.

## Prompt assembly

The Scroll is the context engine. Block order is cache-critical and is owned
by one ordered contributor list (`server/src/scroll/contributors.go`); the list
is never sorted at runtime and `scroll_test.go` pins the exact block order.
Budget, append, and cache-identity rules are documented once in
[scrollcache.md](scrollcache.md); this section covers ordering only.

1. **Static:** card instructions → profile/chat promptbook `instruction` entries → scenario instruction → chat
   defines → party cast (names only) → baked lorebook references (G1/G2/G4 plus
   G5 character description/entries).
   The chat-defines block names the user-row persona when one is selected,
   otherwise the profile name (matching `{{user}}`); a user persona's sheet
   still contributes its G5 description/notes/entries.
2. **Scroll:** summary head → compressed middle → verbatim base → living
   lorebook appends → new turns.
3. **Transient:** transient/probability references (including G5 character notes).
4. **Volatile:** action writer → newest turns (CT/MRT) → card/scenario post
   instructions → promptbook `post` entries (filtered by
   `user`/`party`/`universe` scope) → final instruction.

Static content is not rebuilt every turn. Chat mutations notify the Scroll;
lorebook edits append updated directives instead of forcing a rebuild unless a
baked entry is disabled/deleted. There is no separate note placement: a starred
entry is an ordinary lorebook entry and follows static/transient placement.

**Summary head fallback.** Older turns are represented by their `<preplan>`
summary; when a turn has no summary the engine uses its compressed text, then
its original text, in that order. The head fills only the remaining window
budget (newest summaries first) so fallback originals cannot overrun the
window; skipped/older entries are dropped rather than pushing the payload over
`max_window`.

**Instruction grouping.** Four optional paired delimiters wrap the core groups
(user-level `user.config.instruct_grouping`, defaults in
`defaults/defines/formatting.json`): system instructions (card instructions +
promptbook), the scenario instruction, baked references, and transient
references. They are ordinary payload blocks (`Source = "grouping"`) in the
group's own section, rendered only when the group has content; each side is
independent and an empty value removes it. Living appends, history, chat
defines, and party cast are never wrapped. Static groups are part
of the cached prefix; `PUT /user` invalidates open engines.

**Invalidation.** Managers publish after a committed write on the space's
`notify.Bus` (`server/src/notify`) and the Scroll subscribes once: chat-scoped
lorebook entry edits keep the append/update path, while character, promptbook,
universe, profile, and whole-book lorebook writes invalidate every open engine.
Route handlers never decide what to invalidate, so a new write path cannot
forget a cache.

**Block → message transform.** `chat/prompt.Messages` is the only converter
from ordered blocks to provider messages. It expands `{{user}}` and the
roster macros (see [Macros](#macros)), applies request-side regex, tags member
turns with `Name: ` when the roster has more than one name (the whole roster,
so historical speakers stay attributable), clamps roles, and merges
consecutive same-role runs. Scene, party, universe-reaction, image-textgen,
and the debug preview all call it; a rule added there applies to every LLM
surface. `FinalRole` (`user.config.chat.final_message_role`, default `user`)
moves the trailing *instruction* block (`universe-prompt`, `party-prompt`,
card/scenario post instruction) to `system` for providers that reject a
trailing user instruction; a trailing chat turn is never rewritten.

**Budget.** `chat/prompt.Budget` estimates the prompt against the Scroll's
`max_window`, trims the oldest volatile history first and then the summary
head, and never trims the cached prefix, instructions, or the newest chat turn.
The debug payload preview reports `tail_tokens`, `budget_trimmed`, and
`budget_over`.

## Macros

`server/src/macros` expands prompt tokens in one place; `prompt.Messages` calls
`ExpandAll` for every block, so scene, party, universe, image, and preview
surfaces agree.

| Token | Scope | Expansion |
|---|---|---|
| `{{user}}` | every prompt block | The chat user-row persona's display name when one is selected, else the profile display name (default `User`). |
| `{{universe}}` | every prompt block with an active chat | The active universe card's display name (creation prefix stripped); literal when no universe is resolved. |
| `{{self}}` | universe/character-authored text | The owning entity's display name: the universe card for its instructions/scenario/post-instructions/lorebook, the character for its description/notes/entries and party sheet. Expanded at block creation, so a multi-character party prompt names each sheet correctly. Promptbook and chat text leave it literal. |
| `{{party}}` | party instruction text only | Individual call: the reacting member's name. Grouped call: the comma list. Never expanded in the main scene prompt. |
| `{{allparty}}` | every prompt block with roster context | Every roster display name, **including the user row**, in roster-id order (0 first, then ascending). Disabled, offstage, and connectionless members are included. |
| `{{allnotuser}}` | every prompt block with roster context | As above, but excludes the user row positionally (never by name). If the user row was deleted, all names expand. |
| `{{image_model}}` | image generation text | The image target connection's model id (`rc.Model`), expanded in style, textgen pre/post, prompt template, negative, and the focus slot. Useful for model-specific phrasing. Falls back to "the configured image model" when unset. |

- Names use `identity.DisplayName` (creation prefix stripped).
- The user row (id 0) resolves to its persona character's display name when
  set, otherwise the profile name.
- Roster rows without a resolvable character have no name and are skipped.
- Tokens stay literal when the surface has no roster (or when `allnotuser`
  would be empty), so a typo is visible instead of silently blank.
- Expansion order is `{{user}}` → `{{universe}}` →
  `{{allparty}}`/`{{allnotuser}}` → request-side regex. Response-side regex
  never sees macros; they are prompt-only.
- Image textgen (chat scene prompts and entity **Imagine**) expands the same
  macros in its pre/style/post/focus slot and entity metadata. Entity Imagine passes
  the card name (or a character's source universe) for `{{universe}}`.
- `{{image_model}}` is image-only: it resolves to the image target's model id
  and can be used in the image style, textgen pre/post, prompt template,
  negative prompt, and the focus slot.
- The in-app reference lives in the prompt bar's **Commands & macros…** popup
  (`state/commands.ts` exports `PROMPT_MACROS`), so help text and behavior share
  one list.
- `{{party}}` stays scoped to party builders; it is not a global token.

## Starred lore entries

A chat's **starred** list is a shortlist of references to ordinary lorebook
entries, not a parallel note system. `chat_favorite` rows in Chat_[ID].db hold
`scope` (chat|universe|user), `book`, `name`, `position`, and a unique
constraint on the triplet; the entry itself stays in its owning book and is
evaluated by the normal lorebook engine with its own trigger/placement/budget
settings. Deleting or renaming the entry leaves the reference dangling, and the
resolver reports it as `missing` so the panel can only unstar it.

`chat.Manager` exposes `ListFavorites` (resolved specs, missing flag, panel
order), `AddFavorite` (validates the entry, idempotent, caps at
`MaxChatFavorites` = 24), `RemoveFavorite`, and `ReorderFavorites` (1000-step
positions; unlisted rows keep their relative order after). Routes:
`GET/POST /chats/{id}/favorites`, `POST /chats/{id}/favorites/reorder`,
`DELETE /chats/{id}/favorites/{favoriteID}`.

The UI is the **Starred** overlay (also `?window=chat-starred&chat=<id>`)
opened from the button beneath the prompt bar menu, plus a star/unstar control
in the chat lorebook editor header. **+ new note** creates a chat-book entry
with `transient: true`, `ignore_budget: true`, `on_turn_count: 1`,
`priority: 10000` (named `note N`) and stars it. Rows show an enable switch,
name, up/down position, collapse/expand, and a truncated text preview when
collapsed; the note text sits under the bar with unstar/delete beneath it, and
an **advanced** expander exposes the full shared lorebook entry editor. Edits
autosave (debounced, flushed on teardown) and publish a `lorebook` change so the
context meter refreshes. Static entries are tinted because editing them appends
an `(Updated)` directive on every pull, and starring one shows an OK alert;
transient entries reinsert their current text every turn.

There is no `chat_state` table, no note placement field, no model-written note
block, and no state toggle in chat settings. Branching copies the chat's stars
along with settings, roster, lorebook, turns, and images.

## Regex rules and reply commands

- Rules live in two sections, never mixed: `to_provider` patches the request
  (targets `user_message`, `party_message`, `party_generation_request`; block
  flags `instruction`/`lore`/`scenario`/`history`; newest-first `older_than`
  default `-1`) and `from_provider` rewrites the saved response (targets
  `to_user_response`, `to_party_response`, `to_party_generation`). Card rules
  run before profile rules; `regex.disabled` disables ids per chat. Invalid
  rules are skipped, never fail a reply.
- A `from_provider` boundary gates a streamed block: the gate holds a candidate
  start, captures through the end, runs `find` on the span, and emits the
  replacement. A ~400 ms prefix hold and 3 s open-block cap prevent a stuck
  stream, and retraction trims only that member's buffer. No boundary means a
  final-pass transform only; `capture_once` stops after the first match.
- Commands: `/db get|set` targets committed rows (`turn=<id>` or explicit
  `back=<n>`, always ordered by `position`, with optional
  `owner`/`target`/`role`/`origin` filters; the v1 field is `summary`).
  `/lastreply` targets the current group's pending draft first, then a held
  current-reply summary, then the newest committed row. Owner/target values are
  `universe|user|party|<party id>`; `party` is the wildcard. A write never
  defaults its ordinal.
- `{{selfid}}`/`{{targetid}}` expand in command text only, from reply meta.
  The composer's `/db` path is `POST /chats/{id}/db {command}`; `/lastreply` is
  model/rule-only. A model `get` has no return channel and is logged, not
  injected into the prompt.
- The optional `<db>` block (off by default; chat toggle `actions.db`) carries
  one `/db` or `/lastreply` command per block. It is always stripped from the
  visible reply but executes only when enabled. The shipped
  `preplan_summary` from-provider rule strips `<preplan>` and writes the summary
  via `/lastreply field=summary text=$1`; disabling/deleting the rule leaves
  the block visible and the summary empty. The shipped `image_tag` rule is the
  second consumer (`/image $1`, direct).

## Lorebooks

- `lorebooks` is a pure engine: after the absolute `enabled` gate, the
  trigger methods are **OR'd in priority order** — turn-count cadence →
  keyword → score (BM25, pass 0 only) → probability. The first satisfied
  method triggers; an entry
  with no configured method is **always-on** (the deliberate default, less
  error-prone than a silently dead entry; `on_turn_count: 1` is the explicit
  spelling). Scope text, the match window
  (`match.match_turns` / `match.match_token_window`) and turn type
  bound what a method scans. Recursion is keyword-only (each pass scans text
  activated by earlier passes), score is pass-0 only, and a matched entry is
  never re-tested.
  `score_match.enabled` gates the BM25 half. Probability is the last
  trigger path and always places the reference in the transient block; it is
  rolled at most once per entry per pull and never during a recursion pass
  (an already-transient entry rolls first and skips keyword/score work).
- The entry spec groups its matcher config under `match`
  (`match_turns`, `match_token_window`, `keyword`, `score_match`);
  `score_match` carries `enabled`, `BM25{k,b,tk}`, and `vector{st,tk,k}`.
  Only `description` is required: a missing/empty `keyword` block is an
  empty list (no keyword condition), and an entry with no turn count or
  probability is therefore always-on (so a probability-only entry also works). The vector block is parsed, validated, and
  persisted for the future
  BM25 + vector RRF retrieval (D-031) but is not evaluated yet. `match` is the
  only matcher block (CO-25): the old top-level flat keys are ignored on read
  and rejected by strict write decoding, and the character sheet's flat
  `description`/`notes` trigger object is an authoring shape mapped to `match`
  at the boundary.
- Keyword/fuzzy/BM25 scoring is `server/src/textmatch`: case-insensitive
  substring, fuzzy (single-word edit ratio and multi-word token-set Jaccard at
  0.85), and BM25 with `Score{k,b,tk}` (nil = defaults, explicit zero honored).
  Party keyword triggers call the same matcher; retrieval can reuse it.
- `lorebookmgr` exposes three public scopes: user books, universe card maps,
  and chat books, resolved through one internal `home` adapter per scope
  (`home.go`), so book/entry CRUD has no per-type switches.
- `ResolveChat` merges chat → universe → attached user books. Anchors are
  `[G#,R#]` (`G1` chat, `G2` universe, `G4` user; `G3` reserved).
- Static entries bake into the static block; new/transient/probability entries
  render in the scroll/transient blocks.
- Routes are split by job: `/lorebooks` lists (bulk pulls with
  `return`/`scope`/`lorebook`/`q`/`chat` filters), `/lorebook` manages one whole
  book, `/lorebook/entry` manages one entry (`?entry=` required). A stray
  `entry` argument on the other routes is a 400, not a silent mode switch.

## Providers and local endpoints

- Provider keys/protocols are strict: `openai` (OpenAI-compatible),
  `koboldcpp` (native KoboldCpp), `openrouter`, and `nanogpt` (both
  OpenAI-compatible with preset endpoints). Unknown protocols are rejected.
- Provider presets carry `default_base_url` plus default chat/model/image
  paths. OpenRouter is `https://openrouter.ai/api/v1`; NanoGPT is
  `https://api.nano-gpt.com` with `/api/v1/chat/completions`,
  `/api/v1/models?detailed=true` and `/api/v1/images/generations`. Explicit
  `params.chat.path` / `params.image.path` still override the preset paths.
- Model catalogs can be per connection type (`ProviderSpec.ModelsPaths`):
  NanoGPT lists text models at `/api/v1/models?detailed=true` and image models
  at `/api/v1/image-models`, so an `image` connection never shows chat models.
  Model lists are filtered by the connection type when the provider reports
  capability metadata (`mode`/`category`/`output_modalities`); a catalog with
  no metadata (for example OpenAI `/models`) is returned unchanged rather than
  guessed. `GET /apis/{id}/models?type=<type>` supports an unsaved connection.
- A generic `openai` row whose base URL host matches a preset inherits that
  preset's paths (`ResolvedConnection.EffectiveProvider`), so a NanoGPT URL
  pasted under OpenAI-compatible still pulls `/api/v1/models`. The API form
  detects the same match and offers to switch the protocol explicitly.
- An **API row** is a provider account. It owns everything needed to reach
  the provider and nothing a request chooses:
  - human `name` (OpenAI, OpenRouter, NanoGPT, Local Kobold)
  - protocol
  - base URL or endpoint policy
  - auth (`secret_name`, scheme), default headers, absolute concurrency
  - **no type, no model, no tokenizer, no generation settings**
- A **connection row** is one usable configuration on that account. It owns
  everything a request chooses and nothing about the provider account:
  - **`type`** — `chat`, `image`, `multimodal`, or `image_textgen`
  - model
  - tokenizer
  - generation/chat options and provider-specific generation config
  - connection-level headers/concurrency
  - **no protocol, no base URL, no auth**
- One API backs any number of connections, and nothing forces them to share a
  type: a single NanoGPT account can serve a `chat` connection and an `image`
  connection side by side. The only constraint is that the API's protocol
  supports the connection type (`ProviderSpec.connection_types`); the type
  picker only lists those, and an omitted type defaults to `chat` when
  supported. Changing an API's protocol re-validates its existing
  connections.
- Endpoint modes live on the API row:
  - `api` uses the API base URL
  - `client` uses the effective requesting client address + port
  - `fixed` uses a configured host/IP + port
  - `bridge` is reserved for browser-side inference and is deferred
- `client` endpoint policy is per API: proxy trust, remote socket, browser hint,
  or a named source. Hints are IP literals and default to
  loopback/private/link-local.
- WebRTC detection is a best-effort browser helper; manual override is always
  available. The browser sends `X-Chronicles-Client-IP` when a hint exists. The
  effective address is captured into async chat/image jobs.
- `koboldcpp` uses native `/api/v1/generate` and
  `/api/extra/generate/stream` with a configurable `{{system}}`/`{{messages}}`
  prompt template; OpenAI-compatible connections keep the existing chat
  completions transport.
- Wire dialects are a registry (`api/protocol.go`): a protocol implements
  `Stream`, `ListModels`, `CheckHealth`, and `Body`; OpenAI
  (`openai.go`) and KoboldCpp (`kobold.go`) register themselves. Client
  dispatch is one lookup; an unknown/empty protocol falls back to OpenAI.
- Model discovery uses the API endpoint and is exposed per API and per saved
  connection. Model selection remains on the connection profile. Lists are
  filtered by the connection type when the provider publishes capability
  metadata, and enriched from `modelinfo`'s cached LiteLLM snapshot
  (`<data>/cache`, 24h refresh, offline fallback) with context/output limits,
  price, mode, and vision/reasoning flags; provider-supplied metadata wins and
  LiteLLM only fills gaps. The connection form uses the model max as the
  context/max-response cap.
- Image backends are a registry too (`image/driver.go`): `openai` (two-step,
  `/images/generations`) and `native` (`NativeChat`: one OpenAI-compatible
  chat-completions request with `modalities:["image","text"]`, reading
  `message.images[]`, content image parts, or `data[]`) register at init.
  `image.Select(name, native)` picks the driver; `params.image.provider`
  overrides the default, and a capability mismatch is an explicit error.
  Native prompts skip the textgen pre/post (there is no prompt-writing stage)
  and instead carry a direct-image pre plus directive; provider-specific
  knobs ride in `params.image.request_json`.
- Outbound provider calls share one scaffold (`api/http.go`): `DoRequest`
  (URL join, config headers, auth, caller-owned body), `DoJSON` (bounded read
  + typed status error), `StatusError` (body snippet + `Retry-After` in
  seconds or HTTP-date). Streaming keeps its timeout policy in the caller.
- Chat-side connection use is one predicate table (`chat/connections.go`):
  `validateConnection` (chat/image/image-text capability), `resolveConnection`
  (validate → resolve endpoint/model), and `generationFor` (secret fetch).
  Chat, party, image, and image-textgen all resolve through it.

## Errors

Every JSON error body is `{error, code}`. `writeError` maps domain sentinels to
status + code; hand-written error bodies inherit a status-derived code
(`validation`, `unauthorized`, `forbidden`, `not_found`, `conflict`,
`rate_limited`, `timeout`, `internal`). `apperr.Code(err)` is the stable
classifier (`validation`, `not_found`, `in_use`, `busy`, `queue_full`,
`job_not_found`, `not_configured`, `conflict`, `timeout`, `internal`).

`ErrNotConfigured` covers the settings preconditions: no chat connection, a
deleted/unresolvable connection, a missing secret, or no image target. It maps
to HTTP 400 with code `not_configured`; the webui routes that code to the
connection guide (pre-send rejection, streamed reply error, and image submit).
Job views and SSE `error`/`party_error` events carry the same code.

## Layered chat settings

Image, history, and party settings share one engine
(`server/src/chat/sparse_settings.go`):

1. built-in defaults (the shipped `defaults/defines/instructions.json` prompts,
   materialized into `user.config` by the seed service),
2. the profile patch (`user.config.image` / `.history` / `.party`),
3. domain layers (`customize`: scenario `image_style`, image target
   connection defaults, `user.config.connections` party defaults),
4. the sparse chat patch stored in `universe_settings` (`image.settings` /
   `history.settings` / `party.settings`).

Each domain keeps its `apply` semantics (clamping, prompt appends, enum
validation); the engine owns the one profile read, decode rules, layer order,
and stored-patch application. Patch writes go through `chatsettings.MergeJSON`,
so `clear` (return a key to the inherited value) is implemented once.
`SessionInfo` exposes both the inherited layer and the raw override for
per-field reset UI.

Name-reference lists (promptbook, character seeding, lorebook attachments,
Scroll refs) use `refs.Normalize` (exact dedupe) / `refs.NormalizeFold`
(case-insensitive, lorebook attachments) / `refs.Merge` (profile-then-chat,
first wins).

## Replies, jobs, and pools

- `POST /chats/{id}/reply` and `/regenerate` submit an in-memory job.
- `Reply` and `Continue` run through one `generateMainReply` pipeline: the
  same guard, prompt build, stream, `<db>` stripping,
  from-provider transforms, main draft, party/universe phases, group finalize +
  autosave timer, and command execution. The plan supplies the guard origin and
  a setup step (append the user turn, or commit pending groups and anchor after
  the tail).
- Jobs are queued globally/per-chat with per-API/connection concurrency caps,
  target locks, and adaptive pools.
- Job kinds map to runners (`chat/jobs.go`): `reply`, `regenerate`,
  `regenerate_draft`, `image`. A runner carries optional terminal hooks
  (cancel/error) so kind-specific state (image rows) updates without switch
  cases in the scheduler. TTS/ASR are expected to register runners.
- A pool tracks memory, cooldown, success streaks, and network failures; 429/503
  reduce concurrency, success increments after a timer. Its key is the endpoint
  URL (the stored base URL, or the per-request client URL) plus account label,
  forced provider, and model; a row with no durable URL (preset default, or a
  `client`/`fixed` endpoint) adds its API row id, so its ceiling still sums its
  own connection caps. A soft provider selector stays in the shared pool; only
  a hard-pinned one is a separate quota. Pools survive a chat close and are
  pruned after an hour idle. With adaptive pools disabled, a 429/503
  `Retry-After` sets the retry wait (capped by `max_cooldown_secs`).
- Text and image submissions share `JobManager.enqueue`: generation
  resolution, the queue-cap check and registry insert (one lock section), job
  construction, and the `queued` event exist once. Text jobs dedupe request
  ids; image jobs are always new work.
- Transport is provider-dispatched through the protocol registry: OpenAI-compatible
  chat completions or native KoboldCpp generation, using the resolved endpoint,
  auth scheme, params, and request JSON.
- SSE events (`queued`, `start`, `reasoning`, `delta`, `done`, party events,
  `snapshot`, `throttled`, `cancelled`, `error`, `job_done`) are replayable per
  chat/job. `reasoning`/`party_reasoning` carry provider "thinking": it streams
  separately, never enters the visible text or prompt history, and the selected
  variant's reasoning is stored in `TurnMeta.extra.reasoning` on commit.
- `<preplan>` blocks are stripped by the seeded `preplan_summary` from-provider
  rule; its capture is written to the reply summary through `/lastreply`.
- The newest assistant group is the **tail**: swipe regeneration only applies
  to it (`RegenerateTurn` rejects other turns and excludes the swiped reply
  from the prompt), while `POST /chats/{id}/continue` appends a brand-new
  message after it with the current replies kept in context (party phases
  run like a normal reply, no user turn is appended). A trailing **user
  prompt** (for example after deleting a single assistant reply) is also a
  tail and offers **generate reply** through the same continue path; starting
  that generation moves the prompt into history immediately while the pending
  reply takes the tail. Bulk deleting from a post through the newest turn is a
  pure range delete: prompts before the range are never swept, so deleting an
  assistant reply leaves its prompt as the tail (generate reply); delete the
  prompt itself to rewind further. A committed greeting is also a tail when it is the
  newest turn; its arrows pick another scenario first message
  (`PATCH /chats/{id} {greeting_index}`), matching the swipe concept for a
  non-LLM opening. A scenario switch never rewrites story turns: it appends
  the new scenario's greeting at the tail, or reseeds the greeting draft on an
  empty chat. Switching again before the user writes replaces that tail
  greeting instead of stacking a second one; greeting-only turns hold no user
  content, so the append rule is unchanged for real history.
- Chat text renders through the client formatter (`state/rich-text.ts`):
  HTML comments are stripped, and headings, code fences, pipe tables, quotes,
  flat lists, emphasis, and dialogue/action colors are rendered as escaped
  Lit templates (never raw HTML). Dialogue styling keeps the original
  opening/closing quote characters; they are content, not formatting markers.

## Media assets

`server/src/media` owns generated files under the data root:
`images/<chatID>/<name><ext>` (a future audio kind would add its own folder),
MIME→extension mapping, chat-folder deletion, and the containment guard that
refuses paths escaping the data directory. `chat` writes image bytes through
it, serves through it, and deletes chat assets through it.

## Turn groups, drafts, and party

- Every user turn starts a transient `turn_group`; its assistant messages are
  `turn_draft` rows (main universe reply, party replies, universe reactions).
- Drafts store variants/selected index, ownership, target, reply-to IDs, anchor
  turn, position, stale/dirty flags, and auto-commit time.
- The client mirrors the server draft state; `GET /chats/{id}/groups` restores
  transient generation after navigation/reload.
- New generation, variant selection, and edits reset the group auto-commit
  timer. Timer expiry or a final commit writes selected variants to chatlog in
  one transaction (`storage.CommitTurnGroup`: inserts + reply-to resolution +
  draft/group deletion); a mid-commit failure leaves the group open, so a retry
  cannot duplicate replies.
- Starting a new user turn finalizes all pending groups first.
- History regeneration sends a turn ID, reopens that turn's group as drafts,
  marks dependent drafts stale, regenerates the target, and commits the group
  back at its original positions. A failure before a new variant lands re-arms
  the reopened group's autosave, so the previous reply is restored instead of
  staying a timer-less carousel.
- The UI exposes regeneration on the latest/tail group; the backend supports any
  supported assistant turn.
- History rows and the tail open a **turn inspector** child window
  (`?window=turn-detail&chat=<id>&turn=<id>`, or `&draft=<key>` for an open
  draft). It reads the turn fresh from `GET /chats/{id}/turns/{turnID}` and
  tabs Original, Compressed (when the compressor filled `compressed_text`),
  Summary, Thinking (stored provider reasoning), Prompt (generation metadata:
  prompt/completion tokens, time to generate + first-token latency, cache
  read/creation, model/connection, timestamps, job id, current/stale), and
  Payload (the exact provider body when opt-in debug capture stored it).
- Party members are chat rows `id=0` (user) / `>0` (NPC) with typed config.
  `party.settings.trigger_mode` is `normal` (default) or `sticky`. Normal ORs
  the concurrent triggers independently and has no onstage state: turn
  counter, probability, single-turn keyword, and toggled keyword all apply.
  Sticky makes `state.present` a scene variable: a keyword/toggle match brings
  an offstage member back onstage, turn-counter/probability fire only while
  onstage, and the user (panel button, shown only in sticky) or an `OFFSTAGE`
  reply takes the member offstage. `# Party`/G5 stay trigger-based and include
  enabled members in both modes.
- Both individual and grouped output are parsed from `<turn character="Name">`
  blocks (also accepts `speaker`/`name`/`who`, quoted or unquoted names, and
  provider-escaped tags). A single triggered member uses the single prompt,
  which also requests its own `<turn>` block; a free-text reply without a block
  is accepted as compatibility. An empty `<turn>` block, an empty reply, or an
  omitted grouped member produces no turn (and keeps the pending placeholder
  empty), so a silent member never becomes a blank history row. The top
  instruction is `party_generation.single`/`group`, replaced by
  `single_sticky`/`group_sticky` in sticky mode; `post_instruct` follows, and
  piggyback calls use `post_instruct_piggyback` instead. `OFFSTAGE` inside a
  block is processed in every mode, but only sticky selection reads
  `state.present`.
- Party placement is slot-based: main reply, one reserved slot per selected
  member in sort/roster order, then the universe reaction after every selected
  party slot. A grouped response written out of order cannot reorder the
  committed turns, and a failed/offstage member only leaves a gap, never pulls
  the universe reply forward.
- Party and universe generation are **two separate pipelines**; the
  authoritative block order, cache identity, and connection rules are in
  `docs/plans/party-generation.md` and `docs/plans/scrollcache-identity.md`.
  **Party generation** piggybacks the universe payload when the call runs on
  the universe connection identity (base URL + secret account + model) and
  `party_specialized.enabled` is false: `single|group` (or the sticky
  variant) → `[party_personality]`+`[party_example]` → triggered lore →
  cached scroll minus the last four continuous turns →
  `post_instruct_piggyback`. A different connection uses the short format
  automatically (party instructions → triggered lore → history bounded by the
  connection's `context_size` (MCW), or its `party_specialized` window when
  enabled → `post_instruct`) with its own identity cache.
  with its own identity cache. Enabling `party_specialized` on the universe
  connection is the deliberate cache-breaking choice.
- Party-authored history posts use the configurable
  `party_prefix`/`party_suffix` (default `### {{self}}` / empty, with
  `{{self}}` expanding to that post's owner); when both are empty the
  historical `Name: text` speaker tag is used.
- The shared party-settings form exposes the generation instruction sets
  (single/group/post, universe user/party wrappers, pacing, and final
  instructions) plus connection defaults; the short-format `party_specialized`
  window lives on the connection form, where enabling it is the deliberate
  cache-breaking choice.

## Universe response payloads

`chat/universe_prompt.go` builds every universe-facing prompt. The three
response modes are distinct and must not be described as one path:

- **`user`**: no separate universe reaction call. Committed party turns sit
  before the user turn, so the next payload contains the party turns followed
  by the user turn and the universe answers everyone at once.
  `universe_generation.party.post_instruct` is prepended to the normal user
  post-instruction block; **pacing is not inserted**. The user message is
  wrapped by `universe_generation.user.header/footer`, and
  `universe_generation.user.final_instruct` applies.
- **`grouped`**: one universe call answers the consolidated party turns. The
  party block is wrapped by `universe_generation.party.header/footer`, then
  `party.pacing` and `party.post_instruct` follow.
  `universe_generation.party.final_instruct` is **always** appended, with a
  party-specific summary format.
- **`individual`**: one universe call per party turn (rare). Same shape as
  grouped, with each party turn wrapped individually; pacing, post, and the
  party final instruction apply per call.
- **Short format** (a different universe party-response connection identity,
  or `party_specialized.enabled` on the shared connection) uses the resolved
  connection's `party_specialized` window (or its normal `context_size`);
  the wrapper, pacing, post, and final rules are unchanged.
- The optional universe party-response connection is resolved from the
  profile default (`user.config.universe_generation.party.connection_id`) with
  a per-universe row in `profile.db`; it is never stored in a universe card or
  the shipped defaults. A different connection identity automatically selects the
  specialized payload.
- Drafts stay transient: the main reply and party replies are injected
  explicitly until the next user prompt commits the group. Committed party
  turns are ordinary history in `user` mode.
- Card/scenario post instructions are omitted from separate party reactions
  (the volatile tail is rebuilt) and kept in the scene reply.

## Pull windows and virtual history

- Turns and images use cursor windows: `before` + `limit`, plus turn filters
  (`role`, `member`, `origin`, `q`). Responses carry `has_more` and
  `next_before`.
- The main chat pulls a fixed unfiltered newest window (`main_turns`); it never
  auto-loads older history into the live conversation.
- `state/store.ts` owns tail refresh, older-window merge, focus-window pull, and
  return-to-latest. Write/SSE refreshes are bounded to the tail.
- `components/ui/virtual-scroller.ts` is a Lit-native, PrimeVue-style scroller:
  `items`, `itemSize`, `numToleratedItems`, lazy loading, `scrollToIndex`,
  prepend anchoring, and measured variable heights via `ResizeObserver`.
- The reply surface shares one message shape: `components/chat/turn-view.ts`
  (+ `components/chat/turn-styles.ts`) renders a committed turn's header, optional
  thinking block, and inline-editable body. `chat-turn-row` wraps it with the
  history icon actions; `last-reply` wraps it with tail actions. Committed
  turns always render **before** drafts/pending, so a posted message never
  disappears while a refresh is in flight; only a draft for the *same* group
  (regeneration) hides its committed rows. Draft and pending boxes reuse the
  same `.turn` shell with a dashed accent, and the history panel shows a
  floating **↓ latest** button when the reader has scrolled away from the
  newest turn.
- Refresh ordering is part of the invariant: commit, reply/party/job done,
  edit, delete, move, and cross-window `TURN_UPDATE`/`DRAFT_COMMIT` all refresh
  turns **before** drafts, so the draft mirror cannot empty before the
  committed replacement is in the store. Images anchored to the reserved tail
  reply render after it inside the tail block, not above it.
- `components/chat/history-browser.ts` is the older/filtered overlay. It pulls
  independent windows (`older_turns`), filters by role/member/origin/text, and
  can jump to a turn in the main tail.
- Per-profile pull defaults live in `user.config.history` and are edited on
  Settings → History. Chat-level sparse overrides live in
  `universe_settings[history.settings]`; `SessionInfo.history`,
  `history_inherited`, and `history_overrides` expose the layers. The store and
  history browser use the effective chat config, and Chat Settings → History
  edits the sparse override through the shared `state/overrides.ts` controller
  (the Images panel uses the same one; each supplies a field accessor for its
  config shape and the patch types are derived from `Partial<Config>` in
  `api/types.ts`).
- Greetings are a transient one-draft turn group, not a synthetic history row.
  Empty chats seed a `greeting` group from the scenario first messages; selecting
  or editing updates that draft. Commit appends the selected greeting as a normal
  assistant turn with `origin=greeting` and clears the group. The first user
  prompt finalizes it through the normal group-commit path. Once committed, the
  greeting is a normal inline-editable turn. A scenario switch appends the new
  scenario's greeting at the tail of a non-empty chat (an empty chat reseeds the
  draft instead); a second switch before the user writes replaces that tail
  greeting rather than appending another. The greeting arrows rewrite only the
  newest committed greeting — never a normal reply.

## Full-text history search

- Chat schema v7 creates one external-content FTS5 index per chat DB
  (`chat_search`, `content='chatlog'`, `content_rowid='id'`, unicode61 with
  `remove_diacritics 2`, prefix 2/3). Insert/update/delete triggers are the only
  writers, so replies, edits, deletes, branch copies, and the migration rebuild
  stay in sync with no search-specific code in those paths.
- `storage.SearchChatTurns` queries one chat: FTS5 `MATCH` with `snippet()` and
  `bm25()` for ranked text, filters (role/member/origin/timestamp) applied
  before ranking, and an empty query listing recent turns. Snippets are returned
  as plain text plus rune-index highlight ranges; control-character markers never
  reach the UI.
- `chat.Manager.Search` fans out over up to 100 chat DBs (or one chat), merges
  by `bm25` (ties/newest for empty queries), enriches each hit with the chat
  name and speaker display name, and paginates the merged page. Bad FTS syntax
  becomes a validation error.
- `GET /search` accepts `q`, `scope=profile|chat`, `chat`, `role`, `member`,
  `origin`, `before`/`after` (unix seconds), `limit` (20 default, 100 max), and
  `offset`. It returns `{hits, chats_searched, truncated}`.
- UI: the history browser's existing search field runs the ranked query; an
  empty query keeps the turn browser, a query switches the same virtual scroller
  to ranked result snippets. A single **This chat / All chats** toggle defaults
  to this chat inside a session (all chats is the only option with no active
  chat), and role/member/origin filters apply to both modes. It opens from the
  chat explorer's **Search history** button, the landing/chat menus, and
  **Ctrl/Cmd+Shift+F**. Opening a same-chat hit clears the query and loads
  history centered on that turn; a cross-chat hit opens that chat and reopens the
  browser focused on the turn.
- In-chat quick search: `chat-search-panel` sits between the budget row and
  history and stays hidden until `/search` (or `/search text`). It searches only
  this chat, shows up to six hits in a short scroll window centered on the best
  match, and a hit closes the strip and centers the turn in the main history.

## Context visibility

- `GET /chats/{id}/context` returns the stitched payload plus `budget`
  (`BudgetReport`: mode/preset/compression, `mcw`, `scale`, `hard`
  instruct/current-turn/recent/lore, `lore_budget`, `lore_overage`,
  `at`, `targets` R/V/C/S, `used` V/C/S/appends/transient-lore, `summary_on`,
  and `warnings`), `max_window`, `rebuild_turns`, and `turns_since_rebuild`.
  Turn blocks in the middle bucket carry `compressed: true` when their text
  came from `chatlog.compressed_text`. The UI renders the report and never
  recomputes it.
- The budget resolves per pull with one max context window (MCW): chat
  `context.settings.max_tokens` → connection `ChatOptions.context_size` →
  48000. Hard requirements are subtracted first in priority order
  (INSTRUCT → CT → MRT → LB); the remainder (AT) is split by
  `user.scroll.budget` (Simple formula, Traditional preset, or Advanced
  shares). RBT is `chat override → scroll.budget.rebuild_turns → auto
  clamp(round(MCW/4000),4,32)`. The payload never exceeds MCW: when the hard
  blocks do not fit, non-`ignore_budget` lore is trimmed first, then up to
  half the recent rounds; only INSTRUCT+CT or untrimmable ignore-budget lore
  hard-fail. `AT = 0` warns (every turn rebuilds). See
  [scrollcache.md](scrollcache.md).
- INSTRUCT is all fixed prompt text (card/scenario/promptbook/party cast/
  post). CT is the **primary payload** for the call: the measured current turn/exchange
  (always present once the chat is running). The configured
  `current_turn_tokens`/percent is only a cache-build safety reserve used when
  the payload is built before it exists (chat start / lost cache). MRT is
  `recent_rounds` logical rounds (reduced by up to half under memory pressure),
  and LB is **actual** lore usage. LORE_BUDGET is
  only the trimming ceiling: underuse is not charged, and an allowed overage
  shrinks AT like any hard block. Baked references are resolved first in
  priority order and transient/probability references use the
  `lore_transient_percent` sub-cap while leaving the remainder of the total
  ceiling; `ignore_budget` entries are always kept. Living appends use a
  separate, always-finite `lore_append_tokens`/`lore_append_percent` budget
  bounded by the remaining total ceiling; `ignore_budget` references are
  inserted first, the rest fill the budget in priority order, and an over-cap
  reference is skipped for the turn (deferred) instead of forcing a rebuild.
  `lore_baked_tokens`/`lore_budget`/`lore_dropped`/`lore_warning` ride on the
  context payload. Lore entries may carry a `compressed` rendering previewed
  and accepted in the editor; matching still uses the original description.
- `PATCH /chats/{id}` stores the chat-level max-token/rebuild overrides as a
  sparse `context.settings` patch (`SessionInfo.context` exposes the raw
  values), and the same patch stores the chat-level compression override
  (`compressor.settings`; blank/inherit falls back to `user.config.compressor`
  and ultimately the budget level).
- Fetching the context is a normal Scroll pull: it can roll-append or trigger a
  rebuild exactly like the next reply would. The UI pulls on open, on generation
  completion, and after turn/settings mutations (debounced); it never polls, and
  it skips while a reply is streaming.
- `context-inspector` (chat-bar **Context** button, overlay, or `?window=context`)
  shows the segmented `budget-bar`, the rebuild countdown, compressed-turn and
  summary-head totals, and tabs: **Settings** (per-chat max context window,
  rebuild turns, and the chat-level compression override), **Static** (static
  + scroll), and **Volatile** (transient + volatile), with source chips and
  expandable block text. Instruction-grouping delimiters and
  lorebook references are identifiable by their `source`. The compact bar above
  the history panel is rendered by `chat-workspace` as its own row, not inside
  `chat-history`.
- The status bar shows a compact meter (`ctx 46% (18.4k/40k) · rb 3/16`,
  with `· ⚠` when the budget reports a warning) that opens the inspector.
  The history header renders the same D-080 segmented bar, and
  Settings → Scroll edits the budget with a live preview plus the open chat's
  authoritative report.

## Turn metadata

- Every committed turn and pending draft carries `meta`: `group_id`, `slot`,
  `phase`, `group_mode`, `owner_kind`, `owner_member`, `target_kind`,
  `target_member(s)`, `reply_to_turn_id(s)`, `reply_to_draft_keys`,
  `anchor_turn_id`, `source`, `system`, and an `extra` extension map.
- Current assignments:
  - user prompt → universe
  - main universe reply → user
  - party reply → universe
  - individual universe reaction → specific party member
  - grouped universe reaction → party group
  - greeting → user, injected/system
- Metadata is copied from committed history into reopened drafts and back into
  the new turns on group commit.
- Generated variants and committed turns also carry `prompt`: prompt /
  completion / total tokens, cache read/creation tokens, generated and
  finished timestamps (Unix ms), time-to-generate and first-token latency,
  model/connection id, and a `stale` flag. Provider usage is read from the
  final streaming or non-streaming `usage` object (OpenAI cached-token details,
  Anthropic `cache_read_input_tokens`/`cache_creation_input_tokens`, DeepSeek
  `prompt_cache_hit_tokens`/`prompt_cache_miss_tokens`); the local tokenizer
  fills missing counts and sets `source=estimate`. Streaming requests ask for
  `stream_options.include_usage`, which params/request_json can override.
- Staleness is context-aware: editing a turn marks its own and every later
  prompt stale; deleting and reordering mark the affected later prompts (or
  all prompts for a reorder) stale. Editing a draft variant marks its own and
  its sibling party/universe prompt variants stale. The turn inspector's
  **Prompt** tab renders the metadata, and history/tail headers show a
  `prompt stale` badge.
- Regeneration requires `source=llm`, a non-system owner, and a supported
  owner/target combination. Greeting/system messages are not regenerable.

## Images

- Image prompt-generation defaults (`textgen_pre`, `textgen_post`,
  `focus_instructions`, `prompt`, `negative`) live in
  `defaults/defines/instructions.json → user.image`; blank profile fields follow
  the shipped text. The focus map is also an image target connection field
  (`image_focus_instructions`), so a model can override individual reference
  strings; missing keys inherit the shipped map.
- Image targets are `image` connections, or `multimodal` with image capability.
- Prompt commands: `/image <prompt>` is the direct text→image path (no text
  model); `/img <focus|text>` is the two-step path. A focus term is
  `free|blank|env|user|npc|active` (long aliases `freefocus|environment|
  participant` plus legacy `target`, and `none` for `blank`); any other
  argument is the focus instruction itself. A term must be the whole argument.
  Bare `/img` uses the `free` focus. `/image raw` and `/image text` remain
  hidden direct aliases for old regex rules. `/img` is reserved for quick
  replies.
- `image_textgen` connections generate prompts for two-step providers.
- **Prompt-generation wrappers:** `image_textgen_pre` is the system instruction
  for the text model that *writes the image description*; `image_textgen_post`
  is the format tail after the focus slot. Both default to the shipped text in
  `defaults/defines/instructions.json user.image` (blank = inherit).
- **Focus slot:** the selected term’s `focus_instructions[term]` reference or
  the literal `/img` text is prefixed with `Image focus: ` and placed before
  `image_textgen_post`. The prefix is subject-neutral; `blank` injects no focus
  slot. There is no separate subject/custom-instruction field. The connection
  form exposes the map as one textarea per focus key with the shipped text as
  the placeholder.
- **Prompt template:** `image_prompt` wraps the generated description.
  `{{prompt}}` is replaced with it; a template without the macro is used as a
  prefix so the description is never dropped; an empty template passes it
  through. `image_negativeprompt` resolves `{{prompt}}` only when present and
  never absorbs the positive description.
- **Auth pre-flight:** a public image endpoint with no secret and an auth
  scheme other than `none` fails as `not_configured` before the provider call;
  a 401/403 from the provider is mapped to the same actionable message. Local,
  private, and `.local` endpoints may be unauthenticated.
- Settings precedence: built-in defaults → user config → **active scenario
  `image_style`** → target connection → chat patch. Style is scenario-scoped:
  switching or clearing the scenario switches or drops the bias. The
  connection-defaults layer follows the chat patch's effective
  `image_connection`, so switching the target switches its sizes and templates;
  an explicit patch field still wins.
- Chat patches are sparse: `clear: []` removes override keys so fields inherit
  again, and an explicit `image_connection: 0` means “none”. `image_inherited`
  exposes the pre-chat layer for per-field reset UI.
- Images are display-only rows interleaved with chatlog positions; they are
  never chatlog rows.
- **Anchoring:** an image belongs to the turn it illustrates. Manual and
  `/image` requests anchor to the latest assistant turn; a reply, party, or
  regex-command image is created with the producing draft key and
  `CommitTurnGroup` re-anchors it to the committed turn (the prompt anchor is
  only provisional). Swiping (`ReopenGroup`), deleting one turn, or deleting a
  range while keeping its image rows moves those images to the nearest
  surviving lower turn (no anchor when none remains), and a branch copy remaps
  both `anchor_turn_id` and the `variant_of` root to ids in the new chat
  (`variant_of = 0` when the source root was not copied).
- Image metadata is pulled with the same cursor model (`before`/`limit`) and
  capped per request.
- **Variants and retries:** `POST /chats/{id}/images/{imageID}/regenerate`
  copies the source row (prompt/negative/focus/anchor) with optional
  width/height/steps/CFG/seed overrides and queues a normal image job. The new
  row carries `variant_of` = the group's original id, so history renders one
  card per generation with arrows between variants; retry is the same call with
  no overrides. `steps`/`cfg`/`seed` on the row are generation inputs until the
  provider reports the result.
- **Prompt override:** an inspector prompt on a scene/auto image is stored as
  `prompt_override`; regeneration skips textgen and never overwrites it, while
  a plain retry regenerates the scene description.
- **Result decoding and fetching:** both `b64_json`/data URLs and fetched
  `url` results are sniffed (`http.DetectContentType`) and rejected unless the
  bytes are `image/*`, so the stored MIME/extension and served type always
  match. A result URL is fetched over http(s) only; it is refused when it
  resolves to loopback/private/link-local unless the provider endpoint itself
  is local, every redirect hop (at most 5) is re-checked, and the transport
  dials only the vetted resolved IP. `image.trust_proxy` (profile setting,
  default off) trusts the configured HTTP proxy as the egress boundary instead.
- **Negative template:** native multimodal generation renders
  `image_negativeprompt` against the prompt, so `{{prompt}}` expands there as
  it does on the two-step path.
- Image rows follow one profile-level density preference
  (`user.config.layout.images_collapsed`): collapsed cards show a thumbnail
  strip with a per-row expand. The media rail header carries explicit **expand
  all** and **collapse all** row buttons (each disabled when already applied),
  and keeps them plus the pop-out button when the rail itself is collapsed, so
  the global preference never needs the rail expanded first.

## Compression and summaries

- Browser worker is enabled by default and leader-elected via Web Locks; it
  writes `chatlog.compressed_text`. Shipped defaults live in
  `defaults/configs/app.json` under `app.compression` and are served by
  `GET /defaults`; `user.config.compressor` overlays them per profile. The
  default is the DistilRoBERTa base ONNX export (`Xenova/distilroberta-base`,
  q8 ~83 MB); DistilBERT (`Xenova/distilbert-base-uncased`) is the faster
  middle option. Base models
  are scored by token entropy of the vocabulary distribution; the
  TinyBERT/XLM-R options are LLMLingua-2 keep/drop classifiers.
  Quantization is a saved setting (`compressor.quantize`: `auto`, `q8`, `q4`,
  `q4f16`, `fp16`, `fp32`); the selector only offers the ONNX exports the
  chosen checkpoint actually ships, `auto` picks q8 for the Xenova/XLM-R
  exports and fp32 for TinyBERT, and changing model or dtype reloads the
  worker (the cache keys on both).
  Text is compressed in token windows: `compressor.chunkSize` is 128, 256, or
  512 tokens (default 256) and `compressor.chunkOverlap` is 0–30% (default 20).
  Overlap is model context only; a token is emitted at most once, so window
  boundaries never duplicate text.
  Model-load progress is reported in the status bar/settings; failures surface
  the underlying error and the settings provide **retry model load**. A worker
  module/runtime failure and a stalled init are handled instead of leaving the
  loop stuck. A failed load walks a session-only fallback ladder (configured
  checkpoint → DistilRoBERTa q8 → DistilBERT q8 → TinyBERT fp32), shown in the
  status bar and Settings → Compression; the saved `compressor.model` is never
  rewritten, and retry/save restarts from the configured checkpoint.
- Server worker (`server/src/compressor`) runs per profile: chat mutations and
  keepalives enqueue a chat, the worker scans oldest turns (skipping the newest
  `keepTurns`, short text, and already-compressed rows) and writes
  `compressed_text`. `provider=auto` probes the **Python companion**
  (`companion/compressor_server.py`, loopback `127.0.0.1:8099`) at `/health` and
  uses it when healthy, otherwise the built-in pure-Go extractive heuristic.
  A companion without `llmlingua` answers `/health` with 503, which counts as
  unhealthy (one log line, then the heuristic for the probe cache window)
  instead of sending every turn into a sidecar call that can only fail.
  Server settings live under `user.config.compressor.server` (`enabled`,
  `provider`, `endpoint`, `model`, `quantize`, `timeoutSecs`); the server stays
  CGo-free and never blocks the Scroll. `quantize` is `auto`, `int8`, or `fp16`
  and is forwarded to the sidecar with each request: `int8` uses PyTorch CPU
  dynamic quantization, `fp16` halves the weights and is meant for CUDA.
  Changing the model or quantization loads another cached sidecar instance.
  LLMLingua `compress_prompt` arguments are configurable too:
  `force_tokens` (default `["\n", "\"", "*", "!", "?", "I", "you", "he", "she",
  "they"]`) and `drop_consecutive` (default `true`), shipped in
  `defaults/configs/app.json` under `app.compression.server`. Settings →
  Compression edits them per profile (`user.config.compressor.server.forceTokens`/
  `dropConsecutive`); the service rebuilds the sidecar provider on the next
  scan, so saves apply without a restart, and every request carries both fields.
  The default sidecar model is
  `microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank`; XLM-R Large
  is the larger option.
- The companion is a separate pure-Python process (`llmlingua` +
  `onnxruntime`); run `python compressor_server.py --preload mbert` from
  `companion/`. Protocol: `GET /health`, `POST /compress {text, rate, model,
  quantize, force_tokens, drop_consecutive}` → `{text, model, quantize}`, and
  `POST /shutdown` (requires the `X-Shutdown-Token` header the server passes at
  launch). Models/aliases match the server-side UI ids; `quantize` is `auto`,
  `int8` (CPU dynamic quantization), or `fp16`.
- **Lifecycle:** the server generates a per-instance shutdown token, passes it
  with `--shutdown-token`, and on exit calls `POST /shutdown`, waits up to 5s,
  then kills the child. On Windows the child also joins a kill-on-close job
  object, so even a force-killed server cannot leave the companion running.
  An externally managed companion (no token) rejects `/shutdown` and is never
  stopped by the server.
- **Autolaunch:** `defaults/configs/app.json` `app.companion {autolaunch, listen,
  port, python, venv}` controls a Go supervisor (`server/src/companion`) that
  launches the script next to the exe (or the repo `companion/`) with
  `--host`/`--port`, probes `/health` every few seconds, restarts after an exit
  or a >15s unhealthy period, and pipes child stdout/stderr into the server log.
  Interpreter resolution is `app.companion.python`, then `app.companion.venv`,
  then `<companion>/.venv`, then `py -3.12/-3.11/-3.10` and `python3`/`python`
  on PATH; startup logs the script and the chosen interpreter (plus a note when
  it cannot import llmlingua). `autolaunch: false` is for an externally managed
  companion; the worker health probe still uses it when present.
- Both paths share `rate` / `keepTurns` / `minChars`; the browser and server
  model selects are separate lists because transformers.js and Python need
  different checkpoints.
- Summary head uses `chatlog.summary` (written by the seeded
  `preplan_summary` rule through `/lastreply`), falling back to compressed text
  and then the original turn when the summary is missing.
- The sidecar contract is `POST {text, rate, model} → {text}`; an error or
  empty response leaves the turn raw.

## Frontend state

- `state/store.ts` is the reactive singleton for active chat.
- `state/auth.ts` owns auth status/login/setup/logout.
- `state/reply-runtime.ts` owns the queue and the live/reattached reply handlers.
- `state/health-monitor.ts` polls keepalive/server/provider health.
- `state/navigation.ts` owns open/bootstrap/history.
- `state/history.ts` normalizes/saves per-profile pull settings.
- `state/compressor-runtime.ts` owns the compression worker/lock.
- `components/chat/chat-workspace.ts` owns the active-chat layout;
  `components/overlays/app-overlays.ts` composes modals.
- `components/settings/settings-account.ts` owns password/session controls.
- **Menus:** `components/menu/` is the shared menu subsystem:
  - `app-menu.ts` renders the data-driven menubar with nested dropdowns (hover
    intent + click, outside click, Escape/focus restore, viewport flipping,
    separators, disabled/danger items, custom content). Dropdown panels are
    `popover="manual"` elements shown in the browser **top layer** and placed
    with fixed viewport coordinates measured from their anchor, so an ancestor's
    `overflow: hidden` (the prompt bar inside the chat column) can never clip
    them and no sibling stacking context can paint over them; the panels keep
    the `align-right`/`up`/`submenu`/`flip-*` classes for semantics while
    `adjustPanels()` clamps them into the viewport. It is a WAI-ARIA
    menubar with a **roving tabindex** (one tab stop; ArrowLeft/Right and
    Home/End move between roots, ArrowDown/Up open a dropdown on its first/last
    item), Home/End inside panels, buffered **typeahead** per menu, `Tab`
    dismisses, panel items are `tabindex="-1"`, wrappers are `role="none"`, and
    focus-visible rings mark the active item. `label` names the menubar.
  - `types.ts` defines `MenuItem`/`MenuPath` and the typed `MenuCommand` union.
  - `commands.ts` maps commands to app events (`open-settings`, `open-library`,
    etc.) in one place.
  - `builders.ts` provides pure `generationMenuItems()`, `libraryMenuItems()`,
    and `settingsMenuItems(admin)` builders.
  Both `landing-menu` and `chat-menu` render `app-menu`. Landing exposes
  Generation first, then Universes, Promptbook, Characters, Lorebooks, Settings,
  and Search history; chat exposes Chat settings/Lorebooks/Party as buttons plus
  a Global dropdown (Generation first, the libraries, Settings, Debug, Compress).
  The chat header collapses those five buttons into a **More ▾** menu below
  1120px (CSS, so the same items/commands stay in the DOM and tests can drive
  them), keeping the toolbar on one line. The Generation entry is its own
  top-level item with its Connections / Global Queue / Images panes nested;
  Settings items are the shared `settings-tabs` catalog plus Users for admins,
  and no longer include Generation. Selecting a tab emits `open-settings { tab }`;
  the shell opens `settings-screen` at that tab (pane ids are deep links into the
  workspace). Compressor controls stay in chat Global as a custom item that does
  not close the menu.
- **Generation workspace:** the top-level Generation entry opens
  `settings-screen` directly on the workspace, which renders Connections, Global
  Queue, and Images as panes with a shared sub-navigation (Connections → Global
  Queue → Images) and a `providers → connections → queue → image defaults` flow
  hint; the header reads Generation instead of Settings and no Settings tab is
  highlighted. The panes keep their own components and layouts (Connections is
  master-detail and takes the full height); `settings-tabs.ts` exports
  `GENERATION_PANES` plus `generationPane(tab)`, which maps the pane ids
  (`connections`, `queue`, `images`, and the old `generation` = Global Queue)
  onto the workspace, so saved links and the connection guide keep working.
  All three panes are per-profile, so grouping adds no admin gate.
- **Responsive and installable UI (D-086):** one bundle with no separate
  mobile route set. `state/viewport.ts` is the single home for decisions JS
  shares with CSS: `isNarrowLayout()` (900px, the drawer breakpoint),
  `isCoarsePointer()`, and `enterSendsPrompt()` (Enter sends with a fine
  pointer; a touch keyboard gets a newline and the Send button submits).
  - `chat-workspace` turns the party/activity rails into overlay drawers below
    900px: a scrim, a per-drawer close button, swipe-toward-the-edge dismiss,
    and opening one closes the other; a narrow viewport starts with both closed
    (one-pane chat) and the prompt splitter/fixed height are dropped at 720px.
  - `prompt-bar` switches to a tools row over a full-width field with a 44px
    Send below 560px (safe-area padded); the desktop layout is unchanged.
  - `sharedStyles` adds a `pointer: coarse` block (34px controls, 16px fields
    so iOS does not zoom on focus, 18px checks, larger icon buttons). Form
    grids fold through `repeat(auto-fit, minmax(220px, 1fr))` (settings and chat
    panels) or the existing 640px rule (universe/character editors).
  - History rows compact below 640px, hide the timestamp, wrap the header, and
    keep the action cluster visible (touch has no hover); the budget bar keeps
    the bar plus one totals line; Settings tabs scroll horizontally with the
    close button pinned, and the Generation flow hint hides.
  - Install path: `app/public/manifest.json` (`display: standalone`,
    `start_url`/`scope` `/default/`) with `icon-192`, `icon-512`,
    `icon-maskable-512`, and `apple-touch-icon`; `app/index.html` links the
    manifest, theme color, apple install metadata, and `viewport-fit=cover`.
    The built files land in `webui/default/` next to the bundle.
- `components/overlays/overlay-types.ts` owns the app-shell overlay union;
  `components/library/library-types.ts` owns the UI-only `LibraryKind`.
- **Prompt commands:** `state/commands.ts` is the single registry. It exports
  `PROMPT_COMMANDS` (usage/insert/summary/examples for the popup and the `/`
  autocomplete) and `parseImageCommand` (used by `reply-runtime.submit`), so the
  help text cannot drift from behavior. `/image <prompt>` is direct;
  `/img <focus|text>` is the two-step path (focus
  `free|blank|env|user|npc|active`; any other text is the focus instruction;
  bare `/img` is `/img free`). `components/overlays/command-help.ts`
  renders the popup from the registry (prompt bar menu → **Commands…**), and the
  composer autocomplete lists commands beside quick replies.
- **Data-change bus (D-095):** `state/changes.ts` is the one editor/refresh
  channel. Writers call `publishChange(domain, detail?)` after a commit;
  `subscribeChange(domain | domains, handler, { remoteOnly })` refreshes any
  open surface. Domains: `promptbook`, `characters`, `universes`, `lorebook`,
  `state`, `chat-settings`, `connections`, `quick-replies`, `profile`. It emits
  locally, posts `DATA_CHANGED {domain, detail, source}` over the shared
  BroadcastChannel, and re-emits remote messages, so pop-out windows join
  automatically. `source` filters local echoes (`remoteOnly`) so a writer with
  unsaved edits never reloads itself. `app-shell` uses the bus for chat
  settings/turns/images, characters, and the no-connection hint; the
  promptbook, character, universe, lorebook, state, history/images panels,
  connection reactor, quick-reply cache, and profile cache subscribe.
- Accessibility: `prompt-dialog` is a real modal (`role="dialog"`,
  `aria-modal`, `aria-labelledby`, focus trap, Escape/Enter, opener focus
  restored); `app-overlays` closes the active overlay on Escape unless a child
  dialog already handled it; `app-menu` skips disabled entries when arrowing;
  `ui-tabs` has roving tabindex + arrow/Home/End navigation and
  `aria-controls` (`panel-prefix`) with `role="tabpanel"` panels where wired;
  below 900px the chat rails become drawers and settings forms collapse to one
  column at 780px.
- `components/ui/ui-tabs.ts` is the shared tab strip (chat settings, Settings,
  universe editor Form/JSON + General/Lorebook/Images/Characters, character
  editor tabs); its buttons are `type="button"`, so a strip embedded in a form
  never submits it.
- `components/ui/ui-picker.ts` is the shared dropdown select/chip input: optional
  search filter, optional lazy `virtual-scroller` rendering for long single
  lists, per-option image icon/badge/tooltip/actions, and an optional
  trigger-level action button. Modes come from `multiple` + `create`: single,
  editable single, multi, and tags. Emits `change`, `select-action`, and
  `option-action`. Used by the party persona picker, universe/card import, the
  activity connection selector, the lorebook attach-book picker, landing
  new-chat connection selector, tags, keywords, and filter multiselects.
- `components/ui/combobox.ts` is the shared query/navigation core for `ui-picker`:
  search filtering, first/last/move enabled index, open
  keys, and fixed anchored menu geometry (`measureComboboxMenu`,
  `sameMenuPosition`). Single and multi keep their own trigger/chip views and
  share the menu placement, so long lists and filter chips cannot be clipped by a panel.
- `components/ui/styles.ts` is the design-system layer. `sharedStyles` owns the
  dark-theme tokens (surface/border/text/accent/danger/success, spacing scale
  `--space-1..5`, radii, font sizes, control heights, focus ring) plus the base
  look and variants of native controls (`button` default/`primary`/`danger`/
  `ghost`, inputs, textareas, selects, checkboxes). Textareas grow to their
  content (`field-sizing: content`) up to `--textarea-max-h` (420px), then
  scroll; the prompt bar and inline editor opt back into fixed sizing because
  they own their height. `uiStyles` adds layout and
  field primitives (`.stack`, `.row`, `.grid-2/3`, `.field`, `.check-row`/
  `.check-grid`, `.section`/`.section-head`/`.section-body`, trigger `.group`,
  `.badge`, `.empty-state`, `.actions-bar`). `formStyles` (labelled controls,
  grids, fieldsets, status lines) and `libraryStyles` (master-detail libraries)
  remain the legacy shapes for screens not yet migrated. New UI composes the
  tokens/primitives instead of copying control CSS; features that share a
  composition (library shell, image gallery, lorebook entry editor, tabs,
  select, popover, party settings form) stay components. `ui-popover`
  (`components/ui/ui-popover.ts`) is the anchored dismissible panel: it renders a
  fixed-position panel (so columns and scrollers cannot clip it), clamps and
  flips against the viewport, focuses itself for Escape, and emits
  `popover-close` on outside pointerdown/Escape/`requestClose` while the owner
  keeps `open` and `anchor`. The party panel uses it for committed-turn text so
  the narrow rail never reflows; the UI kit demos it. `ui-help`
  (`components/ui/ui-help.ts`) is the one **label tooltip** (D-093): place it
  inside a native label (`<label>Context size <ui-help text="…"></ui-help>
  <input …></label>`); hovering the label caption or clicking it opens a
  top-layer, viewport-clamped panel that hides immediately on pointer leave
  (Escape/outside click close too) and renders no icon inline.
  Editors and settings use it instead of native `title` tooltips, so field help
  has one style and one home. `token-count` (`components/ui/token-count.ts`) is the
  one **editor token counter** (D-094): a debounced `<token-count .text>` or
  `.texts` sum backed by `POST /tokens`, which counts with an optional
  connection's tokenizer (default `cl100k_base`); `state/tokens.ts` resolves the
  active chat connection (else the last chat connection) and caches counts per
  connection + text. The lorebook entry editor, character Content tab, and state
  panel use it; the lorebook entries pane sums the book total. The lorebook entry editor is
  the reference layout: status row (transient/ignore budget; the entry-row
  switch is the enable gate) → entry
  text → trigger groups in engine priority order (turn cadence →
  keyword search → score match → probability) → placement/scope; score match
  holds the BM25 block, the RRF constant, and the reserved vector retrieval
  fields. Character Content reuses it per section and is the
  default editor tab for an existing character (General remains the tab for a
  new sheet, where the name lives); the sheet sets `hideHead` and lifts the
  trigger summary/transient badges into its own `.section-head` (right aligned),
  with the summary text shared through `state/lorebook-summary.ts`. The
  character library mirrors the universe
  split: `settings-characters` owns list/filter/import/actions while
  `<character-editor>` owns the sheet tabs, draft state, gallery, and save
  payload; `<universe-editor>` does the same for cards. The universe
  **Characters** tab reuses `<character-editor>` for `characters/<key>.json`
  authoring (new/edit/duplicate/delete on private universes, import always):
  the editor gets the card mapped into the sheet shape, `hideImages` (folder
  cards have no gallery), a `title` override (cards have no database id), and a
  `footerHint` pointing at the list actions. `?window=ui-kit`
  renders the living reference (tokens, buttons, fields, checks, badges,
  trigger groups, tabs, and a sample message row); Settings → Debug exposes an
  **open UI kit** action.
- `components/ui/virtual-list.ts` owns fixed-height list presentation: row
  templates are stamped inside its shadow root, so the owning screen's CSS
  cannot reach them. Rows must use `.row`/`.row-main`/`.row-name`/`.row-meta`/
  `.badge` and plain `<button>` actions (styled by the list); the libraries,
  lorebook lists, and character picker follow that contract.
- `components/chat/party-settings-form.ts` (`<party-settings-form>`) is the one
  party-settings editor: it takes a `PartySettingsDraft` + effective settings +
  connections and emits `draft-change`/`save`/`cancel`/`reload-connections`.
  Sections are **General** (enabled, display, sort), **Party generation**
  (connection, method, chain limit, collapsed instruction sets), and
  **Universe generation** (connection, method, pacing,
  collapsed instruction sets). Each generation group has ONE connection: a
  party response exists either single or grouped, so the editor writes the same
  id to `party_response_connection` and `party_generation_connection` and keeps
  `group_connection: "party"`. Both the chat party panel (`mode="chat"`, save/
  cancel + reload) and Settings → Profile (`mode="profile"`, profile defaults,
  no dead save buttons) render it, so options cannot drift. `state/party.ts`
  owns the pure half: `triggerDraft`/`triggerConfig` (concurrent trigger set +
  unknown-key preservation), `triggerSummary`, and
  `settingsDraft`/`chatPartyPatch`/`profilePartyPatch` (profile connection
  defaults ride `user.config.connections`).
- `components/chat/character-picker.ts` owns the party Create/Import picker
  (profile NPCs + quick create + universe-card import); `party-manager.ts`
  renders it as the `Create / Import` tab.
- `settings-profile.ts` (Settings → Profile) is grouped by ownership with inline
  help (D-066): **Identity** (name/note), **New chats: cast and promptbook**
  (default characters and attachments seeded at creation), **Prompt grouping**
  (the four delimiter pairs, stored as profile overrides of
  `defaults/defines/formatting.json`), **Party and connection defaults** (the
  shared `party-settings-form` in `mode="profile"` plus the shipped-base
  preview), a read-only **Scroll and cache** summary of the effective values
  (the editor stays on Settings → Scroll; unset/0 means inherit), and
  **Account and sessions** (`settings-account`). One sticky save writes name,
  note, defaults, grouping, party, and connection keys through the serialized
  `PATCH /user` queue, so other screens/tabs cannot drop a domain.
- `settings-connections.ts` keeps selection/loading/persistence; nav + secret
  form come from `components/settings/connection-editor-views.ts`, and the
  provider-endpoint/connection-profile forms from
  `components/settings/connection-form-views.ts`, over host interfaces
  (`ConnectionEditorHost`/`ConnectionFormHost`).
- **UI component library and theming** are documented in
  [ui-components.md](ui-components.md) and [theming.md](theming.md); read them
  before adding UI. Reuse the shared controls instead of hand-rolling: `ui-tabs`
  for view switching, `ui-stepper` for ordered multi-page creation, `ui-dialog`
  for the one modal shell, `prompt-dialog` for confirm/prompt/info,
  `ui-popover`/`ui-help` for anchored content/tooltips,
  `ui-picker`/`pick-panel` for listbox/dataview behavior,
  `library-shell` for master-detail, `override-views` for sparse settings
  fields, and native fieldsets + `uiStyles` for sections. `sharedStyles` owns
  the token fallbacks, `state/ui.ts` writes document-level `--ui-*` overrides,
  and `?window=ui-kit` is the living reference.
- `components/library/library-shell.ts` (`<library-shell>`) owns the master-detail DOM
  for the three libraries: search + create head, `filters`/`list`/
  `detail-actions`/`detail` slots, and the count line. It emits
  `library-search`/`library-create`; promptbook, characters, and universes keep
  their own data, filtering, and editor and pass only props/slots. Its detail
  heading prop is **`heading`** (not `title`), so the host element never gets a
  native whole-panel tooltip. The dead
  `_ok` status state was removed with it.
- Guided drafts are **scope-based**. `POST /guided/card` accepts
  `kind=universe|character|scenario|greeting` and a read-only
  `POST /guided/preview` builds the same messages and counts them with the
  selected connection's tokenizer. Universe, scenario, and greeting use
  profile-editable templates from `defaults/defines/guided_<scope>.txt`
  (`{{NAME}}`, `{{IF FLAG:...}}`, and one `{{IF UR:...}}` user-message marker;
  the schema is injected as `{{*_schema}}`). Single-pass rendering leaves
  runtime macros (`{{user}}`, `{{self}}`, `{{party}}`, ...) untouched in
  reference prose; other unresolved tags fail validation. `GET /guided` returns
  the effective template/schema per scope plus the variable/flag/macro catalog;
  `PUT /guided/{kind}` saves the profile copy and `DELETE` restores the seeded
  copy. Settings → Profile → Guided generation owns the editor
  (`<settings-guided>` + `<guided-help>`), and the wizard can override a
  template for one run. Character keeps the original System/Schema/User shape.
  `<guided-card-form>` is the one-shot character draft (the shared
  `guided-universe-step` is the universe shell wizard's first page);
  `<guided-scenario-form>` is the standalone **G.Add** two-step flow
  (Scenario → optional Greetings → Add); `<guided-greeting-form>` is the
  greeting set for one scenario. The multi-page universe wizard
  (`<guided-wizard>`) and two-step G.Add share the step bodies
  (`guided-universe-step`/`guided-scenario-step`/`guided-greeting-step`) and
  use `ui-stepper`; a scenario request carries the current card
  (`ScenarioUniverse`), optional `lore`/`characters`, sampled full `examples`,
  and validation-only `taken_names`. The scenario scope is greeting-free: any
  `first_messages` the model returns are dropped, and the greeting scope is
  the only producer. Both the scenario and greeting steps can be skipped
  (empty arrays are valid). Generation uses the selected connection's own
  `params.chat` options through `api.ChatOptionsFromParams` (cap, sampling,
  timeout, stream, request overrides); there is no guided-specific reserve or
  sampling override. `POST /guided/preview` returns the same `context_size` and
  `output_cap` so the browser's fit guard uses the connection's numbers.
  `guided.ParseScenario` expands `<<<` text blocks through `jsonc.Expand`;
  `guided.ParseGreetings` accepts `first_messages`, `greetings`, or a bare
  array. Outside clicks are ignored so an accidental backdrop click cannot
  discard work; explicit X/Cancel controls close dialogs.
- `state/overrides.ts` is the one sparse chat-override controller: immutable
  (`withValue`/`withReset`), it tracks draft/inherited/stored-overrides/
  pending-patch/clear and produces the save payload (`payload()`,
  `resetAllPayload()`). History and images panels hold it in one reactive
  property and supply only a field accessor (flat history + normalization;
  image keys flattened out of `auto`). `state/search.ts` (`matchesSearch`) and
  `state/forms.ts` (`formValue`) are the shared list matcher and form reader
  used by every library/list/editor screen.
- Chat Settings tabs: General, Images, History. Starred lore entries live in
  their own overlay (`chat-starred-panel`) opened from the **Starred** button
  beneath the prompt bar menu button (both sit left of the composer); the
  overlay has its own header/close and a backdrop click dismisses it, and
  **open in window** renders the same `chat-starred-panel` standalone at
  `?window=chat-starred&chat=<id>`. The chat lorebook editor header can
  star/unstar the selected entry.
- Missing-connection guidance: `connection-guide` is an app-shell overlay with
  `need` (`chat`|`image`) and `reason` (`missing`|`unselected`). It opens from
  the reply/image send pre-check, the new-chat form, and the chat-connection
  selector, and hands off to Settings → Connections or Chat Settings
  (`.initialTab`). Capability filtering lives in `state/connections.ts`
  (multimodal counts as chat and, when flagged, image).
- Child windows include Debug (`?window=debug`), chat lorebooks
  (`?window=chat-lorebook&chat=<id>`), global lorebooks (`?window=global-lorebook`),
  and starred lore (`?window=chat-starred&chat=<id>`). Settings deep links:
  `?window=settings&tab=<tab>`. Popouts close their in-app overlay.

## Config and defaults

- Bootstrap flags/env: listen/port, data dir, universe root, webui root, defaults
  directory (`-defaults`, default `<exe dir>/defaults`).
- Shipped tree (`defaults/`), split by intent:
  - `defines/` — default inserts. `instructions.json` holds the party/universe
    generation prompts, pacing, image textgen templates, and the guided output
    schemas (`user.guided`); `guided_universe.txt`/`guided_scenario.txt`/
    `guided_greeting.txt` hold the scope templates (`{{NAME}}`,
    `{{IF FLAG:...}}`, one `{{IF UR:...}}`); `formatting.json` holds the
    instruction-grouping delimiters and the party message wrap. The server
    pastes these into prompts; changing one changes model behavior, not server
    behavior.
  - `configs/` — active settings. `app.json` (listen/port, companion,
    compression) and `scroll.json` (grouping, cache lifecycle, budget).
  - `universe/` and `character/` — scanned template assets, unchanged rules.
  - `defaults.Load` accepts the directory: it deep-merges `defines/*.json`
    then `configs/*.json` (alphabetical inside each) and maps
    `guided_<scope>.txt` by filename into `user.guided.<scope>.template`, so
    the lifetime of a value is a folder, not a loader branch. A single JSONC
    file is still accepted for fixtures/tests.
- Global auth/system config lives in `App_Core.system_config`; per-profile
  settings live in `users/<id>/profile.db` (`user.config`).
- Per-chat overrides live in `universe_settings`; the key names and the sparse
  override merge (`patch` + `clear` + typed key whitelist) are owned by
  `server/src/chatsettings` so chat (writer) and scroll (reader) share one
  contract.
- Party, image, history, and state overrides all use the same sparse rules: a
  later PATCH keeps earlier fields, `clear` returns a key to the inherited
  value, and unknown keys are 400s.

## Security

- Secrets are AES-256-GCM at rest; plaintext never leaves the server.
- API rows reference secrets by name; deletion is blocked while referenced.
- Remote exposure is expected through a tunnel/VPN; localhost is the default.
- Path resolution must stay under the data directory for served assets.
