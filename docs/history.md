# History

Phase-level log of milestones and decisions. Add an entry at the end of each
phase; do not log every commit here.
## 2026-11-16 - Connections polish, reasoning bounds, delimiter copy fix

**Scope**
- Connections form: endpoint mode moved next to the base URL; the base URL
  renders only for `api` mode, and endpoint details (scheme/port/host/client)
  only for the other modes. Row delete is a red `×`; legacy double-encoded
  strings on the screen were replaced with ASCII.
- Chat options: `reasoning_effort` accepts
  `none|minimal|low|medium|high|xhigh|max`; added `reasoning_min_tokens` /
  `reasoning_max_tokens` (non-negative, min <= max) as structured numeric
  inputs and top-level request fields.
- `universe.Copy` now expands `<<< ... >>>` before decoding the folder card;
  regression test covers a `<<<<tag>` block with quotes and comment-like text.
- The LIES template's multi-line scenario instruction was converted from a
  quoted string to a `<<<` block. The reported `{` error was a stale
  `builds/templates` copy; the build scripts refresh it.

**Decisions**
- Reasoning token bounds are top-level extension fields; `request_json` stays
  the escape hatch for provider-specific nested shapes.
- The delete control uses a red `×` (no text label).

**Verification**
- Go tests, webui tests/tsc, and `scripts/check.ps1`; the LIES card parses after
  a rebuild (10 instruction sets).

## 2026-11-16 - Linux build and deployment packaging

**Scope**
- `scripts/build.sh` gained `--target`, `--version`, `--tar`, `--debug`, static
  `CGO_ENABLED=0` builds, version stamping, and `chronicles-dbtool`; the shell
  scripts are executable in git.
- `scripts/build.ps1` gained `-Target`, `-Version`, `-Tar`, `-KeepSymbols` for
  cross-building Linux packages from Windows.
- `packaging/`: systemd unit, install/uninstall scripts, and a deployment README.
  Both build scripts package `builds/<target>/` (binary, dbtool, templates,
  webui, packaging, VERSION) and can write a tarball.
- `main.go` accepts `CHRONICLES_DATA`/`CHRONICLES_LISTEN`/`CHRONICLES_PORT`/
  `CHRONICLES_WEBUI_ROOT`/`CHRONICLES_UNIVERSE_ROOT`/`CHRONICLES_DEFAULTS` as
  flag defaults (flags still win).
- CI `package` job (version tag or manual dispatch) builds linux-amd64/arm64
  tarballs and smoke-tests `/healthz` on the runner.
- `scripts/backup.sh` prefers a packaged `chronicles-dbtool`.
- New `docs/deploy.md`; AGENTS/readme updated.

**Decisions**
- Install to `/opt/chronicles-decree`, data in `/var/lib/chronicles-decree`,
  dedicated `chronicles` user, hardened systemd unit with `ReadWritePaths`.
- First-run setup stays loopback-only; the unit may bind `0.0.0.0` after setup.
- Every target (including the Windows host) packages into `builds/<target>/`.

**Verification**
- `bash -n` on the shell scripts; the cross-built linux/amd64 binary reports
  `GOOS=linux`/`CGO_ENABLED=0` via `go version -m`; package and tarball contents
  checked.

## 2026-11-16 - Required instruction sets, card cleanup, text delimiters

**Scope**
- Added `required` to instruction/post-instruction sets: always on, clamped
  server-side (stored overrides dropped, `SessionInfo`/payload forced on) and
  rendered without a toggle in Chat Settings. Independent of `default_toggle`.
- Removed card-level `promptbook` and `regex`; the profile promptbook, chat
  promptbook refs, and `user.config.regex` remain. The universe template no
  longer scaffolds `promptbook`, `regex`, or `characters`.
- Added `jsonc.Expand`: `<<< ... >>>` text blocks become JSON strings (quotes,
  backslashes, and newlines need no escaping). Applied to universe cards,
  universe character cards, defaults, JSON universe import, and the editor's
  JSON textareas.
