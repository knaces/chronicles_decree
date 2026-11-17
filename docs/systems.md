# Systems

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

- Global `App_Core.db`: accounts, sessions, invitations, system config.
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
- Global `templates/universe` is read-only; each profile can add private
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

## Universes and characters

- Global `templates/universe/<Name>/universe.json` cards are read-only.
- Each profile has `users/<id>/universes/`; private cards override templates with
  the same name.
- `universe.Manager` loads both roots, writes/deletes only the private root, and
  reports `source: user|template` in list responses.
- A card holds instructions, post-instructions, scenarios, an embedded
  lorebook map, and the folder's static character cards. Instruction sets carry
  `default_toggle` (starting state) and `required` (always on; per-chat toggles
  cannot disable it).
- Character sheets are per-profile (`profile.db.character`); party membership is
  per-chat. Each sheet is a **specialized lorebook**: metadata (`name`, `note`,
  `persona`, `tags`), a required `description` (plain text synthesized as a
  static entry, default `on_turn_count: 1` / every turn), a required `notes`
  (plain text synthesized as a transient entry, default fuzzy display-name
  keyword), and an optional `entries` map of full lorebook specs. The two
  triggers are editable. Description/notes/entries are inserted through the same
  G5 reference pipeline as lorebooks; the normal `# Party` block is a names-only
  cast list, while party reaction prompts still use the full descriptions.
  Universe `characters/` cards are predefined party members (static assets,
  imported or reset into the profile library and tracked by
  `(source, source_key)`); they are never references, and per-chat edits live in
  the user/chat database.

## Sharing

- Promptbooks are private to a profile.
- Two layers: versioned JSON bundles (`/export`, `/import`) are the primary
  single-file path (no assets), and optional tar.zst folder archives
  (`/export/bundle`, `/import/bundle`) carry a universe's characters/assets or a
  character's reserved images. `data/shared/` holds files/notes for
  cross-profile exchange (`.json`/`.md`/`.txt`/`.zst`).
- Both layers use `skip|overwrite|copy`; copy allocates the next identity slot
  for universes/characters and suffixes promptbook/lorebook names.
- Bundles never include secrets or connection credentials. Chat sharing is
  bundle-dependent and deferred.
- See [sharing.md](sharing.md).

## Chat branches

- Every chat has a name (`chat.name`, defaulting to the scenario, else the
  universe) plus optional `branch_of`/`branch_turn` provenance.
- `POST /chats/{id}/branch {turn_id, name}` copies the story through one
  committed turn into a new chat: settings (minus pending reactions), turns with
  fresh ids and remapped metadata, party roster, chat lorebook, state notes, and
  images anchored at/before the turn. The source chat is untouched.
- Branching is internal only; it does not use the sharing bundle layer.

## Prompt assembly

The Scroll is the context engine. Block order is cache-critical and is owned
by one ordered contributor list (`server/src/scroll/contributors.go`); the list
is never sorted at runtime and `scroll_test.go` pins the exact block order.

1. **Static:** card instructions → profile/chat promptbook supplements → scenario instruction → chat
   defines → party cast (names only) → baked lorebook references (G1/G2/G4 plus
   G5 character description/entries) → static state notes.
2. **Scroll:** summary head → compressed middle → verbatim base → living
   lorebook appends → new turns.
3. **Transient:** transient/probability references (including G5 character notes),
   then transient state notes.
4. **Volatile:** volatile state notes → latest four turns → post instructions.

Static content is not rebuilt every turn. Chat mutations notify the Scroll;
lorebook edits append updated directives instead of forcing a rebuild unless a
baked entry is disabled/deleted. State-note edits re-render in place
(`ChangeState`); only a static-placement note edit rebuilds.

## Chat state notes

`chatsettings.StateEntry` is the generic named-note shape: `name`, `note` (meta
only), `text`, `section` (`volatile` default, or `static`/`transient`), `order`,
`enabled`. Notes live in `universe_settings[state.entries]`, render in
`(order, name)` order as one `# State` block per placement, and share the chat
setting keys/merge rules with every other per-chat override. The manual editor
is Chat Settings → State. Future trackers (dice, inventory, goals, scene) reuse
these entries instead of adding another prompt path.

## Lorebooks

- `lorebooks` is a pure engine: enabled → scope/window → turn type/cadence →
  keyword/BM25 → probability, with recursion and cycle guards.
- `lorebookmgr` exposes three public scopes: user books, universe card maps,
  and chat books.
- `ResolveChat` merges chat → universe → attached user books. Anchors are
  `[G#,R#]` (`G1` chat, `G2` universe, `G4` user; `G3` reserved).
- Static entries bake into the static block; new/transient/probability entries
  render in the scroll/transient blocks.
- Routes are split by job: `/lorebooks` lists (bulk pulls with
  `return`/`scope`/`lorebook`/`q`/`chat` filters), `/lorebook` manages one whole
  book, `/lorebook/entry` manages one entry (`?entry=` required). A stray
  `entry` argument on the other routes is a 400, not a silent mode switch.

## Providers and local endpoints

- Provider keys/protocols are strict: `openai` (OpenAI-compatible) and
  `koboldcpp` (native KoboldCpp). Unknown protocols are rejected.
- An **API row** is a provider account connection:
  - human `name` (OpenAI, OpenRouter, Local Kobold)
  - protocol
  - endpoint policy
  - auth, headers, concurrency
- A **connection row** is a configuration profile:
  - model
  - tokenizer
  - generation/chat options
  - provider-specific generation config
  - connection-level headers/concurrency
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
- Model discovery uses the API endpoint and is exposed per API and per saved
  connection. Model selection remains on the connection profile.

## Replies, jobs, and pools

- `POST /chats/{id}/reply` and `/regenerate` submit an in-memory job.
- Jobs are queued globally/per-chat with per-API/connection concurrency caps,
  target locks, and adaptive pools.
- Job kinds map to runners (`chat/jobs.go`): `reply`, `regenerate`,
  `regenerate_draft`, `image`. A runner carries optional terminal hooks
  (cancel/error) so kind-specific state (image rows) updates without switch
  cases in the scheduler. TTS/ASR are expected to register runners.
- A pool tracks memory, cooldown, success streaks, and network failures; 429/503
  reduce concurrency, success increments after a timer.
- Transport is provider-dispatched: OpenAI-compatible chat completions or
  native KoboldCpp generation, using the resolved endpoint, auth scheme,
  params, and request JSON.
- SSE events (`queued`, `start`, `reasoning`, `delta`, `done`, party events,
  `snapshot`, `throttled`, `cancelled`, `error`, `job_done`) are replayable per
  chat/job. `reasoning`/`party_reasoning` carry provider "thinking": it streams
  separately, never enters the visible text or prompt history, and the selected
  variant's reasoning is stored in `TurnMeta.extra.reasoning` on commit.
- `<preplan>` blocks are extracted into summaries and stripped from visible
  output.
- The newest assistant group is the **tail**: swipe regeneration only applies
  to it (`RegenerateTurn` rejects other turns and excludes the swiped reply
  from the prompt), while `POST /chats/{id}/continue` appends a brand-new
  message after it with the current replies kept in context (party phases
  run like a normal reply, no user turn is appended).
- Chat text renders through the client formatter (`state/rich-text.ts`):
  HTML comments are stripped, and headings, code fences, pipe tables, quotes,
  flat lists, emphasis, and dialogue/action colors are rendered as escaped
  Lit templates (never raw HTML).

## Media assets

`server/src/media` owns generated files under the data root:
`<kind>/<chatID>/<name><ext>` (images today, audio later), MIME→extension
mapping, chat-folder deletion, and the containment guard that refuses paths
escaping the data directory. `chat` writes image bytes through it, serves
through it, and deletes chat assets through it.

## Turn groups, drafts, and party

- Every user turn starts a transient `turn_group`; its assistant messages are
  `turn_draft` rows (main universe reply, party replies, universe reactions).
- Drafts store variants/selected index, ownership, target, reply-to IDs, anchor
  turn, position, stale/dirty flags, and auto-commit time.
- The client mirrors the server draft state; `GET /chats/{id}/groups` restores
  transient generation after navigation/reload.
- New generation, variant selection, and edits reset the group auto-commit
  timer. Timer expiry or a final commit writes selected variants to chatlog.
- Starting a new user turn finalizes all pending groups first.
- History regeneration sends a turn ID, reopens that turn's group as drafts,
  marks dependent drafts stale, regenerates the target, and commits the group
  back at its original positions.
- The UI exposes regeneration on the latest/tail group; the backend supports any
  supported assistant turn.