- Documented universe `characters/` as static party assets (predefined party
  members imported/reset into the profile library, never references).

**Decisions**
- `required` lives in the card; attempts to disable it clamp silently and the UI
  shows no toggle.
- A template must fully define its content; profile-scoped references belong in
  the profile database, not in a shipped card.
- `<<<` content may contain `//` and `/*`; the first `>>>` terminates it.

**Verification**
- `go test ./src/...`, webui tests/build, and `scripts/check.ps1` green.

## 2026-11-15 - Identity prefixes and import dedupe

**Scope**
- Added `server/src/identity`: UTC date codes
  (`base36((YY*366)+dayOfYear)`, 3 chars), display stripping
  (`^[0-9@A-Z]{3,4}_`), slot allocation over `[0-9@A-Z]`, canonical-JSON
  fingerprints, and dotted-numeric version comparison.
- Universes and characters stamp the code on creation (`Save` new, `Copy`,
  `Create`); `Update` preserves it; prompts and UI render display names.
- Import (JSON and bundle) normalizes a missing prefix to the import day, reports
  identical content as `duplicate`, upgrades a same-creator higher version in
  place, and allocates the next slot on `copy`; exhaustion is a 409.
- Import responses add `duplicates` and `updated`; promptbook/lorebook copy
  keeps the numeric suffix and now reports `added` when there is no conflict.
- Prompt sites render display names (`RenderParty`, party label/directive,
  speaker tags, deferred notice, grouped-tag matching); a golden test asserts no
  prefix reaches a provider message.
- WebUI `api/naming.ts` strips the prefix in library lists, pickers, menus, the
  explorer, and toasts; the universe editor shows the display name and saves the
  stored canonical key.

**Decisions**
- The prefix is part of the canonical `name` (uniqueness, folders, references,
  exports); stripping is anchored at `^`, never prose-wide.
- Display names may not themselves match the prefix pattern.
- No backfill and no user hash (pre-release; the slot alphabet covers same-day
  duplicates).
- Assets are excluded from the content fingerprint; `overwrite` refreshes them.

**Verification**
- `go test ./src/...` green; `npm test` and `npm run build` green.

## 2026-11-15 - Phase 17: shareable bundles, chat branching, style cleanup

**Scope**
- Added `server/src/bundle`: tar.zst folder archives with a `bundle.json`
  manifest, deterministic output, and read limits (entries, file/total size,
  path length) plus traversal/symlink/duplicate rejection.
- JSON export/import stays the primary sharing path and is unchanged. Optional
  `/export/bundle` + `/import/bundle` archive a universe folder (card,
  characters, assets, reserved lorebooks) or a character sheet (plus reserved
  `images/`), named `universe_<Name>.tar.zst` / `character_<Name>.tar.zst`,
  with `_all` for bulk exports.
- Implemented `mode=copy` suffixing in both paths (D-019): characters,
  promptbooks, lorebooks, universes, and bundles create `Name (2)` copies.
- `universe.Manager.ExportFolder`/`Import` and `character.Manager.ImportSheet`/
  `AssetDir`; shared folder accepts `.zst` (32 MB).
- Chat names (`chat.name`, default scenario/universe; rename via PATCH) and
  `POST /chats/{id}/branch {turn_id,name}`: copies settings, turns (fresh ids,
  remapped metadata), party, chat lorebook, state notes, and images through the
  branch turn into a new chat (`storage.InsertChatTurns`,
  `storage.SetChatTurnMeta`, `media.Store.Copy`, `chat.SetLorebookDeps`).
- Removed the dead character `image_style` everywhere (D-036).

**Decisions**
- Sharing is two independent layers: plain JSON first, bundles as an optional
  asset-aware extra. Nothing about JSON import depends on the archive.
- Bundles are tar.zst (a real folder tree) so universe assets and future chat
  images ride along; JSON stays for quick single-entity exchange.