- Party members are chat rows `id=0` (user) / `>0` (NPC) with typed config.
- Replies may be individual or grouped; grouped output is parsed from
  `<turn character="Name">` blocks. `OFFSTAGE` hides a member.
- Party prompt text comes from `templates/defaults.json` plus profile/chat
  appends only. Universe and character cards never contribute party prompts.

## Universe response payloads

`chat/universe_prompt.go` builds every universe-facing prompt. The cached
prefix (static + scroll minus the last four turns + lore appends/transient
references) is identical across the variants, so KV-cache reuse survives.

- **Scene reply (user)**: cached prefix → volatile state notes → character
  info (active party) → last four turns → `universe_user_response_pre` →
  deferred party notice (only when the previous group has party turns) →
  card/scenario post instructions → `universe_user_response_post`.
- **Party reaction, default**: cached prefix → state notes → character info
  (reacting members) → last four turns → injected main reply draft →
  `universe_{singleparty|groupparty}_response_pre` → injected party reply
  drafts → party pacing line → `universe_{...}_response_post` (user role).
- **Party reaction, specialized** (`universe_party_response_method.specialized`):
  pre → character info → state notes → triggered lore + history trimmed
  newest-first to `max_history_context` tokens → main reply draft → party
  replies → pacing → post.
- Pacing is a permission selected from
  `defaults.json[user.universe_response_party_pacing]`; overrides carry the
  index only. It applies to party reactions, never the user scene reply.
- Drafts stay transient: the main reply and party replies are injected
  explicitly until the next user prompt commits the group. Committed party
  turns are noticed (not re-injected) by the deferred notice.
- Card/scenario post instructions are omitted from party reactions (the
  volatile tail is rebuilt) and kept in the scene reply.

## Pull windows and virtual history

- Turns and images use cursor windows: `before` + `limit`, plus turn filters
  (`role`, `member`, `origin`, `q`). Responses carry `has_more` and
  `next_before`.
- The main chat pulls a fixed unfiltered newest window (`main_turns`); it never
  auto-loads older history into the live conversation.
- `state/store.ts` owns tail refresh, older-window merge, focus-window pull, and
  return-to-latest. Write/SSE refreshes are bounded to the tail.
- `components/virtual-scroller.ts` is a Lit-native, PrimeVue-style scroller:
  `items`, `itemSize`, `numToleratedItems`, lazy loading, `scrollToIndex`,
  prepend anchoring, and measured variable heights via `ResizeObserver`.
- `components/history-browser.ts` is the older/filtered overlay. It pulls
  independent windows (`older_turns`), filters by role/member/origin/text, and
  can jump to a turn in the main tail.
- Per-profile pull defaults live in `user.config.history` and are edited on
  Settings → History. Chat-level sparse overrides live in
  `universe_settings[history.settings]`; `SessionInfo.history`,
  `history_inherited`, and `history_overrides` expose the layers. The store and
  history browser use the effective chat config, and Chat Settings → History
  edits the sparse override.
- Greetings are a transient one-draft turn group, not a synthetic history row.
  Empty chats seed a `greeting` group from the scenario first messages; selecting
  or editing updates that draft. Commit appends the selected greeting as a normal
  assistant turn with `origin=greeting` and clears the group. The first user
  prompt finalizes it through the normal group-commit path. Once committed, the
  greeting is a normal inline-editable turn.

## Context visibility

- `GET /chats/{id}/context` returns the stitched payload plus the window
  budget: `max_window`, `rebuild_turns`, and `turns_since_rebuild`. Turn blocks
  in the middle buffer carry `compressed: true` when their text came from
  `chatlog.compressed_text`.
- Fetching the context is a normal Scroll pull: it can roll-append or trigger a
  rebuild exactly like the next reply would. The UI pulls on open, on generation
  completion, and after turn/settings mutations (debounced); it never polls, and
  it skips while a reply is streaming.
- `context-inspector` (overlay or `?window=context`) shows a used/max bar, the
  rebuild countdown, compressed-turn and summary-head totals, and one group per
  section (static → scroll → transient → volatile) with source chips and
  expandable block text. State notes and lorebook references are identifiable by
  their `source`.
- The status bar shows a compact meter (`ctx 46% (18.4k/40k) · rb 3/16`) that
  opens the inspector; the chat menu Global dropdown has a "Context window" item.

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
- Regeneration requires `source=llm`, a non-system owner, and a supported
  owner/target combination. Greeting/system messages are not regenerable.

## Images