- Chat sharing is bundle-dependent and deferred (D-038); internal branching does
  not use bundles.
- Branch metadata ids are remapped to the new chat's rows; reply-to-draft keys
  are dropped because drafts never travel.
- Character `image_style` removed rather than wired: style scopes are profile,
  scenario, connection, and chat.

**Verification**
- New tests: bundle round-trip/limits/traversal, universe import modes and
  export-root resolution, character import modes and asset dir, archive route
  export/import/rejects, JSON copy suffixing, chat naming/branching (turns,
  metadata remap, party, lorebook, images), and the branch route.
- `scripts/check.ps1` (Go tests, lint, docs, webui tests/build) green.

## 2026-11-15 - Phase 16: context visibility

**Scope**
- `scroll.Payload` now carries `max_window`, `rebuild_turns`, and
  `turns_since_rebuild`; middle-buffer turn blocks set `compressed` when
  `compressed_text` was used. `/chats/{id}/context` returns the richer payload
  with no route change.
- `state/context.ts`: section grouping in prompt order, budget metrics
  (percent, rebuild countdown, compressed/summary totals), and compact token
  formatting.
- Store: `context` cache plus a debounced `refreshContext()`; pulls after chat
  open, generation completion, turn refreshes, and settings changes. Skipped
  while a reply streams (the reply's own pull owns the engine); never polled.
- `context-inspector` overlay and `?window=context` child window: used/max bar,
  rebuild countdown, compressed/summary totals, per-section block groups with
  source chips and expandable text.
- Status-bar context meter (`ctx 46% (18.4k/40k) · rb 3/16`) opens the
  inspector; chat menu Global gained a "Context window" item.

**Decisions**
- Fetching the context is a normal pull (it can rebuild), so the UI fetches on
  demand and after mutations rather than on a timer.
- Budget and compression facts come from the server, not client guesses;
  `compressed` is per-block so the inspector can point at real compressed turns.
- No payload persistence or stream capture (D-021 stays deferred).

**Verification**
- New Go tests for payload metadata (envelope, RB, counter reset) and the
  compressed-turn flag.
- New webui tests for grouping/metrics/formatting, inspector rendering, the
  context window route, and the menu item; 159 webui tests pass.

## 2026-11-15 - Phase 15: lorebook routes, connection guide, scenario image style

**Scope**
- Split the lorebook surface into three routes: `/lorebooks` (listing/bulk with
  `return`/`scope`/`lorebook`/`q`/`chat` filters only), `/lorebook` (whole-book
  GET/POST/PUT/DELETE), `/lorebook/entry` (single-entry CRUD, `?entry=`
  required). A misplaced `entry` argument is a 400 instead of a silent mode
  switch. The webui client namespaces are unchanged; only URLs moved.
- Added the missing-connection guide: a `connection-guide` overlay
  (`need` chat|image, `reason` missing|unselected) opened by the reply/image
  send pre-check, the new-chat form, and the chat connection selector. It hands
  off to Settings → Connections or Chat Settings at the relevant tab.
- Added `state/connections.ts` capability helpers and used them in the chat
  pickers, so multimodal connections (and only image-capable multimodals) are
  listed. `chat-settings` accepts `initialTab`.
- Moved `image_style` from the universe card to the active scenario
  (server type, image precedence, universe editor, template). No compatibility
  fallback: old card-level styles load but are ignored.

**Decisions**
- One route per job; listing never doubles as single-entry fetch.
- The guide is UI-side (pre-checks) because the server still returns plain
  validation errors; stable error codes stay deferred (D-037).
- Scenario-scoped style is a clean break since nothing is deployed (D-035).
- Character `image_style` remains unused and is recorded as D-036.

**Verification**
- Rewritten lorebook route test (three routes + misplaced-arg 400s).
- New tests: scenario-scoped image style (selected/cleared), connection
  capability helpers, connection guide copy + hand-off events.
- WebUI typecheck, 150 tests, production build; docs regen pending final gate.

## 2026-11-15 - Phase 14: prompt/state seams and override unification

**Scope**
- Added `server/src/chatsettings`: one owner for per-chat setting keys, the
  sparse override merge/stored-patch helper (`patch` + `clear` + typed key
  whitelist), and the `StateEntry` shape + renderer.
- Party, image, and history overrides now share that merge. Party gained
  `clear` and now merges instead of replacing the stored patch.
- `scroll/contributors.go` replaces the hardcoded rebuild assembly with one
  ordered contributor list (card, promptbook, scenario, chat define, party
  cast, lorebook, post instructions, state); order is pinned by a test.
- New chat state notes: `GET/PUT /chats/{id}/state`, chat-level `state`
  toggle, `ChangeState` invalidation (volatile refresh, static rebuild), and a
  Chat Settings → State editor.
- Split `httpapi/global.go` into `dispatch.go`, `auth_routes.go`,
  `account_routes.go`, and `admin_routes.go`.
- `apperr.ErrBusy`/`ErrQueueFull`/`ErrJobNotFound` sentinels; `writeError` uses
  them plus a `limitReporter` interface instead of asserting `chat` types.
- Retired the legacy chat-wide replay SSE route and the unused webui
  `openReplay` helper.
- Added `server/src/media` (asset layout, MIME→extension, chat deletion,
  containment guard); image writes/serving/deletion go through it.
- Job kinds map to registered runners with cancel/fail hooks.
- Settings child windows are deep-linkable via `?window=settings&tab=<tab>`.
- `formStyles` shared CSS primitive; Chat Settings and Settings → History use
  it.

**Decisions**
- Sparse overrides are the single per-chat override contract; new per-chat
  systems adopt it instead of inventing replace/merge rules.
- State notes are generic named entries (section/order/enabled), not a single
  note field, so trackers reuse the same storage and rendering.
- Volatile state edits re-render in place; only static-placement edits rebuild
  the cached prefix.
- The contributor list is an ordered slice, never sorted; the order test is the
  guard for the KV-cache contract.
- `settings-connections` physical split remains deferred (D-002).

**Verification**
- Go build/vet/test and new tests: chatsettings merge/keys, party override
  merge/clear, contributor/state order + invalidation, state routes, media
  store, runner table.
- WebUI typecheck, 145 tests, and production build.

## 2026-11-15 - Phase 13: menu subsystem extraction and hardening

**Scope**
- Moved the menu implementation into `components/menu/` (`app-menu`, `types`,
  `commands`, `builders`).
- Added typed `MenuCommand` actions and a single `dispatchMenuCommand` mapping
  to app events; removed string-prefix parsing from both menus.
- Added pure shared builders: `libraryMenuItems()` and
  `settingsMenuItems(admin)`.
- Moved `Overlay` to `overlay-types.ts` and `LibraryKind` to
  `library-types.ts`.
- Hardened dropdowns: panel max-height/scroll, Escape focus restore,
  resize/scroll close, right-align flip correction, and `data-menu-id` hooks.
- Updated E2E menu paths to use stable `data-menu-id` selectors.

**Decisions**
- `MenuCommand` is menu-scoped; a full app-wide command bus remains deferred.
- `settingsMenuItems` takes an explicit admin flag so the builder is pure.
- The open-path state machine stays inside `app-menu` until a second menu
  surface needs it.
- Settings deep links remain deferred (D-024).

**Verification**
- WebUI typecheck and 144 tests.
- Go/docs checks and packaged build.
- E2E landing Settings/Users path and chat Global → Settings → History path.
## 2026-11-15 - Phase 12: shared dropdown menus

**Scope**
- Added `components/app-menu.ts`: a data-driven menubar with nested dropdowns.
- Hover intent opens root menus/submenus; click toggles; leaves emit
  `menu-select { id, path, item }`.
- Added outside-click close, Escape, arrow navigation, viewport flipping,
  separators, disabled/danger states, and custom menu content.
- Added `settings-tabs.ts` (shared tab catalog) and `settings-menu.ts` (tab
  items plus Users for admins).
- Migrated `landing-menu`: Universes, Promptbook, Characters, Lorebooks, and a
  **Settings ▾** dropdown containing the Settings tabs and Users.
- Migrated `chat-menu`: Chat settings, Lorebooks, and Party panel remain
  buttons; **Global ▾** contains Close chat, libraries, **Settings ▸**, and
  compressor controls.
- Settings selections emit `open-settings { tab }`; the shell opens
  `settings-screen` at that tab. Users remains `open-users`.
- Removed Users as a landing top-level item and as a direct Global child.

**Decisions**
- One menu model drives both menus instead of native `<details>`.
- The compressor toggle/rate stay inside chat Global as custom content that
  does not close the dropdown.
- Settings tab metadata lives in one catalog used by the screen and menus.

**Verification**
- WebUI unit tests for menu hover/click/nesting/keyboard/outside-click,
  landing and chat menu structure, settings-tab routing, and the custom
  compressor item.
- E2E landing Settings → Images and Users-under-Settings, plus chat
  Global → Settings → History.
## 2026-11-15 - Phase 11: clean-break turn-draft regeneration

**Scope**
- Replaced the member-keyed swipe table and routes with turn_group + turn_draft.
- All current-turn generation (main, party, universe reactions, greeting) is transient until group commit.
- Server mirrors draft variants/index; auto-commit resets on generation/select/edit and finalizes before new user turns.
- Added target-aware regeneration by turn_id, group reopening, stale dependent drafts, and position-preserving group commit.
- Added draft regeneration for active transient drafts.
- Added reusable draft carousel and inline editing.

**Decisions**
- No compatibility layer: old swipe schema, routes, and frontend state were removed.
- Chat schema v3 drops swipe; transient rows are not migrated.
- Backend supports regeneration of any supported assistant turn; UI exposes the latest/tail group.
- Grouped party reply regeneration targets the selected member individually.
- Metadata (group_id, slot, phase, owner, target, reply-to keys) survives commit for future regeneration.

**Verification**
- Go tests for group drafts, greeting commit, metadata, target-aware regeneration, and grouped party flows.
- WebUI tests for draft rendering, inline editing, draft store, and history regeneration.
- E2E greeting commit, transient reply draft + commit, history regeneration, draft edit/commit, KoboldCpp, and popouts.
## 2026-11-15 - Phase 10: transient greetings, inline editing, turn metadata

**Scope**
- Greetings are seeded as member=-1 swipe drafts and rendered in last-reply.
- Committing a greeting writes a normal assistant turn; history no longer shows
  synthetic greeting rows or a greeting carousel.
- Last-reply is transient-only: greeting, swipe variants, streaming, and active
  jobs. Committed turns live in history.
- History assistant/party turns expose regenerate actions that create transient
  swipe drafts.
- Added reusable inline editing for history turns and swipe variants.
- Added swipe-variant editing (PATCH /chats/{id}/swipe) and swipe identifiers.
- Added turn metadata persistence for ownership, target, reply-to, anchor,
  source, and system association.

**Decisions**
- Swipe table member=-1 represents the greeting draft; no schema migration for
  a separate greeting table.
- chatlog.meta and swipe.meta store JSON TurnMeta; chat schema v2 adds the
  columns.
- Greeting edits change the draft variant, not the universe scenario card.
- Regeneration is ownership/target-aware; greeting/system messages and
  universe-to-party reactions are not regenerated yet.
- Chat history inline editing replaces the modal prompt editor.

**Verification**
- Go tests for greeting seed/select/edit/commit, scenario reseed, metadata
  round-trip through swipes, and reply metadata.
- WebUI tests for inline editing, transient last-reply greeting/swipe rendering,
  and history metadata.
- E2E greeting commit, last-reply transient swipe, history regeneration, inline
  variant edit, and commit to history.
## 2026-11-15 - Phase 9: popouts, tabbed chat settings, chat overrides

**Scope**
- Debug screen popout (?window=debug).
- Chat and global lorebook popouts (?window=chat-lorebook,
  ?window=global-lorebook) with standalone layout.
- Tabbed Chat Settings: General / Images / History.
- Chat-level sparse image overrides with inherited values, per-field reset, and
  explicit "none" connections.
- Chat-level sparse history pull overrides over profile defaults.
- Greeting selectors removed from Chat Settings and new-chat creation; greetings
  rendered as swipe variants on the first history message.
- CHAT_SETTINGS_CHANGED cross-window refresh.

**Decisions**
- Popouts close the in-app overlay; Debug streaming and last-payload history
  remain deferred.
- No schema migration: image/history overrides use JSON settings and clear
  lists.
- Greeting index remains authoritative; materialized greeting turns are
  rewritten when the selection changes.
- Greeting inline editing is deferred.

## 2026-11-14 — Phase 8: local model connections and provider abstraction

**Scope**
- Strict provider registry with `openai` and native `koboldcpp`.
- Connection endpoint modes: `api`, `client`, `fixed`; browser bridge deferred.
- Per-connection client address policy: proxy trust, socket address, browser
  hint, and best-effort WebRTC detection with manual fallback.
- Effective client address captured into async reply/image jobs.
- KoboldCpp native generation, streaming, model discovery, and health.
- Connection-aware model discovery and address diagnostics.
- Connection editor endpoint/provider fields and address detection UI.

**Decisions**
- No schema migration; endpoint/provider options live in existing JSON blobs.
- Provider keys are strict; unknown providers are rejected.
- Proxy trust and WebRTC are API-level options, not global defaults.
- Public browser hints are rejected by default.
- Browser-side inference bridge remains deferred.

**Correction**
- API rows are provider account connections: name, protocol, endpoint, auth.
- Connection rows are configuration profiles: model and generation settings.
- Models remain connection-level; discovery uses the parent API endpoint.
- Legacy connection-level endpoint data is read as a fallback.

## 2026-11-14 — Phase 7: account lifecycle and session security

**Scope**
- Single mode: blank password enables autologin; setting a password requires
  login, and clearing it restores autologin.
- Self-service password set/change/remove and active-session list/revoke.
- Admin invitations: pending accounts, hashed single-use tokens, acceptance page.
- Account deletion now closes the space and removes `users/<id>/` data.
- Fixed user-1 protection replaced by last-admin protection.
- Baseline system schema now includes `invitations`; no incremental migration.

**Decisions**
- No migration path: the system baseline is edited directly.
- Last remaining admin cannot be demoted or deleted; user 1 has no permanent
  protection.
- Invites are link-only (no email) and multiuser-only.
- Session public IDs are derived from token hashes; token material never leaves
  the server.

## 2026-11-14 — Phase 6: long-chat pull windows and virtual history

**Scope**
- Turn/image cursors: `before`, `limit`, `has_more`, `next_before`; turn filters
  for role/member/origin/text and a `focus` turn cursor.
- Main chat pulls a fixed unfiltered newest window; older history is a separate
  filtered `history-browser` overlay with lazy pull windows.
- Lit-native PrimeVue-style `virtual-scroller` with measured variable row heights,
  lazy load, scroll-to-index, and prepend anchoring.
- Per-profile `user.config.history` pull settings and Settings → History.
- Tail-only refreshes after replies/edits; jump-to-turn and return-to-latest.
- Storage/API/frontend tests, a 10k-turn benchmark, and E2E history smoke.

**Decisions**
- “Pull window,” not pagination; the live conversation never auto-expands.
- Main chat is always unfiltered; filters belong to the browser.
- `itemSize` is only a fallback; rendered rows are always measured.
- Images use the same cursor model but remain interleaved by position.

## 2026-11-14 — Phase 5: baseline reset and user management

**Scope**
- Removed legacy migration bodies; kept `schema_version` and the migration runner.
- All DB tiers are now a single v1 baseline.
- Pre-auth data directories are deleted/recreated (no upgrade path).
- First user is the protected primary admin (derived from id 1).
- Added a full-screen Users management surface (create/reset/role/delete).
- Moved user management out of Settings; added admin menu entry and optional window route.

**Decisions**
- No deployed data means no compatibility path; dev data is disposable.
- Primary admin is a protection/owner label, not a separate permission tier.
- User management shows account metadata only.

## 2026-11-14 — Phase 4: users and profile spaces

**Scope**
- Global auth/system DB (`App_Core.db`) with accounts, sessions, system config.
- Per-profile spaces (`users/<id>/profile.db`, chats, secrets, private universes).
- Single-user autologin and optional multiuser login.
- Loopback first-run setup; admin-only account/system management.
- Promptbook public/local scope removed; private entries only.
- Universe template overlay (read-only templates + private overrides).
- Export/import bundles and the cross-profile shared folder.
- `dbtool` integrity/backup, `-port`/`-listen`, security headers.

**Decisions**
- Per-profile directories instead of user_id filters.
- No API access to another profile's data; admins see account metadata only.
- Login/security is the app boundary; remote transport security is delegated to
  tunnels/VPN.
- Sharing replaces promptbook scope with bundles + `data/shared/`.

## 2026-11-14 — Phase 3: docs, tests, tooling

**Scope**
- Documentation set with curated/generated/archive separation.
- `server/cmd/docsgen` and `scripts/docs` wrappers.
- `scripts/check` local gate and CI docs check.
- happy-dom component tests, state-controller tests, docsgen tests.
- Committed `scripts/e2e` browser smoke harness.

**Decisions**
- Generated facts live under `docs/generated/`; curated docs link to them.
- The retired architectural text moved to `docs/archive/architectural-spec.txt`.
- `history`, `deferred`, `temporary-code`, and `scratchpad` are separate docs so
  each can be pruned on its own cadence.
- E2E remains optional/local and is not required in CI yet.

## 2026-11-14 — Phase 2: structure

**Scope**
- Split `app-shell` into reply runtime, health monitor, navigation, compressor
  runtime, chat workspace, and overlay composition.
- Split the universe library into list shell, card editor, and lorebook tab.
- Windowed chat history and virtualized lorebook lists.
- Split server job/image files and HTTP tests by concern.

**Decisions**
- Chat history uses a newest-120 window with “load older” and scroll anchoring;
  variable-height full virtualization is deferred.
- Live and reattached reply streams share one handler factory.
- Server splits stay inside their packages; no public API change.

**Verification**
- Go tests/lint, webui tests/build, CDP smoke for universe save, 150-turn
  windowing, and a live reply through a mock provider.

## 2026-11-14 — Phase 1: foundation cleanup

**Scope**
- Versioned `schema_version` migrations; v1 is the clean baseline.
- HTTP middleware: panic recovery, request IDs, structured logging.
- Strict JSON content type/trailing-data handling and dependency validation.
- Context cancellation/deadline error mapping.
- Universe delete/reload verification and dead-code cleanup.
- Typed lorebook book responses with custom JSON.
- Shared lorebook entry editor; build scripts; CI race/lint pinning; docs
  alignment.

**Decisions**
- Incompatible dev schemas are rebuilt rather than preserved; the app is not
  deployed.
- `lorebookmgr.Book` keeps the union JSON shape behind typed accessors.
- The shared lorebook editor is the single entry form for chat and universe
  screens.

## Earlier — Skeleton

Initial Go/Frontend skeleton: storage tiers, API/connection model, secrets,
promptbook, characters, universes, lorebooks, scroll/reply pipeline, swipe
system, jobs/pools, images, and the Lit UI shell.