- Image targets are `image` connections, or `multimodal` with image capability.
- `image_textgen` connections generate prompts for two-step providers.
- Settings precedence: built-in defaults → user config → **active scenario
  `image_style`** → target connection → chat patch. Style is scenario-scoped:
  switching or clearing the scenario switches or drops the bias.
- Chat patches are sparse: `clear: []` removes override keys so fields inherit
  again, and an explicit `image_connection: 0` means “none”. `image_inherited`
  exposes the pre-chat layer for per-field reset UI.
- Images are display-only rows interleaved with chatlog positions; they are
  never chatlog rows.
- Image metadata is pulled with the same cursor model (`before`/`limit`) and
  capped per request.

## Compression and summaries

- Browser worker (LLMLingua-2) is the primary compressor; it writes
  `chatlog.compressed_text`.
- Server compressor is a no-op stub.
- Summary head uses `chatlog.summary` from `<preplan>` extraction.
- Compression is opt-in and leader-elected via Web Locks.

## Frontend state

- `state/store.ts` is the reactive singleton for active chat.
- `state/auth.ts` owns auth status/login/setup/logout.
- `state/reply-runtime.ts` owns the queue and the live/reattached reply handlers.
- `state/health-monitor.ts` polls keepalive/server/provider health.
- `state/navigation.ts` owns open/bootstrap/history.
- `state/history.ts` normalizes/saves per-profile pull settings.
- `state/compressor-runtime.ts` owns the compression worker/lock.
- `components/chat-workspace.ts` owns the active-chat layout;
  `components/app-overlays.ts` composes modals.
- `components/settings-account.ts` owns password/session controls.
- **Menus:** `components/menu/` is the shared menu subsystem:
  - `app-menu.ts` renders the data-driven menubar with nested dropdowns (hover
    intent + click, outside click, Escape/focus restore, arrow keys, viewport
    flipping, separators, disabled/danger items, custom content).
  - `types.ts` defines `MenuItem`/`MenuPath` and the typed `MenuCommand` union.
  - `commands.ts` maps commands to app events (`open-settings`, `open-library`,
    etc.) in one place.
  - `builders.ts` provides pure `libraryMenuItems()` and
    `settingsMenuItems(admin)` builders.
  Both `landing-menu` and `chat-menu` render `app-menu`. Landing exposes
  Universes, Promptbook, Characters, Lorebooks, and a Settings dropdown; chat
  exposes Chat settings/Lorebooks/Party as buttons plus a Global dropdown.
  Settings items include the shared `settings-tabs` catalog plus Users for
  admins. Selecting a tab emits `open-settings { tab }`; the shell opens
  `settings-screen` at that tab. Compressor controls stay in chat Global as a
  custom item that does not close the menu.
- `components/overlay-types.ts` owns the app-shell overlay union;
  `components/library-types.ts` owns the UI-only `LibraryKind`.
- Cross-window sync uses BroadcastChannel; child windows are the same bundle
  with `?window=`. `CHAT_SETTINGS_CHANGED` tells the master to refresh cached
  chat info and the effective pull windows after a child edits settings,
  image/history overrides, or lorebook attachments.
- `components/ui-tabs.ts` is the shared tab strip (chat settings, Settings).
- `components/styles.ts` exports `sharedStyles`, `formStyles` (labelled
  controls, grids, fieldsets, status lines), and `libraryStyles` (master-detail
  libraries) so screens stop copying form CSS.
- Chat Settings tabs: General, Images, History, **State** (`chat-state-panel`).
- Missing-connection guidance: `connection-guide` is an app-shell overlay with
  `need` (`chat`|`image`) and `reason` (`missing`|`unselected`). It opens from
  the reply/image send pre-check, the new-chat form, and the chat-connection
  selector, and hands off to Settings → Connections or Chat Settings
  (`.initialTab`). Capability filtering lives in `state/connections.ts`
  (multimodal counts as chat and, when flagged, image).
- Child windows include Debug (`?window=debug`), chat lorebooks
  (`?window=chat-lorebook&chat=<id>`), and global lorebooks
  (`?window=global-lorebook`). Settings deep links: `?window=settings&tab=<tab>`.
  Popouts close their in-app overlay.

## Config and defaults

- Bootstrap flags/env: listen/port, data dir, universe root, webui root, defaults
  path.
- `templates/defaults.json` supplies base prompts and app bootstrap values.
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
