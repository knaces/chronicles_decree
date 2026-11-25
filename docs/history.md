# History

Phase-level log of milestones and decisions. Add an entry at the end of each
phase; do not log every commit here.

## 2026-11-24 - Software analysis: defects, reimplementation, and design seams

**Scope**
- Read-only audit of the current tree after the guided-stepper wave:
  build/vet/lint/tests/docs green; no product code changed.
- Recorded `B-201..B-212` bugs, `R-201..R-216` reimplementation/shared-foundation
  findings, `D-201..D-208` design issues, and `CO-01..CO-29` configuration
  ownership seeds in
  [source-audit-2026-11-24.md](source-audit-2026-11-24.md).
- Highest-risk findings: entity Imagine re-resolves its connection at execution
  and blocks on the lowest-priority queue; the browser compressor's PUT has no
  stale-write guard; guided step bodies triplicate ~140 lines and print fixed
  4,096/1,024 reserves; production `GET /defaults` always serves the app file,
  not the profile snapshot; prompt defaults have three owners and a drifted Go
  fallback.

**Decisions**
- The audit records findings only; implementation is organized into
  [scoped-configuration.md](plans/scoped-configuration.md),
  [ui-system.md](plans/ui-system.md),
  [correctness-hardening.md](plans/correctness-hardening.md), and
  [documentation-refactor.md](plans/documentation-refactor.md), with D-146..D-154
  tracking the deferred slices.
- All findings are marked re-review required before implementation; code facts
  are high confidence, design intent is not.
- The UI component-library documentation remains the target: hand-rolled
  modals/tabs/splitters and copied utility CSS are debt, not a second system.
- Configuration findings feed D-145; shipped defaults stay the only base for
  prompt text.

**Verification**
- `go build/vet/test`, `golangci-lint`, WebUI tests/`lint:unused`, and
  `scripts/docs -Check` all green. No live provider run was needed for these
  code-level findings.
- UI foundation (Plan 2 U1 + picker base): added `ui-field` (boxed/IftaLabel
  variant), `ui-icon`, `ui-slider`, `ui-toggle-button`; `ui-select` gained
  editable/custom-text mode and per-row tooltip/actions; the model field is one
  editable selector (D-139), login uses boxed fields, Chat Settings uses toggle
  buttons, and chat options uses the slider.
- UI adoption (Plan 2 U2/targeted U3): all audit-listed modals plus
  `connection-guide` use `ui-dialog`; Settings/workspace/payload tabs use
  `ui-tabs`; chat rails/prompt use `ui-splitter`; guided/party/trigger/character
  import pickers use `ui-select`. Native selects now remain mainly as small
  immutable enums (63 occurrences). WebUI **657 tests** pass.
- Low-churn follow-up landed: B-204 (compression stale-write guard), B-206
  (image response position), B-207 (greeting filter option), B-208 (action-writer
  regex group), B-209 (guided `upstream` code), B-210 (source label), B-211
  (canonical focus), B-203 (server-owned guided fit text). Entity Imagine
  async/snapshot and the config/UI migrations remain deferred.

## 2026-11-24 - Guided stepper, connection-owned generation options, and the ownership rule

**Scope**
- Guided creation is a stepper: the universe library opens `<guided-wizard>`
  (universe shell → optional scenarios → optional greetings → review), G.Add is
  a two-step scenario → optional greetings → add flow, and G.Greetings is the
  standalone greeting step. The step bodies
  (`guided-universe-step`/`guided-scenario-step`/`guided-greeting-step`) are
  shared by the dialogs and the wizard on `ui-stepper`/`ui-dialog`.
- The scenario scope is greeting-free everywhere; `ParseScenario` always drops
  `first_messages`, and the greeting scope is the only producer. The scenario
  and greeting steps can be skipped, so a universe may have no scenarios and a
  scenario may keep an empty greeting list.
- Guided generation now consumes the selected connection's own
  `params.chat` options through `api.ChatOptionsFromParams` /
  `ResolvedConnection.ChatOptions()`. The route no longer builds a fresh
  `ChatOptions`, forces a temperature/timeout/stream, or uses a fixed completion
  reserve. `POST /guided/preview` returns the connection's `context_size` and
  `output_cap`, and the WebUI fit guard uses those server values; the old
  `GUIDED_OUTPUT_RESERVE`/`GUIDED_GREETING_RESERVE` constants are gone.
- Chat and Scroll context reading share the same options parser, removing three
  duplicate `params.chat` readers.
- `AGENTS.md` gains a hard **configuration has one owner** rule. D-145 records
  the large follow-up audit (owner matrix, second-parser search, UI guards,
  sparse/default layers, guardrails) in `docs/plans/config-ownership.md`.

**Decisions**
- A local constant/default/cap that shadows a configurable value is a second
  owner and is a bug, not a fallback. Fallbacks apply only when the owner is
  absent.
- UI guards use server-returned effective values; the browser does not invent a
  cap or timeout the server owns.
- Consumer tests must pin inheritance (the owner value reaches the request) and
  absence (an unset value stays unset).

**Verification**
- Live smoke with NanoGPT `deepseek/deepseek-v4.1-flash-1017` and a connection
  `max_tokens: 2048`, `temperature: 0.2`, streaming default: greeting
  generation returned four greetings. The earlier 1024-token truncation is
  gone because the connection now owns the cap.

## 2026-11-24 - UI component library and theming

**Scope**
- Added `docs/ui-components.md` (component catalog, decision table, reuse rules,
  accessibility/authorship checklist) and `docs/theming.md` (token pipeline,
  style layers, profile theme config, shadow-DOM rules).
- Added `ui-stepper` (ordered multi-page progress with status/disabled/roving
  focus; not a tab strip) and `ui-dialog` (one controlled modal shell with
  title, body/footer slots, focus trap/restore, Escape, and opt-in backdrop
  close). Both are in `?window=ui-kit`.
- The guided scenario plan is corrected: the scenario scope is greeting-free
  everywhere, the greeting scope is the second step in G.Add, the universe
  wizard, and standalone G.Greetings; see `docs/plans/guided-stepper.md`.
  The `guided-chain` overlay was removed as a stopgap; the stepper wizard and
  two-step G.Add landed later the same day (see the guided stepper entry above).

## 2026-11-24 - Guided scopes and the universe chain (D-103, D-142, D-143)

**Scope**
- Guided generation is scope-based: `universe` (card shell), `scenario` (one
  scenario per request), and `greeting` (the `first_messages` entry-point set),
  with optional lore/character scopes later. `character` keeps the one-shot
  dialog.
- Templates moved to `defaults/defines/guided_<scope>.txt` with `{{NAME}}`,
  `{{IF FLAG:...}}`, and one `{{IF UR:...}}` user-message marker. The schema
  stays separate and injects as `{{*_schema}}`. `server/src/texttemplate` owns
  the single-pass renderer and preserves runtime macros in reference prose.
- Guides seed the profile prompt snapshot and are edited per profile through
  `user.config.guided.<scope>` (`GET /guided`, `PUT/DELETE /guided/{kind}`),
  with Settings → Profile → Guided generation and a per-run advanced override in
  the wizard.
- `POST /guided/card` adds `kind=greeting`; `ParseScenario` accepts a
  one-item `scenarios` envelope and can defer greetings; `ParseGreetings`
  handles `first_messages`/`greetings`/a bare array. Reserves were
  scope-specific at this point (1024 for greetings, 4096 otherwise); that
  duplication was later removed in favor of the connection's `params.chat`.
- The universe library's `guided draft` opened `guided-chain` in this slice: a
  sidebar/detail overlay for universe shell → parallel one-scenario requests →
  per-scenario greetings. **Later removed as a stopgap** (see the UI entry
  above); the one-shot `guided-card-form` and the planned stepper replace it.
  G.Add showed all up to three same-universe examples with a reroll and asked
  for 2–4 distinct greetings; each scenario row adds G.Greetings.
- Deferred: D-143 seed/update notifications for shipped defaults.

## 2026-11-24 - Shared textarea content sizing

**Scope**
- `sharedStyles` textareas now use `field-sizing: content`: loaded, pasted, or
  typed content expands to a readable size, capped by `--textarea-max-h`
  (420px), then scrolls. This covers lorebook/character/promptbook/scenario and
  JSON fields without per-field resize code.
- The prompt bar and inline editor opt back into fixed sizing because they own
  their height (splitter/JS growth). `resize: vertical` remains available on
  content-sized fields.

## 2026-11-24 - Guided scenario creation (G.Add, D-142)

**Scope**
- The universe editor's Scenarios header gains **G.Add**, opening a guided
  scenario draft. The brief step explains scenarios, takes a brief, shows a
  random existing scenario, selects a chat connection, exposes **Include lore**
  and **Include characters** toggles (default on when present), and samples up
  to 3 random full scenarios.
- The LLM payload is the specialized JSON/chat-structure purpose and
  metadata-vs-instruction frame, then the full universe, optional lore/cast,
  the sampled scenarios, the scenario schematic, the brief, and the closing
  purpose. Generated JSON may use the existing `<<<` / `>>>` blocks;
  `jsonc.Expand` handles them.
- A live `POST /guided/preview` count shows payload tokens, encoding, and
  connection context fit; at this point Generate was disabled when the payload
  plus the 4,096-token output reserve exceeded the window (the reserve was later
  replaced by the connection's configured cap).
- Review reuses the shared `scenario-fields`; only **Add** and **Back** are
  offered. Back preserves the brief/settings and reruns Generate. A top-right
  **X** closes at any time (late responses are ignored); an outside click does
  not close the guide, so an accidental backdrop click cannot discard the brief,
  settings, or draft. Escape remains the universal close, and the footer Cancel
  is available in the brief step. Add appends the scenario to the unsaved card
  and expands its row; the normal save persists it.
- Server: `kind=scenario` on the guided endpoint, `guided.BuildScenario`/
  `ParseScenario`, `user.guided.scenario` defaults with fallback/backfill, and
  `/guided/preview`. Reusable as the scenario step of D-103.

## 2026-11-24 - Generation leaves Settings; menu ordering (D-118)

**Scope**
- Generation is now its own top-level entry, first in both menus:
  `Generation ▾` (Connections / Global Queue / Images), then the libraries,
  then Settings. Landing moves Search history to the end (after Settings);
  chat Global puts Debug below Settings and above the compressor control.
- The Settings tab strip and submenu no longer list Generation. The entry opens
  the same `settings-screen` Generation workspace (header reads Generation, no
  Settings tab is highlighted), so the panes, components, and
  `?window=settings&tab=connections|queue|images` deep links are unchanged.
- `builders.ts` gained `generationMenuItems()`; the landing/chat menus and their
  tests pin the new order. The UI smoke harness now opens the Generation entry
  instead of Settings → Images.

## 2026-11-23 - Image commands split and one focus slot

**Scope**
- `/image <prompt>` is now the direct text→image path (no text model); the
  two-step prompt-writing path moved to `/img <focus|text>`. `raw`/`text`
  remain hidden `/image` aliases for old regex rules, and the seeded
  `image_tag` rule now emits `/image $1`.
- Focus terms are `free|blank|env|user|npc|active`; longer names
  (`freefocus`, `environment`, `participant`, `none`) and the legacy `target`
  alias the short terms. A term must be the whole argument; any other argument
  is custom focus text. Bare `/img` is `/img free`.
- Two-step prompts build one subject-neutral slot, `Image focus: <reference or
  text>`, between `image_textgen_pre` and `image_textgen_post`. There is no
  subject wrapper or separate custom-instruction field; `blank` injects no
  slot.
- Focus reference strings live on the image target connection
  (`image_focus_instructions`, per-key override over the shipped map) and in
  `defaults/defines/instructions.json user.image`. The shipped pre/post use the
  tag-style description contract.
- `/img` is reserved for quick replies, appears in command help, and the
  connection form exposes the focus map.
- D-138 records the separate, deferred DEFINES materialization refactor
  (shipped prompt text as visible editable defaults instead of read-time
  fallbacks).

## 2026-11-23 - Promptbook post instructions and scoping (D-126)

**Scope**
- Promptbook entries now carry `placement` (`instruction` default or `post`)
  and a multi-select `scope` (`user`/`party`/`universe`, all three default).
  Profile schema v18 adds both columns; manager/storage/bundle import default
  missing values to instruction/all.
- `SourceUserPostSupplement` is a volatile tail block appended after the
  card/scenario post instructions and before the action writer/final
  instruction. `splitUniversePayload` skips it and `promptbookPostsFor` filters
  by surface, so a user-only entry never leaks into party/universe calls.
- The promptbook editor, chat attach list, profile default picker, and explorer
  extras show placement/scope badges. Scope is a three-checkbox group.
- `Image trigger` and `User agency` are seeded as `post`/`user` for new or
  reset profiles only; existing entries keep their shape.
- D-127 records the broader system-wide instruction scoping idea as a separate
  low-priority consideration.
- Removed the stale `match_cooldown` lorebook-editor field that was blocking
  the WebUI type-check; the D-123 cadence wording is restored.

## 2026-11-23 - Party trigger modes and silent reactions (D-115)

**Scope**
- `party.settings.trigger_mode` (`normal` default / `sticky`) resolves through
  the existing profile/chat party layer. Normal ORs the concurrent triggers
  with no onstage state; sticky lets keyword/toggle matches bring an offstage
  member back onstage, gates turn-counter/probability on `state.present`, and
  exposes the panel onstage/offstage control only in sticky mode.
- The roster no longer filters presence up front; selection applies the mode,
  forced per-member generation works for offstage members, and sticky
  `OFFSTAGE` still clears the toggled trigger. Single and grouped calls now
  share one `<turn>` parser: a single reply is extracted from its own block, an
  empty block is silent, and a block for another member is ignored.
- The party instructions are `party_generation.single`/`group`, with
  `single_sticky`/`group_sticky` replacing the top instruction in sticky mode.
  `post_instruct` follows; piggyback calls use `post_instruct_piggyback` so the
  turn format is reinforced after the cached prefix. All wording remains in
  `defaults/defines/instructions.json` and profile/chat appends; the removed
  response-format layer was not kept.
- Empty replies, empty `<turn>` blocks, omitted grouped members, and
  regex-emptied text discard the pending slot without committing a blank row;
  `OFFSTAGE` is processed in normal mode too (the state is simply ignored by
  normal selection).
- The chat-define block names the chat's user-row persona (matching
  `{{user}}`) and falls back to the profile name. The user persona's G5
  description/notes/entries remain unchanged.
- `defaults.User.Promptbook` gains the `User agency` preset (POV/agency
  instruction) with `default_ref`, seeded into the profile promptbook and
  default-attached; Settings → Profile's existing checkbox can turn it off.
  `user.config.defaults_promptbook_refs_seeded` back-fills the default ref for
  existing profiles without resurrecting deleted presets.
- WebUI: trigger mode in the shared party settings form, sticky-only onstage
  control and offstage row label, mode-aware trigger-modal help, and the
  single/group sticky plus piggyback post fields under Instruction sets.

## 2026-11-23 - Starred lore entries replace chat state notes (D-125)

**Scope**
- Deleted the chat state-note system: `chatsettings.StateEntry`/`ParseStateSections`,
  `chat/state.go`, `storage/chat_state.go`, `httpapi/state_routes.go`, the
  Scroll `SourceState`/`SourceStateWriter` contributors, the `<state>` action,
  `SourceState` accounting, and `universe_response_state_notes`. Chat schema v8
  drops `chat_state` (unreleased dev data).
- New per-chat starred list: `chat_favorite` (`scope`, `book`, `name`,
  `position`, unique triplet) plus `chat.Manager.ListFavorites/AddFavorite/
  RemoveFavorite/ReorderFavorites` (max 24, missing-entry resolution) and routes
  `GET/POST /chats/{id}/favorites`, `POST .../reorder`, `DELETE .../{id}`.
  Branches copy the stars with settings/roster/lorebook/turns/images.
- WebUI: `chat-starred-panel`/`chat-starred-window` replace the state panel and
  window (`?window=chat-starred`), the prompt-bar **Starred** button opens the
  overlay, and the chat lorebook editor header stars/unstars the selected entry.
  New notes are chat-book entries with transient + ignore-budget + every-turn +
  priority 10000; static entries are tinted and confirmed before starring.
  Edits autosave and publish a `lorebook` change so the context meter refreshes.
- Removed state from chat settings, party settings, context budget types,
  `changes.ts` domains, and the `/state` routes; docs and generated references
  were updated, D-120 is superseded, D-125 records the landed design.

## 2026-11-22 - Regex phases 4-8: reply commands, `/db`, `/lastreply`, COT migration

**Scope**
- Reply context: `action.ReplyContext` (group/owner/target) rides on
  `action.Request` and `runRegexCommands`; command text expands
  `{{selfid}}`/`{{targetid}}` (owner/target ids: `0` user, party id,
  `universe`, `party` group). Find/replace/generated text never expand them;
  `{{self}}` stays the entity name.
- `chat/commands.go`: one key=value parser/executor for `/db get|set` and
  `/lastreply`. `/db` selects by `turn` or explicit `back` ordered by
  `position` (owner/target/role/origin filters; `images` reserved), writes
  summaries via `SetTurnSummary` -> `storage.SetChatTurnSummary` (activity +
  `ChangeEdited`). `/lastreply` resolves the current group's drafts first, then
  holds a summary for an imminent/placeholder draft, then the newest committed
  row; `SetDraftSummary` never commits or rebuilds Scroll.
- Command order unified: `<db>` bodies and response-rule commands run after the
  draft exists on main, party, universe-reaction, and regeneration paths.
  `<db>` blocks are stripped always but execute only when the chat's
  `actions.db` toggle is on; the optional instruction is a volatile
  action-writer block. Composer path: `POST /chats/{id}/db {command}`; WebUI
  `/db ...` routes there and toasts the result.
- COT migration: seeded `rx_preplan_summary` (`from_provider`, boundaries,
  `capture_once`, `/lastreply field=summary text=$1`) in the shipped regex
  preset; one-time `defaults_regex_seeded` marker adds it to existing profiles.
  Removed the `<preplan>` action, `preplanSummary`, and the `summarizer`
  package. Disabling/deleting the rule leaves the block visible and the summary
  empty.
- Position audit: the search "recent" fallback now orders by
  `position DESC, id DESC` with a move-based regression test. State routes
  expose `db_action`; Chat State has the `<db> commands` toggle.
- Docs: plan phases 4-8 marked landed, D-114 audit resolved, AGENTS/readme
  package references updated.
- Audit follow-up: `<db>` bodies now share command-macro expansion, held
  `/lastreply` summaries are group-keyed, default user-owned contexts are
  rejected, model gets are logged, and the `<db>` instruction allows one command
  per block.

**Verification**
- `go test ./...`, `go vet ./...`, `gofmt`; new command/parser/macro,
  draft-summary, committed-fallback, ambiguity, and search-ordering tests.
- WebUI `npm run build`, `npm test` (612), `/db` parser test.

## 2026-11-22 - Stream gate + boundary find-on-span (phases 2-3)

**Scope**
- `chat/streamgate.go`: one gate per stream call (main, party member, universe
  reaction) so concurrent or out-of-order generations never share a buffer.
  It withholds possible block starts, hides registered action tags
  (`<preplan>`, `<state>`) and boundary-captured rule spans, and emits the
  find-processed span at close. A partially emitted start is retracted from
  the same stream only.
- Bounds: ~400 ms prefix hold, 3 s open-block hold, 8 KiB block cap, 128-rune
  emitted-tail window. Released blocks are disowned for that stream; the final
  pass remains authoritative.
- `from_provider` rule boundaries are exposed by
  `Engine.ResponseGates(target)`; `ReplaceSpan` runs `find` inside the captured
  span and keeps text outside the find match. `capture_once` stops after the
  first captured block.
- Wiring: `streamMember` (main/party) and `streamUniverse` use the gate;
  `ReplyEventRetract`/`PartyRetract` + `JobEvent.Chars`; job buffers trim by
  rune count. The grouped party raw stream is not gated (it is parsed into
  member turns afterward).
- WebUI: `retract`/`party_retract` SSE handlers trim only the targeted buffer
  (`store.generation.buffer` or `store.partyJobs[member].text`); replay
  snapshots already reflect the server-trimmed buffers.

**Verification**
- Go gate/retract unit tests, full `go test ./...`, `go vet`, `golangci-lint`
  (0 issues).
- WebUI `npm run lint:unused`, `npm test` (610), `npm run build`.
- `scripts/docs` regenerated; `-Check` green.

## 2026-11-22 - Regex phase 1: two-section rule model + editor

**Scope**
- Replaced the `inbound`/`outbound` rule model with two explicit sections:
  `to_provider` (request patching; targets `user_message`, `party_message`,
  `party_generation_request`; block groups `instruction`/`lore`/`scenario`/
  `history`; newest-first `older_than` default `-1`) and `from_provider`
  (saved/destructive responses; targets `to_user_response`, `to_party_response`,
  `to_party_generation`; optional `boundary_begin`/`boundary_end`).
- `regex.RuleSet{to_provider, from_provider}` storage; `Rule` carries id, name,
  note, targets, boundaries, find/replace/flags, command, `capture_once`, block
  flags, and `older_than`. `Compile/CompileSet` validate targets (no mixed
  sections), flags, boundaries, and older_than; invalid rules are skipped.
- Engine split: `ApplyRequest(text,target,group,age)` + `CommandsRequest` for
  requests, `ApplyResponse(text,target)` for responses. `capture_once` applies
  find to the first match only. Block groups are classified once in
  `prompt.BlockGroup`; `history` includes the last reply and the summary head.
- Wiring: prompt/party/universe call sites use the six targets; reply,
  regeneration, and party paths use response targets; `regex.disabled` is a
  chat-scoped id list (`PATCH /chats/{id}` `regex_disabled`), exposed as
  `regex_disabled` in `SessionInfo`.
- Seeds/cards: `user.config.regex` and card `regex` are the two-section object;
  the shipped `image_tag` moves to `from_provider`/`to_user_response` with
  boundaries and `capture_once`; Direct Chat's setup-strip rule is a
  `to_provider`/`history` rule across all three request targets.
- WebUI: shared `regex-rules-editor` renders two sections with collapsed cards,
  expand/collapse all, badges, enabled/id/name/note header, targets, boundaries,
  flags, capture_once, block flags + `older_than`, and copy/copy-to-section;
  Chat Settings gains a **Regex** tab for per-chat enable overrides.
- Rule writes invalidate open Scroll engines like instruction edits
  (profile/card writes already publish; the chat override notifies settings).

**Verification**
- Go: `gofmt`, `go vet`, `go test ./...`, `golangci-lint run` (0 issues).
- WebUI: `npm run lint:unused`, `npm test` (609 tests), `npm run build`.
- `scripts/docs` regenerated; `scripts/docs -Check` green.

## 2026-11-22 - D-052 next-slice plan (streamed actions + /db)

**Scope**
- Added [plans/stream-actions-and-db.md](plans/stream-actions-and-db.md)
  (proposed, restructured): the inbound/outbound terms and six-channel
  multi-select are retired. Rules live in two separate lists: `to_provider`
  (server-to-provider requests, reactive, never stored; targets
  `user_message`, `party_message`, `party_generation_request`; scope flags
  `instruction`/`lore`/`scenario`/`history` with `older_than`) and
  `from_provider` (provider-to-server saved responses, destructive; targets
  `to_user_response`, `to_party_response`, `to_party_generation`; optional
  boundaries: none = final-only check, set = continuous scan). Rules carry ids,
  notes, `capture_once` in both sections, per-chat enable overrides, and
  collapsed sections with badges and expand/collapse all; boundary gating runs
  `find` on the captured span with a 3 s hard hold and retraction for prefix
  leaks; `/db` writes committed summaries and `/lastreply` targets by message
  type. View-pipeline macros/regex (D-112) and the extension table (D-111) are
  separate. No code changed.
- Linked the plan from D-052, the README remaining-work table, FEAT-08, and
  the original instruction-parse plan. No code changed.

**Verification**
- `scripts/docs -Check` (no generated facts touched).

## 2026-11-22 - D-072 id-only model filtering

**Scope**
- `api.InferMode` classifies an id-only model name (OpenAI `/models` and
  compatible servers): image-generation, embedding, moderation, rerank, and
  audio families are checked before known chat families, provider prefixes
  (`openai/...`, `accounts/.../models/...`) are stripped, and an unknown id
  yields no signal.
- `FilterModelsForType` uses the provider/LiteLLM `mode` first, then inference.
  A catalog with any signal now filters strictly (the old "nothing matched, so
  return everything" fallback is gone, which offered chat models in image
  pickers); a signal-free catalog is still returned unchanged so custom local
  ids keep working, and unknown ids stay in text pickers.
- The connection form shows the model count and **show all** toggle when a
  fetch returned zero matches (previously the status line was hidden), and the
  picker's empty text distinguishes "no models loaded" from "nothing matches
  this type".
- D-072 resolved; tests cover inference, mixed id-only catalogs, strict mode
  filtering, and the unchanged all-unknown fallback.

**Verification**
- `gofmt`, `go vet`, `go test ./src/api`, `go test ./...`,
  `golangci-lint run`, `npm run lint:unused`, `npm test`, `npm run build`,
  `scripts/docs`.

## 2026-11-22 - CMP-07 auth compartmentalization

**Scope**
- `server/src/auth/auth.go` (763) split by responsibility with no behavior
  change: `auth.go` keeps the package doc, constants/errors, the public
  `Account`/`SessionInfo`/`DeviceInfo`/`InviteInfo` shapes, `Account.IsAdmin`,
  and `Manager` + `New`.
- `accounts.go` owns auth mode, account CRUD/authentication, role changes,
  last-admin protection (`EnsureDeletable`/`activeAdminCount`), deletion,
  normalization, and PBKDF2 password hashing/verification.
- `sessions.go` owns access sessions, device/UA/IP attestation, session
  listing/revocation/cleanup, `publicSessionID`, and token hashing;
  `invitations.go` owns invite issue/validate/accept/cancel, the invite
  lookup, and cleanup. `session_tokens.go` (refresh envelopes/rotation) is
  unchanged.
- CMP-07 closed; all auth tests pass unchanged.

**Verification**
- `gofmt`, `go vet`, `go test ./src/auth -v` (11 tests), `go test ./...`,
  `golangci-lint run`, `scripts/docs -Check`.

## 2026-11-22 - CMP-09 tail render split

**Scope**
- Tail markup moved from `last-reply.ts` into `last-reply-views.ts`: committed
  turns with their action row, swipe originals, draft carousels, and
  pending/live boxes are four render functions over a small `TailHost`
  (snapshots + actions).
- `last-reply.ts` (471 -> 312) keeps the store subscription, snapshots, greeting
  swipe, draft select/edit/commit/regenerate, the draft detail window, and the
  tail events (`edit-turn` stays one event with `{turn, text}`); box ordering
  stays in `last-reply-boxes.ts` and the empty-state message in the element.
- CMP-09 closed; no event, prop, or ordering changes.

**Verification**
- `npm run lint:unused`, `npm test` (113 files, 607 tests),
  `npm run build`.

## 2026-11-22 - CMP-08 shell/party render split

**Scope**
- `components/shell-views.ts` now owns the master shell chrome: login gate,
  fault and step-up banners, landing/chat header, workspace/explorer body,
  defaults picker, and the master/child `app-overlays` hosts. `app-shell.ts`
  delegates its `render()` content to those functions and keeps lifecycle,
  routing, commands, and action ownership; the host members it shares are
  public by convention (`_`-prefixed), matching the existing host-view modules.
- `party-manager-views.ts` gained the tabbed panel shell (`renderPartyPanel`):
  header actions, `ui-tabs` strip, roster/reader/picker/settings body, and the
  trigger modal. `party-manager.ts` keeps roster/job/draft state and save
  actions (`setTab`/`generateAll`/`popOut` are the new public adapters).
- `settings-connections.ts` already renders through
  `connection-editor-views.ts`/`connection-form-views.ts` and keeps
  selection/loading/persistence, so no further split was needed; CMP-08 closed.
- No element props, events, or wire behavior changed.

**Verification**
- `npm run lint:unused` (tsc noUnused), `npm test` (113 files, 607 tests),
  `npm run build`.

## 2026-11-22 - GEN-05 typed route helper close-out

**Scope**
- Converted the three remaining clean JSON write resources to the shared `route`
  helper: `state_routes.go` per-row POST/PUT (whole-list response through one
  `stateAfter` read), `image_routes.go` start/regenerate (202 + `{image, job}`),
  and `token_routes.go` `POST /tokens`.
- `stateAfter` replaces the duplicated note-list + toggle read in GET, both
  per-row writes, and DELETE.
- The hand-written `decodeBody` calls that remain are the deliberate exceptions
  now listed in the `route.go` doc comment (auth/account/admin, job starts,
  uploads, guided diagnostics, per-case status/body handlers, the optional-body
  draft commit).
- GEN-05 closed; no route, wire-shape, or status-code changes.

**Verification**
- `gofmt`, `go vet ./src/httpapi`, `go test ./src/httpapi` (state/image/token
  route suites).

## 2026-11-22 - Image placement plan and docs consolidation

**Scope**
- Added [plans/image-history-editing.md](plans/image-history-editing.md) (D-110):
  insert at a point, move/reorder across turns, delete one variant or the whole
  generation, regenerate in place, single/gallery viewer, and group position
  semantics on the real `image.position` scale.
- Indexed the plan under Remaining work; cross-linked the entity-image plan;
  added the D-110 deferred entry and an AGENTS pointer.
- No code changed. This is the stopping-point plan for a clean follow-up
  session.
- Documentation cleanup: D-109 is resolved as the inline `/search` panel; the
  history-browser search, inline panel, image placement, and startup-log notes
  all point at their live implementations/plans.

**Verification**
- `scripts/docs -Check` and the docs link check.

## 2026-11-22 - Inline quick search and startup feedback

**Scope**
- History browser scope is one **This chat / All chats** toggle button (defaults
  to this chat in a session) instead of a two-button group.
- `chat-search-panel` sits between the budget row and history, hidden until
  used: `/search` opens and focuses it, `/search text` opens and searches; it is
  this-chat only, shows up to six hits in a 132px window centered on the best
  match, and a hit closes the strip and centers the turn in main history.
- `virtual-scroller.scrollToIndexCentered` is shared by chat-history focus,
  history-browser focus, and search hits.
- Server startup logs one `startup:` line per phase with elapsed milliseconds
  (defaults, databases, model catalog, companion, profile manager, routes) and
  the final `listening` line includes total startup time. The WebUI logs boot
  module/session timings to the browser console.
- D-109 resolved (the inline panel replaces the earlier mini-overlay idea).

**Verification**
- WebUI command/panel/history tests; Go build; packaged-build smoke of `/search`
  and the inline panel; full `scripts/check`.

## 2026-11-22 - Full-text history search (D-108)

**Scope**
- Chat schema v7 adds the external-content FTS5 index `chat_search` over
  `chatlog` with insert/update/delete triggers and a migration rebuild.
- `storage.SearchChatTurns` runs ranked `MATCH` queries with
  `snippet()`/`bm25()`, filters role/member/origin/timestamp, and returns plain
  snippets plus rune-index highlight ranges; an empty query lists recent turns.
- `chat.Manager.Search` fans out over up to 100 chat DBs (or one chat), merges
  by rank, enriches chat name/speaker, and paginates; `GET /search` exposes it.
- WebUI: the **history browser's existing search field** now runs the ranked
  query (an empty query keeps browsing history), with a **this chat / all chats**
  scope toggle (this chat by default in a session), role/member/origin filters,
  and the same virtual scroller switching between history turns and highlighted
  result snippets. Opened from the explorer, landing and chat menus, and
  Ctrl/Cmd+Shift+F. A same-chat hit clears the query and loads history focused on
  the turn; a cross-chat hit opens the chat and reopens the browser there.
- `modernc.org/sqlite` FTS5 support was verified before relying on it.

**Verification**
- Storage, chat fan-out, and HTTP route tests; WebUI component/shortcut/menu
  tests; packaged-build browser smoke (search, highlights, cross-chat jump,
  chat-scope default, focused history row).

## 2026-11-22 - Documentation cleanup and plan status reconciliation

**Scope**
- `docs/README.md` now indexes plans by state: **Remaining work**,
  **Landed or implemented design records**, **Reference**, and **Archive**.
- `foundation-replan.md` closed; `refactors.md` R1-R4 all landed/closed.
- Retired execution records moved to `docs/archive/`:
  `foundation-consolidation.md`, `priority-audit.md`, `wave-1.md`, and
  `scroll-context-profiles.md` (the last is superseded by `scroll-budget.md`).
  All inbound links were rewritten.
- Status lines refreshed: debugging improvements (error boundary landed, replay
  D-083 open), identity/sharing (only chat bundles D-038 open), entity images
  (D-088 open), instruction/parse (expressions/trackers/scripting remain),
  roadmap (no active sequence), foundation hardening (successor closed).
- `AGENTS.md` points remaining work at `docs/deferred.md` and the feature plans
  instead of a single active sequencing plan.

**Verification**
- `scripts/docs -Check` and full `scripts/check`.

## 2026-11-22 - D-105 storage migration (profile-owned definitions)

**Scope**
- Profile v13 adds `universe` and `universe_character`; universe cards and
  their local cast now live in `profile.db` while images stay under
  `<data>/universes/<name>/images`.
- `defaults/universe` is the read-only shipped catalog: the starter/reload
  picker and `InstallTemplate` copy cards explicitly; `ExportFiles`/`Import`
  project rows for JSON and tar.zst bundles.
- Legacy `<data>/universes/*` folders are imported once
  (`user.config.universe_folders_migrated`), and bundles now carry a
  `universe.json` card plus `characters/` and `images/`.
- Picker follow-up: reload preselects missing entries, the catalog scans the
  template root (imported cards stay listed), and the picker runs from the
  master shell or a popped-out Settings window.

**Verification**
- Go tests/vet/lint and WebUI tests/build; live starter picker and reload on a
  packaged build; full `scripts/check` gate.

## 2026-11-22 - Refactor track: library + overlay tokens (R3 complete)

**Scope**
- R3 (B10) library family: `defaults-picker`, `settings-promptbook`,
  `settings-universes`, and the universe lorebook tab compose `uiStyles` and
  drop exact copies; the override shell now relies on `uiStyles` for `.hint`
  (history/images/context include it).
- Overlays: `login-screen`, `command-help`, `connection-guide`, and
  `prompt-dialog` compose `uiStyles`; the dialog action rows keep only their
  right alignment.
- R3 is complete. Documented deviations: accent/risk/type badges, the
  connections nav row, compact inline-edit/party-manager rows, the trigger
  modal hint, list row templates inside virtual lists, `chat-menu`'s header
  actions, the image-gallery upload row, and label-sized hints.

**Verification**
- WebUI typecheck, 112 test files / 595 tests, production build; full
  `scripts/check`.

## 2026-11-22 - Refactor track: chat design tokens

**Scope**
- R3 (B10) chat family: `chat-explorer`, `chat-lorebook`,
  `chat-options-editor`, `chat-settings`, `context-inspector`,
  `image-inspector`, `party-settings-form`, and `party-trigger-modal` compose
  `uiStyles` and drop exact `.hint`/`.row`/`.actions`/`.badge` copies.
- Deviations kept on purpose: inline-edit/party-manager compact rows, the
  trigger modal's ellipsized hint, the lorebook filter gap, and turn-detail's
  label-sized hint.
- Remaining R3 families: library, ui/overlays.

**Verification**
- Live packaged build: the context inspector's shared action row uses token
  gaps/wrap and its hint takes the document font hint; the chat lorebook opens
  with the shared badge styling.
- WebUI typecheck, 112 test files / 595 tests, production build; full
  `scripts/check`.

## 2026-11-22 - Refactor track: settings design tokens

**Scope**
- R3 (B10) settings family: the settings screens compose `uiStyles` and drop
  local `.hint`, `.row`, and `.actions` copies; `uiStyles` now owns `.actions`
  (`.actions-bar` remains an alias, same narrow-screen rules).
- Deliberate local deviations kept: accent/risk/connection-type badges, the
  2 px connections nav row, backup/scroll action gaps, and the appearance
  `p.hint` margin reset.
- Remaining R3 families: chat, library, ui/overlays.

**Verification**
- Live packaged build: document-level `--ui-font-hint` reaches migrated hints,
  and the shared row uses the token gap/wrap.
- WebUI typecheck, 112 test files / 595 tests, production build; full
  `scripts/check`.

## 2026-11-22 - Refactor track: component directories

**Scope**
- R2 (D-012): grouped the flat `components/` tree into `chat/`, `settings/`,
  `library/`, `ui/`, `overlays/`, and `menu/`; `app-shell.ts`,
  `app-shell-windows.ts`, and the PWA manifest test stay at the root.
- Moves + import rewrites only (including test `vi.mock` paths); no element
  behavior, markup, or state changes.
- Remaining refactors: R3 design tokens, R4 listener consistency.

**Verification**
- WebUI typecheck, 112 test files / 595 tests, and production build; full
  `scripts/check`.

## 2026-11-22 - Refactor track: command bus + shortcuts

**Scope**
- Opened `plans/refactors.md` with the remaining post-foundation refactors and
  audited the replan's B list (most of B1-B9/B11 already landed).
- R1: `state/command-bus.ts` owns the typed `MenuCommand` surface; menu dispatch
  tries the bus before falling back to bubbling events; the master shell
  registers one handler for libraries/settings/users/chat settings/lorebooks/
  context/debug/close-chat/party/activity/compressor.
- `state/shortcuts.ts` maps Ctrl/Cmd+, (settings), Ctrl/Cmd+Shift+L (chat
  lorebooks), and Ctrl/Cmd+Shift+X (context) to the same commands, ignoring
  chat-scoped shortcuts on landing and plain/Alt combos while typing.
  `command-help` lists the shortcut registry.
- Next packets: R2 component directories (D-012, moves only), R3 design tokens,
  R4 listener consistency.

**Verification**
- New command-bus/shortcut tests, menu dispatch tests, WebUI lint/test/build,
  and full `scripts/check`.

## 2026-11-22 - SQLite tuning and idle lifecycle

**Scope**
- Every handle leaves the driver transaction mode deferred; multi-step writes
  call `beginWrite` (`BEGIN IMMEDIATE`), while reads use ordinary SELECTs or
  `storage.BeginRead`/`BeginChatRead` (`BEGIN` + `PRAGMA query_only=ON`) for
  consistent multi-read snapshots. `busy_timeout` (default 5000 ms),
  `foreign_keys=ON`, per-connection `cache_size` (default 8 MiB),
  `temp_store=MEMORY`, and a bounded `mmap_size` (default 16 MB) are
  configurable under `app.sqlite`; the history window's focus lookup shares one
  snapshot with its window query.
- Profile v15 rebuilds `universe_character` with `ON DELETE CASCADE`.
- Idle chat handles checkpoint with `wal_checkpoint(TRUNCATE)` before closing;
  `space.Manager` reaps inactive profiles after `app.spaces.idle_minutes`
  (default 30; 0 disables), never while a request or queued/running job is
  active, and shutdown uses the same checkpoint/close path.
- System settings shows the effective SQLite values and a rough open-DB cache
  budget.
- Added the FTS5 full-history search feature note (D-108,
  `plans/history-search.md`).

**Verification**
- Storage pragma/config tests, cascade test, idle-space reaper test, defaults
  golden, and full `scripts/check`.

## 2026-11-22 - Profile media index

**Scope**
- Profile v14 adds the `media` table and `entitymedia` package; universe covers
  and character avatars now live under `<data>/media/<kind>/<owner>/<batch>/`
  with tags/note/order owned by the rows.
- The universe/character `images` arrays are projections; card/sheet saves no
  longer persist the legacy JSON gallery.
- One-time `media_index_migrated` imports old character/universe image folders
  and clears the JSON; bundles export/import through the index; rename keeps
  paths stable (owner-id based) instead of moving folders.
- Reset clears media rows/files; backups copy `media/`.

**Verification**
- Storage media repo, entitymedia lifecycle/copy/import/replace, gallery
  migration, bundle round-trips, reset, and live packaged image upload/serve.

## 2026-11-22 - Profile reset

**Scope**- `POST /profile/reset` and Settings → Profile: clears chats (DB + image
  folder), universes/characters, promptbook, lorebooks, quick replies,
  universe overrides, universe/character image folders, and the prompt
  snapshot; re-seeds shipped prompt/regex/promptbook presets.
- Connections, APIs, secrets, account/sessions, and non-content UI
  preferences are kept by default; `clear_connections` includes them.
- The reset runs in place on the open space, keeps `defaults_imported`
  absent so the starter picker returns, and keeps prompt seeds applied to the
  live scroll/chat defaults.

**Verification**
- Storage reset split, space reset (seeds/kept connections), and route tests;
  live reset through the UI confirmation and the API (keep vs clear
  connections).

## 2026-11-21 - Foundation replan (analysis, no behavior change)

**Scope**
- Closed `plans/foundation-hardening.md` as landed and opened
  `plans/foundation-replan.md` as the active sequencing plan. The replan is
  evidence-based: it re-measured the tree (209 Go source / 39.3k lines, 182
  WebUI source / 40.9k lines, 167 routes, 29 `route[T]` sites, 124 hand-written
  error bodies) and found a different class of debt than the previous wave.
- The new plan's first waves are lifecycle/integrity (login-limiter eviction,
  chat/job registry cleanup, canonical connection resolution, template-rename
  self-healing, identity/override decision, sparse-patch parity, shared
  parsing/containment), then one mechanism at the screen and handler layers
  (override form shell, error text, connection options, one `/defaults` cache,
  job-start route helper, design tokens), then compartmentalization.
- Reconciled documentation against code: stale plan statuses (active vs
  landed), the old `min_history_turns`/`scroll.blocks`/`min_window` settings,
  the party piggyback and resolved UI gaps, native entity-image support, the
  state-notes entry point, per-chat party membership, tokenizer limits, the
  dice feature, template table status, `chat/party.go` references, the
  560/720 responsive split, and `defaults.json` comment references.
- Recorded the owner's steering notes against each finding (N-01..N-13) in the
  replan, including the session-attestation direction, identity-by-id and
  creation-date UX, content-aware duplicate slots, the scope model for
  overrides, and context-based (not size-based) splits. Added the standing
  **"reuse before adding"** working principle to `AGENTS.md` and the plan's
  packet rules.

**Verification**
- `go build`, `go vet`, `go test ./...`, `golangci-lint run`, `npm test`,
  `npm run lint:unused`, `npm run build`, and `scripts/docs -Check` are green;
  coverage floors pass. The tree already contains uncommitted compact-menu/
  responsive work; the plan records the duplicate-instance review item rather
  than changing it.
- First packets landed the same day: FR-01 removed the verified dead WebUI
  exports/duplicate download helper, FR-03 bounded the login-attempt map
  (expiry + cap + eviction) with unit tests, FR-06A made template sync
  content-first (a renamed folder is re-keyed by display/content instead of
  importing a duplicate; template files are authoritative for content changes),
  FR-04 added one chat registry release path (jobs/queue/targets/dedupe/logs/
  subscribers/unused pools; active work survives a close), and FR-05 routed the
  debug preview and tokenizer through the reply connection gate. FR-06B made
  the universe folder match the name on rename, added `COPY`/`COPY 2` default
  names, and migrated chat/override/character references (validate-first,
  rollback on failure); the universes library gained rename and auto-copy.
  Full `scripts/check` passed. FR-06C closed N-03: template card discovery now
  prefers the canonical-name JSON, then the stable folder key, then
  `character.json`, then a lone file, and a canonical file wins over a legacy
  display-named sibling. FR-08A began N-04: `identity.CreatedAt` decodes the
  date code, universe/character payloads expose a derived `created` date, the
  library/pickers/editors show it, and same-day duplicate errors name the
  conflicting entity and date. FR-08B added promptbook identity (profile v9):
  canonical names, `created_by`/`version`, a space-open legacy name/ref
  migration, canonical-or-display ref resolution, identity-slot copy imports,
  and a promptbook import/export UI. FR-09 consolidated the shared parsing/
  containment helpers (toggles, numeric path/query, `fsutil.Within`) and the
  transport shapes (`ChatTurn` tags, `ChatSummary` direct); profile v10 moved
  the API label into `api.name` and removed the duplicate `APIConfig.Name`.
  FR-10 added one `api/errors.ts` `errorMessage` formatter and replaced 158
  per-site copies across 53 WebUI files. FR-11A added the shared
  `override-views`/`override-domains` field+panel layer and moved history to it
  in both profile and chat scopes; FR-11B added the image descriptors (profile
  and chat scopes, with a custom connection-select control) and the chat
  compression section, so the same labels/help/bounds now render everywhere.
  FR-12 centralized connection option builders in `state/connections.ts` (six
  local builders removed), FR-13 routed every `/defaults` read through one
  cache, and FR-16 collapsed the window-kind list, shared the numeric clamps
  (`state/numbers.ts`), reused `downloadJson`, and made queue/quick-reply
  subscriptions fire on subscribe. FR-14 added the server `startJob`/`finishJob`
  pair (five job handlers) and converted quick-reply, secret, state, and
  gallery-patch writes to `route[T]`. FR-15 shared the character/universe
  extra-lore loop (`character.NormalizeEntries`) and identity stamping
  (`identity.EnsureCanonical`/`KeepCode`). FR-17 finished design-token adoption
  across every screen: type comes from `--font-*`, exact-scale spacing/radii
  from `--space-*`/`--radius*` (including `sharedStyles` itself), so Appearance
  type/density/radius settings reach the whole UI. FR-18 finished the
  `universe-editor` split: character-card CRUD/import moved to
  `universe-characters-tab.ts`, the instruction/scenario rules view to
  `universe-rules-views.ts`, and pure draft/card helpers to
  `state/universe-form.ts` (moves only; tests unchanged; the element keeps
  draft/validation/save + JSON mode). FR-19 extracted the party panel's roster,
  swipe carousels, and committed-turn reader to `party-manager-views.ts`;
  `settings-connections` is now the persistence/selection layer with its nav
  and forms already in view modules. FR-20 moved the pure tail/history
  builders to `last-reply-boxes.ts`/`chat-history-rows.ts` (with unit tests).
  FR-21 moved menu positioning to `menu/position.ts` and buffered typeahead to
  `menu/typeahead.ts`, and the landing header now renders one `<app-menu>`
  (media-query driven) instead of duplicate wide/compact instances. FR-24
  added the shell error boundary (D-098): uncaught errors/rejections log to the
  terminal and show a dismissible banner while the app stays mounted. FR-25
  added the WebUI v8 coverage report and floors (`npm run test:coverage`, run
  by `scripts/check` unless skipped). FR-26 reran the full gate on the clean
  tree and tagged the first release, annotated `v0.1.0`; builds stamp
  `git describe --tags`, so `-version` matches the tag. FR-08C then closed the
  lorebook half of the identity model: user lorebook books use canonical
  `CODE_Display` names, `created_by`/`version` metadata (profile v11),
  display-stripped labels, canonical-or-display target resolution, and a
  space-open migration that renames legacy books, moves their entries, and
  rewrites chat `lorebook.refs`; book import/export is deferred (D-099) on the
  same metadata shape. FR-07 unified the sparse-patch engines:
  `sparse.Merge(stored, values, clear, knownValues, knownClear)` is used by
  chat settings (typed schema) and profile config (open values, validated
  clear domains), with unit tests. FR-03B added non-blocking session
  attestation: a hashed device cookie plus hashed UA and coarse IP prefix per
  session (system schema v2); `SessionWithDevice` reports
  device/UA/IP changes to the sessions list without invalidating the session.
  Rolling tokens/step-up stay deferred (D-100). D-099 then closed book sharing:
  `kind=lorebook` bundles export a user book with metadata and import through
  the promptbook rules (duplicate/update/skip/overwrite/copy with the identity
  allocator); the lorebook screen exports the selected user book.
  FR-22 then split `storage/chatlog.go` by mutation context: the core keeps the
  row type + append/copy paths, with reads, metadata/stale/text edits,
  compression state, ordering, and deletion in `chatlog_read.go`,
  `chatlog_edit.go`, `chatlog_compressed.go`, `chatlog_position.go`, and
  `chatlog_delete.go`. FR-23 split `httpapi/api_routes.go` into API rows,
  connection rows, provider discovery + client info, the model catalog, and
  connection test/health (`api_routes.go`, `connection_routes.go`,
  `api_discovery.go`, `api_models.go`, `connection_probe.go`). Both were moves
  only; the route table and public manager surface are unchanged. D-100 then
  finished session hardening: system schema v3 replaces `sessions` with
  `auth_session` login families and `auth_token` rows; a 15-minute access
  cookie plus a 30-day HMAC-signed refresh envelope rotate on use (30s grace,
  reuse revokes the family, `<data>/session.key` rides in backups), requests
  refresh transparently, and a device/UA/IP risk turns unsafe requests into 403
  `step_up_required` until `POST /auth/step-up` verifies the password and
  rebinds the baseline. The shell shows a verify banner; the sessions list is
  the family view. D-053 then added guided card generation: the universe and
  character libraries send a brief plus a chosen chat connection to
  `POST /guided/card`, which combines the shipped design purpose, the exact
  JSON schema, and the brief, then validates the model's first JSON object
  through `universe.ParseUniverse` / `character.ParseSheet` and loads it into
  the normal editor unsaved (422 `guided_invalid` on unusable output). The
  default character set gained six first-party designs, then moved to iconic
  public-domain/historical figures (Aristotle, Isaac Newton, Sherlock Holmes,
  Winnie-the-Pooh, Ada Lovelace, Don Quixote) to keep the set recognizable
  without rights risk. Those sheets are standalone: attach them to any party;
  neither social universe requires them. `7L7_Tavern` and `7L7_Direct Chat`
  then shipped as generic conversation shells. Their base rules cover staying
  in the fiction, lore accuracy, distinct voices, show-don't-tell physical
  cues, dialogue-forward pacing, continuity, and not devolving; the cast comes
  from the attached party roster (even with party generation off) or a
  scenario-defined group. Tavern scenarios are generic venues plus a masquerade
  with a predefined trio, the Knights of the Round Table, and the Diogenes
  Club; Direct Chat scenarios are relationship modes
  (`first_meeting`, `existing_relationship`, `slow_burn`, `after_hours`,
  `unresolved_argument`, `reunion`). Choosing no scenario now seeds one blank,
  editable greeting, skipped on commit if left untouched. A launch review of
  the remaining shipped cards replaced the CYOA `{{char}}` macro with a plain
  innkeeper, renamed its fantasy scenario, made the CYOA core/format rules
  required, and fixed a TTRPG typo; the long ensemble (LIES) card was left
  untouched. Live verification with NanoGPT (DeepSeek V4.1 Flash and Z Image
  Turbo) exercised setup, secret/API/connection creation, guided universe and
  character drafts, the Knights and Diogenes Tavern scenarios, Direct Chat, the
  no-scenario blank greeting, and image generation. Two issues surfaced and
  were fixed: the API form still wrote the removed `config.name` field (a
  profile-v10 leftover), and scenario greetings rendered `{{user}}` literally;
  greeting seeding now expands `{{user}}`, `{{universe}}`, and `{{self}}`.
  D-096/D-097 then landed: regex rules gained `scope` (`all`/`prompt`/`history`)
  and `older_than` history windows, universe cards carry ordered `regex` rules
  applied before profile rules, a shared `regex-rules-editor` serves Settings →
  Regex and the universe editor's Regex tab, and a new `{{firstnotuser}}` macro
  supports one-to-one cards. Direct Chat collapsed to one generic `direct_chat`
  scenario whose `<direct_setup>` greeting is stripped by a card history rule;
  the LIES card dropped its Star Trek scenario for a generic `custom_ensemble`
  one. Scenario labels are now humanized and the new-chat/chat-settings
  selectors are searchable `ui-select`s with the scenario note as metadata.
  The guided universe chain is recorded as D-103, and refactors are prioritized
  ahead of expressions/TTS: D-028 extracted the menu open-path/hover/typeahead
  state machine into `menu/controller.ts` (`MenuController`, no DOM) with unit
  tests, leaving `app-menu` as the render mirror plus focus/DOM adapter; D-012
  and D-026 remain. Regex commands then generalized image triggers: rules gained
  `command` (with `$1..$n`), `Engine.ApplyOutbound`/`Commands`, a flags
  multiselect and a rule copy action in the shared editor. Direction became a
  multiselect over the actual flows (`outbound_user`,
  `inbound_universe_to_user`, `outbound_party`, `inbound_party`,
  `inbound_universe_to_party`, and the completed
  `outbound_universe_to_party`), with legacy inbound/outbound values expanding
  to all of their channels. Inbound commands run once at send time; outbound
  commands run after the main reply, party replies, universe reactions, and
  their regenerations. The shipped `image_tag` rule (`<image>(.*?)</image>` →
  `/image raw $1`, `outbound_user`) is seeded once into `user.config.regex`,
  and the separate `image.auto` trigger (enabled/every_n/probability/source/
  regex) plus `image.counter` were removed. An optional `Image trigger`
  promptbook preset (the 10-15 detail `<image>` instruction) ships in
  `defaults.User.Promptbook` and is seeded once behind
  `user.config.defaults_seeded`, so users can attach it to any chat and a
  deliberate delete sticks. D-105 records per-profile defaults ownership
  (copy the defaults tree into the profile, reload defaults, reset to
  defaults); D-106 records SillyTavern card import as universe cards with a
  generic `{{user}}`/`{{self}}` chat instruction unless overridden; D-107
  records the `[prefix]_name_[user].json` server-sharing repository naming
  convention for later. `app.sqlite.synchronous` (`full|normal|off`, default
  `normal`) now configures the system, profile, and chat databases, and the
  finalized DB-authoritative D-105 design (profile-owned prompt snapshot,
  starter picker, reload/reset, media index, single lorebook DB) is recorded
  in `plans/profile-definitions.md`. Step 1-3 of that plan then landed:
  profile v12 `profile_defaults` stores the imported prompt snapshot and
  `space.Open` feeds it to Scroll/chat/image/guided and the authenticated
  `GET /defaults`; `GET /profile/defaults/catalog` and
  `POST /profile/defaults/import` expose the shared starter/reload importer
  with a selection payload. The first-load/reload picker then landed in
  `defaults-picker` (all selected by default on first load, reload preselects
  missing entries and offers overwrite, clear/skip; Settings → Profile has
  **reload defaults**), and character templates stopped auto-syncing at space
  open. Full `scripts/check` passed.

## 2026-11-20 - Character template folders match universes; card-regex note

**Scope**
- Character templates now follow the universe folder contract: one folder per
  sheet, card file `<folder>.json` (preferred), `character.json` (fallback),
  or a lone other JSON (legacy), with an ambiguous folder reported instead of
  guessed. `source_key` is the folder name, so renaming the card file no
  longer forks the library row; a legacy `folder/file.json` key is adopted in
  place (same ID, new key). Root-level `*.json` sheets stay supported as
  legacy file-keyed templates.
- Added **D-097**: universe-card regex rules for special tracking conventions
  (capture a card's data format, strip stale tracking blocks from older context
  to save tokens and reduce model confusion). It records the open design
  points (transform scope, ordering vs profile regex, per-scenario overrides,
  card/bundle storage, cache effects) and pairs with D-096's retroactive
  history and structured extraction work.

**Verification**
- Template tests cover the preferred/fallback/legacy names, root-level keys,
  ambiguous-folder warnings, and key adoption on rename (same row, later
  upgrades still in place).
- Full `scripts/check.ps1` green.

## 2026-11-20 - Universe cards default to <folder>.json

**Scope**
- Universe folders now prefer a folder-named card file:
  `defaults/universe/<Name>/<Name>.json`. The legacy
  `<Name>/universe.json` stays a read fallback, so existing folders, tests,
  and archives keep working.
- Writes normalize: `Save` creates `<folder>.json` and edits the existing
  card file in place (legacy folders keep `universe.json`); `Copy` and
  `Import` install `<folder>.json` and remove the copied legacy file;
  folder import accepts `<folder>.json`, `universe.json`, or a single
  root-level JSON (tar archives wrap a folder as `universe_<name>`).
- Bundle archive detection (`universeDirs`) recognizes the folder-named card,
  including the `universe_<name>` wrapper, so exports/imports of new folders
  round-trip.
- The folder name remains only a label; identity is the card's `name` field.

**Decisions**
- Shared pure-JSON cards carry unique names, so naming the file after the
  folder (and the folder after the card) is the default; `universe.json` is
  compatibility, not the convention.

**Verification**
- Loader, save, copy, import, `CardFileIn`, and archive round-trip tests;
  the shipped template tree now loads all 7 universes.
- Full `scripts/check.ps1` green.

## 2026-11-20 - Strict defaults, provenance, and deployment overrides (D-090)

**Scope**
- Shipped `defaults/defines|configs/*.json` now decode strictly: unknown keys
  and type mismatches fail startup with the file and dotted key
  (`configs/app.json: unknown key "app.listn"`). Profile/chat overrides and the
  legacy single-file loader stay lenient. `main` treats a load error as fatal
  instead of silently booting on fallbacks.
- The loader records provenance: every config path maps to the file that last
  set it (`defines/...`, `configs/...`, `override/...`), exposed as
  `Defaults.Sources` and therefore in `GET /defaults`; `state/defaults.ts`
  adds `defaultsSource()` and the Images/Scroll settings label their shipped
  source (replacing the stale `defaults.json` copy).
- `defaults.LoadWithOverride(shipped, <data>/defaults/configs)` layers runtime
  config after the shipped configs. Overrides are strict and limited to
  `app.*` and `user.scroll.*`; a defines group is rejected. Backups and
  restores carry the override directory.
- `docsgen` emits `docs/generated/defaults.md` from the real loader: every
  effective key with its schema type, source file, and one-line value.

**Decisions**
- Fail startup, not degrade: a shipped typo is a packaging bug, and silently
  ignoring it is how a bad value reaches runtime.
- Overrides are configs-only so prompt text stays a shipped artifact; users
  change prompt behavior via promptbook/profile config.

**Verification**
- New tests: strict unknown/nested keys, type mismatch, merge order +
  provenance, override layering/rejection, missing-tree fallbacks, shipped
  provenance, and a golden snapshot of the effective app/scroll config; the
  storage backup test now covers `<data>/defaults`.
- Full `scripts/check.ps1` green; `docs/generated/defaults.md` regenerated.

## 2026-11-20 - Mobile / responsive pass + PWA (D-086)

**Scope**
- Same-bundle responsive rework (no separate mobile routes):
  - `state/viewport.ts` owns the shared breakpoint/pointer decisions
    (`isNarrowLayout`, `isCoarsePointer`, `enterSendsPrompt`).
  - Narrow layouts start one-pane; the party/activity rails become overlay
    drawers with a scrim, a close button, swipe-to-dismiss, and one-drawer
    exclusivity. The prompt splitter and fixed prompt height drop at 720px.
  - The composer becomes a tools row + full-width field + 44px Send at 560px;
    Enter inserts a newline on a touch keyboard and still sends on desktop.
  - `sharedStyles` gains a `pointer: coarse` block (34px controls, 16px
    fields against iOS zoom, 18px checks); form grids fold via
    `auto-fit`/the existing 640px rule.
  - History rows compact below 640px and keep their actions visible; the
    budget bar collapses to bar + totals; settings tabs scroll horizontally.
- Install path: manifest + 192/512/maskable/apple-touch icons, theme and
  install metadata, safe-area padding, `viewport-fit=cover`.
- Landing copy no longer says "from the right" when the columns stack.

**Decisions**
- One bundle: the shell already stacks landing columns and routes by URL; a
  second mobile route set would duplicate every screen.
- Touch-only changes are behind media queries, so the desktop layout is
  untouched.

**Verification**
- New tests: `state/viewport.test.ts` (breakpoint/pointer/Enter decisions),
  `prompt-bar.test.ts` (send button, Enter semantics on fine vs coarse
  pointers), `manifest.test.ts` (installability fields, icons, shell tags).
- A headless 390px run (CDP mobile emulation) checked landing, chat, history
  rows, party drawer, and the Generation workspace visually.
- Full `scripts/check.ps1` green.

## 2026-11-20 - Generation workspace (D-069 / QUAL-07)

**Scope**
- Settings now has one **Generation** tab with shared sub-navigation:
  Connections (providers/APIs/secrets/connections), Global Queue, and Images
  render as panes under a `providers → connections → queue → image defaults`
  flow hint. The panes keep their own components and layouts; Connections keeps
  the master-detail full-height layout.
- `settings-tabs.ts` owns `GENERATION_PANES` and `generationPane(tab)`, which
  maps the old separated tab ids onto the workspace. Deep links keep working:
  `?window=settings&tab=connections|queue|images` opens the workspace at that
  pane, and the old `tab=generation` (Global Queue) still lands on the queue.
- The Settings menu now nests the three panes under **Generation ▸** instead of
  listing them flat, so menu and screen navigation match.

**Decisions**
- Grouping is presentation-only: no pane was rewritten, no permission gate was
  added (all three panes are per-profile), and the connections master-detail
  layout is unchanged.
- The workspace default pane is Connections, the entry point of the flow.

**Verification**
- `settings.test.ts` pins the workspace wiring (legacy deep links, pane
  switching, fill layout only for connections, no pane ids in the top strip);
  the catalog and menu-builder tests cover the aliases and nested items.
- Full `scripts/check.ps1` green.

## 2026-11-20 - Universe character-card authoring (D-089)

**Scope**
- `universe` owns the card file contract: `CreateCharacter`, `UpdateCharacter`,
  `CopyCharacter`, and `DeleteCharacter` write `<folder>/characters/<key>.json`
  for private universes only (templates stay read-only) and reload the folder.
- Identity rules: a created card takes today's date code; the file key is the
  stable card id (allocated from the display name, `-2` on collision) and is
  never renamed, so `(source, source_key)` library imports stay linked while the
  display name changes. A duplicate is a new entity (today's code + next identity
  slot). A manual duplicate name in the folder is a conflict, and saving bumps a
  dotted `version` when the author left it at the stored revision.
- Prose blocks and extra lore reuse the sheet contract: `character.NormalizeEntry`
  is now exported and shared by library sheets and card writes; extra entries
  validate through `lorebooks.Spec.Normalize`. `identity.NextVersion` owns the
  dotted bump.
- Import keeps a card's own identity code on first import (previously a new
  library row always took today's code), so an app-authored card imports under
  the identity it was created with and two cards sharing a display name keep
  distinct slots; hand-authored plain names still get today's code.
- Routes: `POST /universes/{name}/characters`, `PUT/DELETE
  /universes/{name}/characters/{key}`, `POST /universes/{name}/characters/{key}/copy`;
  writes return `{universe, character}` so the client learns the allocated key
  and canonical name.
- UI: the universe **Characters** tab lists cards by display name with version
  and tag badges, per-row edit/duplicate/delete, and import (import-only on
  templates). New/edit opens the shared `<character-editor>` bound to the card
  through `cardToEditorSheet`/`editorSheetToCard`, with `hideImages`, a `title`
  override, and a footer hint; saving/deleting keeps the draft card in step.

**Decisions**
- The key is an opaque stable id, not a name-derived path: renaming a card must
  not break existing imports or party references.
- Duplicate copy stays automatic (next identity slot); choosing a name is a
  later rename in the editor.

**Verification**
- `universe` tests cover create/update/copy/delete, identity + key allocation,
  version bump, entry validation, traversal keys, and template read-only.
- HTTP tests cover the four routes and their 400/404/409 mapping.
- WebUI tests cover the card<->sheet mapping, the authoring surface, and the
  template read-only list. Full `scripts/check.ps1` green.

## 2026-11-20 - Reaction prompt golden tests (GEN-08)

**Scope**
- Confirmed the shared reaction builder is already in place: `reactionPlan`
  covers all five layouts (universe user/party/short and party
  piggyback/short), with one ordered `blocks()` and shared appenders for the
  main reply, reaction wrap, pacing, post, and final instruction.
- Added `reaction_prompt_test.go` golden tests pinning every layout's exact
  block order and the shared wrapping/trim rules. Empty `pre`/`post` pieces are
  now no-ops so an empty plan cannot emit an empty party-post block.
- No layout or prompt-order changes. The remaining switch only encodes each
  layout's order, as the GEN-08 gate requires.

**Decisions**
- Keep the layout switch; revisit only if FEAT-03/04 changes the piece order or
  a third reaction surface appears.

**Verification**
- `go test ./src/chat -run TestReactionPlan` (all five layouts + wrapping).
- Full `scripts/check.ps1` green.

## 2026-11-20 - GEN-07 evaluated: cache-hint wrappers stay separate

**Scope**
- Inspected `chat/prompt_identity.go`: the main payload/reply path and the
  party short-format path are the only two Scroll identity modes. There is no
  third mode and no third cache-entry kind.
- Per the GEN-07 gate, the wrappers were left separate
  (`contextWindowFor`/`contextWindowPartyFor`,
  `applyCacheHints`/`applyPartyCacheHints`) instead of taking a `kind`
  parameter. Added a comment documenting the deliberate duplication and the
  condition for revisiting it.
- Roadmap GEN-07 marked **not planned** with that rationale.

**Verification**
- No behavior change; `go test ./src/chat ./src/scroll` (identity/cache tests)
  and full `scripts/check.ps1` green.

## 2026-11-20 - Shared combobox menu placement (GEN-06)

**Scope**
- `combobox.ts` now fully backs both dropdowns: search filtering, enabled-item
  navigation (first/last/move), open keys, and fixed anchored menu geometry
  (`measureComboboxMenu`/`sameMenuPosition`).
- `ui-multiselect` adopted the shared geometry: its suggestion menu is now
  fixed-positioned/clamped like `ui-select`, with the same outside-pointerdown
  and viewport-change lifecycle. Focus, typing, arrows, Home/End, and Escape go
  through one `openMenu`/`closeMenu` pair; the chip input stays the view.
- `ui-select` keeps its virtual/searchable single-select view on the same core.

**Decisions**
- Suggestion menus must escape narrow panels (including the pick-panel filter
  multiselect), so the multiselect uses measured fixed coordinates instead of
  an `absolute` menu inside the component.

**Verification**
- `ui-multiselect` test asserts the menu receives fixed anchored coordinates;
  existing select/multiselect/pick-panel suites stay green.
- Full `scripts/check.ps1` green.

## 2026-11-20 - Typed route helper: profile, promptbook, lorebook writes (GEN-05)

**Scope**
- Converted the write handlers in `user_routes.go` (PUT/PATCH profile),
  `promptbook_routes.go` (PUT by name), and the lorebook book/entry write
  paths plus the compression preview to the shared `route[T]` helper. Path and
  query parsing still happens before the call, exactly as before; statuses and
  JSON bodies are unchanged.
- The helper now covers 26 of 161 route registrations. Remaining hand-written
  decode blocks are the auth/admin/image/draft paths where cookies, multipart
  bodies, or custom status shapes do not fit the generic decode→call→JSON
  shape.

**Decisions**
- Continue one resource per packet instead of a sweep; each conversion is
  behavior-preserving and independently testable.

**Verification**
- `go test ./src/httpapi` (user, promptbook, lorebook route suites).
- Full `scripts/check.ps1` green.

## 2026-11-20 - Shared gallery generation tail (GEN-02)

**Scope**
- Extracted `generateGalleryImage` in `httpapi/entity_image_routes.go`: one
  Imagine tail (180s timeout, `GenerateEntityImage`, `generated` tag merge,
  prompt-as-note clamp, owning-manager `AddImage` closure, 201 response) shared
  by the character and universe handlers. The entity handlers now only resolve
  the entity, build its `EntityImageRequest`, and pass an add closure.
- Confirms the rest of GEN-02: `imageasset` owns the slice operations
  (`Add`/`Update`/`Delete`/`Promote`) over the shared `[]Asset`, and the route
  file already shared upload/patch/delete/primary/serve shapes. Per-entity
  wrappers remain only where manager signatures differ (id vs name), so the
  optional generic HTTP adapter is not needed.

**Verification**
- `go test ./src/httpapi ./src/character ./src/universe ./src/imageasset`
  (including the Imagine route tests).
- Full `scripts/check.ps1` green.

## 2026-11-20 - State notes child window

**Scope**
- New child window `?window=chat-state&chat=<id>` (`chat-state-window`) renders
  the shared `chat-state-panel` standalone with a title/chat label and a close
  button. It reuses the overlay panel, so autosave, token totals, reordering,
  and the data-change refresh behave identically.
- The in-shell State notes overlay header now offers **open in window**; the
  shell closes the overlay and calls `openWindowFor("chat-state", chatId)`.
- Router: added `chat-state` to `WindowKind`/`kindOf` with a 720×820 window
  size; `ShellWindow` and the child-window render table include it. No tab
  parameter.

**Decisions**
- Reuse the panel instead of forking a second editor; the child window only
  adds the chrome and chat pinning.
- Close uses `window.close()` in a real child window and falls back to a
  `close` event when the element is embedded (tests/preview).

**Verification**
- Router test parses `?window=chat-state&chat=4`; `chat-state-window` tests
  cover the pinned chat, the no-chat hint, and close.
- Packaged-build check: the standalone route shows the panel for chat #1, and
  the overlay's **open in window** opens
  `/default/?window=chat-state&chat=<id>`.
- Full Vitest suite and `scripts/check.ps1` green.

## 2026-11-20 - Editor token counters (D-094)

**Scope**
- `POST /tokens` (space route) counts editor text with an optional connection
  tokenizer: `{text}` or `{texts, connection_id}` → `{tokens, counts, encoding}`.
  It reads only the connection's `model`/`tokenizer` (no provider call) and
  falls back to `cl100k_base`; unknown connections are a 404.
- `state/tokens.ts` resolves the active chat connection (else the remembered
  last chat connection, else default) and caches counts per connection + text;
  `components/token-count.ts` is one debounced counter for a single text or a
  `texts` sum, showing `N tok` with the encoding in its tooltip.
- Counters wired: lorebook entry text + compressed rendering, the entries-pane
  book total, character description/notes/extra lore through the shared entry
  editor plus a Content-tab prompt estimate, and state notes per note + total.

**Decisions**
- Counts come from the server's real tokenizer (the same code the Scroll uses),
  not a character heuristic; totals sum per-text counts so a book estimate
  matches the individual entries.
- The editor connection is best-effort: a landing editor with no chat uses the
  last used chat connection, then the default encoding.

**Verification**
- Go route test covers default counts, a batch, and an unknown connection.
- `token-count` tests cover debounce, summed texts, and empty input (no call).
- Packaged-build screenshots: state notes show a note count and total; the
  character Content tab shows per-section counts and the prompt estimate.
- Full Vitest suite and `scripts/check.ps1` green.

## 2026-11-20 - Unified label help tooltips (D-093)

**Scope**
- New `components/ui-help.ts` (`<ui-help text="…" label="…">`): one tooltip for
  field labels and inline hints. It sits inside the native `<label>` so clicking
  the caption still focuses the control; hovering the label or the `?` shows the
  panel, clicking the caption pins it, and Escape/outside pointerdown closes it. The panel
  is a `popover="manual"` top-layer element positioned with fixed viewport
  coordinates (with a plain fixed fallback), clamped/flipped into view, and it
  never steals focus. Hover ignores form controls, and a `sharedStyles` rule
  keeps a direct `label > ui-help` on the caption row.
- Adopted across the universe and character editors, the lorebook entry editor,
  state notes, chat settings/options, party settings and trigger modal, image
  gallery/inspector, the Settings tabs (Images, Compression, Scroll, Generation,
  History, Appearance, Profile, Regex, Quick replies, System, Users, Account),
  connection and secret forms, promptbook, history browser, chat explorer,
  login, debug image lab, and debug terminal.
- The library shell's detail-heading prop was renamed `title` → `heading`, so
  the host element no longer gets the useless native `Universe: …` tooltip.

**Decisions**
- One component and one panel style instead of per-screen tooltips; existing
  hint spans either became the tooltip text or stayed as short inline hints.
- Tooltips are opt-in per field (real copy), not auto-generated from labels.

**Verification**
- `ui-help` tests cover closed-by-default, label hover open/leave close, click
  pin/unpin, Escape, and outside click.
- Packaged-build screenshot: universe fields show `?` icons, the native
  whole-panel tooltip is gone (`title` null), and clicking `created_by` opens a
  readable top-layer tooltip with upgrade semantics.
- Full Vitest suite and `scripts/check.ps1` green.

## 2026-11-20 - Prompt bar: Notes button

**Scope**
- The prompt bar's left column now stacks the post menu (`… ▾`) and a **Notes**
  button directly beneath it; the button dispatches the same `open-chat-state`
  event that the menu item used to.
- The **State notes** item and its separator were removed from the post menu, so
  the overlay has exactly one entry point. The tools column bottom-aligns both
  buttons and the Notes button shares the menu's width; it is disabled without
  an active chat.

**Verification**
- Packaged-build screenshot: `Notes` sits directly below `… ▾`, the open menu
  starts at **Select posts to delete**, and clicking the button opens the State
  notes overlay.
- Full Vitest suite and `scripts/check.ps1` green.

## 2026-11-20 - App menus render in the top layer

**Scope**
- `app-menu` dropdown panels are now `popover="manual"` elements promoted to
  the browser top layer, so an ancestor's `overflow: hidden` cannot clip them
  and no sibling stacking context can paint over them. The prompt-bar drop-up
  menu was previously clipped by the chat column's `overflow: hidden` and
  showed only its rightmost sliver (the State notes entry was invisible).
- Panels are positioned with fixed viewport coordinates measured from their
  anchor (`adjustPanels`), keeping left/right alignment, drop-up placement,
  submenu opening, and viewport clamping; the `align-right`/`up`/`submenu`/
  `flip-*` classes are retained for semantics.
- `showPopover()` runs in `updated()` before the positioning pass, with a
  fallback for browsers/tests without the API; outside-click/Escape/scroll
  dismissal is unchanged because the panel stays in the component's DOM tree.

**Decisions**
- Top layer rather than another `z-index`: menus should survive any clipped or
  transformed ancestor, not just this composer.
- `manual` popovers (not `auto`) so the menu subsystem keeps owning hover/click
  dismissal and the compressor's custom row never auto-closes.

**Verification**
- Packaged-build screenshots: the prompt menu opens complete over the chat and
  party rail, the Global menu and its Settings submenu layer correctly, and the
  State notes overlay opens from the Notes button.
- `app-menu` test asserts panels carry `popover="manual"`; menu/chat-menu/
  landing-menu suites and `scripts/check.ps1` green.

## 2026-11-20 - Universe rules and scenarios: compact header + collapse

**Scope**
- The universe editor's instruction and post-instruction cards are now one
  compact header row per rule: collapse chevron, `rule name` and
  `note / summary` fields side by side, the **Required/Toggled** mode button
  (replacing the `required` checkbox), the **default toggle** checkbox, then
  move/delete actions. The instruction textarea sits below the header.
- Required rules disable the default toggle (required always wins); the mode
  button carries `aria-pressed` and an explanatory tooltip, and switching back
  to toggled restores the default toggle.
- Each rule collapses to its header (name/note remain editable), and the
  section head gained **collapse all / expand all** immediately left of
  **+ add**. A card opens with every rule collapsed; rules added during the
  session start expanded.
- Instruction bodies auto-grow to their content height (capped at 320 px, after
  which they scroll) instead of a fixed three-line box, and re-measure on
  width changes (the library splitter) rather than clipping.
- Scenario cards follow the same pattern: name/note moved into the header row
  with a collapse chevron, the instruction/post-instruction/image-style/
  greeting body sits below, the section head has **collapse all / expand all**
  next to **+ add**, and cards open collapsed (new scenarios start expanded).
- Collapse state is view-only (`_collapsedRows`, keyed `<kind>:<index>` over
  instructions, post-instructions and scenarios), reset when the selected card
  changes; it follows a card through move/remove, and save semantics are
  unchanged.

**Decisions**
- Keep the JSON contract untouched: `required`/`default_toggle` still ride the
  card, the editor only changes their controls.
- The mode button reads as the rule's kind (Required vs Toggled) instead of a
  checkbox whose meaning ("always on") was easy to miss.

**Verification**
- `universe-editor` test mounts rules, asserts the header fields, the
  Required/Toggled labels, the disabled default toggle, collapsed-on-load,
  expand-all/collapse-all, a single-rule collapse that follows a move, an added
  rule starting expanded, and the textarea height cap helper; a scenario test
  covers collapsed-on-load, expand/collapse all, single collapse, and a newly
  added scenario starting expanded.
- Screenshot checked against a fresh packaged build (CYOA card): rules and
  scenarios load collapsed with `expand all`, expanding fits one-line bodies, a
  24-line instruction grew to the 320 px cap with its own scrollbar, and
  scenarios reveal instruction/post/image-style/greetings on expand.
- Full Vitest suite and `scripts/check.ps1` green.

## 2026-11-20 - Character sheet: trigger badges on section headers

**Scope**
- Character Content sections no longer render a metadata-only row inside the
  editor. The shared `lorebook-entry-editor` gained `hideHead`, and
  `character-editor` now places the trigger summary (`every turn`, `N keywords`,
  `N% chance`, `always on`) and the transient badge right-aligned in the
  Description/Notes `.section-head`, next to the existing static/transient hint.
- Extracted `state/lorebook-summary.ts` (`lorebookMatch`,
  `lorebookTriggerSummary`) so the entry editor and the character sheet compute
  the same summary; the entry editor's local copies were removed.

**Decisions**
- Badges belong to the sheet header here because the character sections are
  content cards with a descriptive head; lorebook entries keep their own head
  (name + badges) since they have no section wrapper.
- The summary is still derived from the spec on every render, so edits in the
  collapsed trigger block update the header immediately.

**Verification**
- `character-editor` test asserts the Description section head carries the
  calculated badge and the nested entry editor has no `.entry-head`.
- Screenshot checked: `Description … [every turn]`, `Notes … [1 keyword] [transient]`.
- Full Vitest suite and `scripts/check.ps1` green.

## 2026-11-20 - Data-change bus for editors and pop-out windows (D-095)

**Scope**
- New `webui/app/src/state/changes.ts`: `publishChange(domain, detail?)` emits
  locally and posts `DATA_CHANGED {domain, detail, source}` on the shared
  BroadcastChannel; `subscribeChange(domain | domains, handler, {remoteOnly})`
  refreshes subscribers; `isLocalChange`/`changeVersion` support diagnostics.
  Remote messages re-emit locally and are never re-broadcast, and a failing
  subscriber cannot break the rest.
- Domains: `promptbook`, `characters`, `universes`, `lorebook`, `state`,
  `chat-settings`, `connections`, `quick-replies`, `profile`.
- Writers publish after commit: promptbook save/delete; character
  create/update/delete/import/reload; universe save/copy/delete/reload;
  lorebook entry save/toggle/delete, book clear/create, and attachments; state
  save/toggle; chat settings toggles/refs/scenario/name; history/images
  overrides; connections; quick replies; profile PATCH.
- Subscribers reload the matching surface: chat settings (promptbook and
  chat-settings domains), chat history/images panels (chat-settings, respecting
  unsaved overrides), promptbook library, character library list, universe
  library list, chat/global lorebook (reload book/list), state panel (skips
  when locally dirty), connection reactor, quick-reply cache, profile cache,
  and app-shell (refreshes chat info/turns/images, characters, and the
  no-connection hint).
- Removed the ad-hoc `CONNECTIONS_CHANGED`/`CHARACTERS_CHANGED`/
  `QUICK_REPLIES_CHANGED`/`CHAT_SETTINGS_CHANGED` sync types plus the
  `chronicles:promptbook-changed`/`chronicles:connections-changed` window
  events they duplicated.

**Decisions**
- One bus, not per-feature messages: the domain is the invalidation key, so a
  new editor only picks a domain instead of inventing another event.
- Pop-outs are first class because the transport is the existing
  BroadcastChannel; every window loads the same module and subscribes in the
  element lifecycle.
- `remoteOnly` is the default posture for writers: they already updated their
  own state, and a reload could clobber unsaved edits (history/images panels
  and the state panel also guard on their dirty flags). app-shell accepts local
  changes because it is a reader.
- `source` is generated per window, so pop-outs never process their own echo;
  the optional source parameter exists for relays/tests.

**Verification**
- New `state/changes.test.ts` covers local notify + broadcast payload,
  remote-only filtering, per-domain subscription, channel delivery, unknown
  domains, version increments, and subscriber isolation.
- Full Vitest suite (500 tests) and `scripts/check.ps1` green; cross-window
  behavior checked with two CDP tabs (chat-settings rename and a lorebook
  toggle refresh in the other window).

## 2026-11-20 - Editor cleanup: universe preview, lorebook gate, state overlay

**Scope**
- **Universe library:** removed the `Card contents (character cards)` preview that
  `settings-universes` rendered under the editor on every tab. Character cards
  now exist only on the editor's **Characters** tab (no duplicate import list,
  no dead CSS or `importCard` path).
- **Lorebook entry editor:** removed the duplicate `enabled (gate only)`
  checkbox. The entry row's leading switch is the one gate; the editor still
  shows the disabled/transient badges and explains the row switch in its hint.
- **Prompt bar:** the drop-up menu now sits left of the composer (before the
  textarea) instead of between the composer and Send.
- **State notes:** moved out of the Chat Settings tab strip into its own overlay
  (`app-overlays` kind `chat-state`, wrapper header + backdrop dismiss), opened
  from the new **State notes** item at the top of the prompt bar menu. Chat
  Settings tabs are now General / Images / History; `ChatSettingsTab` and
  `chatSettingsTab()` no longer accept `state`.

**Decisions**
- The universe preview was a pre-tab leftover; deleting it beats keeping two
  import paths. Character import stays on the Characters tab.
- The lorebook gate stays on the row because it is a scan/selection affordance;
  the editor is about the entry's content and triggers.
- State is an overlay rather than a tab because it is a quick, repeated edit
  surface; the prompt-bar menu is the nearest persistent control. The existing
  panel is reused as-is (the editor redesign is D-092).

**Deferred**
- Added D-091 (Chat Settings General promptbook attach picker + live refresh),
  D-092 (state notes row layout, reorder instead of order field,
  volatile/transient presentation, autosave, token counts), D-093 (tooltips and
  terminology such as "model-writable"), D-094 (editor token counters for
  lorebook/character/state), and D-095 (one client change-propagation bus for
  editor writes). Mapped them in the roadmap deferred map.

**Verification**
- New tests: lorebook editor no longer renders the enabled control and keeps
  the row-switch hint; Chat Settings tabs exclude State. Full Vitest suite and
  `scripts/check.ps1` green; universe/state screenshots checked.

## 2026-11-20 - Reply E2E smoke rewritten for the tail-in-scroller layout

**Scope**
- Replaced `scripts/e2e/ui-reply-smoke.mjs` (which still queried `reply-tray`,
  `.row .turn`, and old API shapes) with a current-DOM smoke: it resolves the
  live universe/scenario (ui-smoke may copy/rename the shipped card), pins the
  browser tab to the shell, commits the greeting carousel, sends from the
  prompt bar, waits for the streamed main reply on the server-side draft, and
  commits it from the tail. It then swipes the tail, waits for a second
  variant, commits it, checks the chat-settings tab strip, exercises
  Global → Settings → History through the shared menu helpers, and streams a
  native KoboldCpp reply on a second chat.
- `menu.mjs` now selects the non-`.more` app-menu: the chat header's new
  compact More menu is the first `app-menu` in the host, so the old helper
  would have opened the wrong bar.
- The advisory CI job runs both smokes
  (`scripts/e2e/run.sh --require-browser --reply`); `run.ps1`/`run.sh` comments
  no longer call the reply smoke stale.

**Decisions**
- Reply text is asserted on `GET /chats/{id}/groups` (draft variants) instead
  of `textContent`: rich-text renders inside its own shadow root, so text
  content traversal silently misses it. Structure (carousel, commit, tabs)
  stays a DOM assertion.
- The smoke discovers a universe + scenario with first messages rather than
  hard-coding CYOA: the landing smoke saves a private prefixed copy
  (`7L7_CYOA`), so the shipped name is not guaranteed after it runs.
- Regeneration waits for `variants.length >= 2` before committing so the test
  cannot commit the old variant.

**Verification**
- `scripts/e2e/run.ps1 -Reply` → `UI SMOKE OK` and `REPLY UI SMOKE OK`
  (greeting commit, OpenAI stream, swipe variant, settings deep link, Kobold
  stream).
- D-085 resolved; D-010 still tracks making the job blocking with a pinned
  browser image. `scripts/check.ps1` green.

## 2026-11-20 - Menu accessibility, chat-header overflow, compression field check

**Scope**
- **Menus (D-025):** `app-menu` is now a proper WAI-ARIA menubar. Root items
  share one roving tab stop; ArrowLeft/Right move between roots (wrapping),
  Home/End jump to the boundaries, and ArrowDown/ArrowUp open a dropdown with
  focus on its first/last enabled item. Inside panels, Home/End move to the
  first/last item and a buffered prefix (600 ms) jumps by typeahead; the buffer
  resets when focus moves from the menubar into a panel. `Tab` dismisses the
  menu; panel items are `tabindex="-1"`; wrappers are `role="none"`; menubar
  items show a focus-visible ring; the menubar carries `aria-label`/orientation.
- **Chat-header overflow:** the five action buttons (Chat settings, Context,
  Lorebooks, Party panel, Activity panel) collapse into a **More ▾** app-menu
  below 1120px. Both renderings exist in the DOM (CSS chooses one), so the
  commands and the `activeChatId` disabled gate cannot drift; the More menu
  reuses the same `menu-select` dispatch.
- **Compression config:** verified end-to-end that `force_tokens` and
  `drop_consecutive` are already part of the shipped compression block
  (`defaults/configs/app.json app.compression.server`), the profile override
  (`user.config.compressor.server`), the resolved worker config, the sidecar
  request body, and the Python companion's `compress_prompt` call — with wire
  tests. Labels now name LLMLingua-2 explicitly and the docs state that the
  service rebuilds the provider per scan, so saves apply without a restart.

**Decisions**
- Typeahead is scoped per open menu instead of one global buffer: typing "s" in
  the menubar then "n" in a panel must not search for "sn".
- The overflow uses a CSS breakpoint rather than measured overflow: the chat
  toolbar's item set is fixed, and keeping both renderings means keyboard,
  tests, and command dispatch all exercise the same items. Landing's five root
  menus keep wrapping (they already stack below 760px).
- `Tab` closes instead of trapping focus: a menubar is a single tab stop, not a
  modal.

**Verification**
- New `app-menu` tests: roving tabindex, wrapped arrows + Home/End, ArrowDown
  first item, ArrowUp last item, panel Home/End, per-menu typeahead, panel
  `tabindex="-1"`, Tab dismissal. New `chat-menu` tests: five actions mirrored
  in More, commands dispatch from More, chat-only items disabled without a
  chat. Full Vitest suite green; `scripts/check.ps1` passes.

## 2026-11-20 - Media rail row controls, Settings → Profile groups, anchored popover

**Scope**
- **Media rail:** the header now carries explicit **expand all** and **collapse
  all** image-row buttons (each disabled when its state is already applied)
  beside the rail collapse and pop-out controls. Collapsing the rail no longer
  removes them: the collapsed bar still shows the count (as the rail expander),
  both row buttons, and pop-out, so the global image-row preference is
  reachable in every state.
- **Settings → Profile (D-066):** the tab is grouped into Identity, New chats
  (default characters + promptbook attachments), Prompt grouping, Party and
  connection defaults (the shared profile-mode form plus the shipped-base
  preview), a read-only Scroll and cache summary, and Account and sessions,
  each with inline help. The Scroll tab remains the single editor for
  grouping/cache/budget; Compression no longer duplicates the turn-grouping
  field. One sticky save writes name, note, defaults, grouping, party, and
  connection keys through the serialized profile queue.
- **`ui-popover` (D-068):** a new shared primitive renders an anchored,
  dismissible panel for text or actions that should not join page layout. It is
  fixed-position (rails and scrollers cannot clip it), clamps and flips
  vertically against the viewport, clamps horizontally, focuses itself for
  Escape, and emits `popover-close` on outside pointerdown/Escape/`requestClose`
  while the owner keeps `open` and `anchor`. The party panel's committed-turn
  list uses it instead of expanding rows in place (the rail no longer reflows
  or loses the reader's scroll position), and the UI kit gained a demo section.

**Decisions**
- Two explicit row buttons beat one state-dependent toggle: the user asked for
  a collapse-all control specifically, and a disabled button states the current
  preference better than a swapped glyph.
- The Profile tab documents scroll/cache instead of editing it: two owners for
  the same keys is the drift the Scroll tab was introduced to prevent. The
  summary resolves stored overrides over shipped defaults and shows the
  inheritance rule (empty/0 = inherit).
- Popover state stays with the consumer (`open`/`anchor`), so the primitive is
  reusable for quick actions without a second close model; the panel is
  measured after render and repositioned on resize/scroll instead of closing.

**Verification**
- New tests: `media-rail` (collapsed header keeps both row buttons + pop-out,
  docked/expanded variants, pop-out event), `settings-profile` (section legends,
  scroll summary inheritance/override), `ui-popover` (dialog/slots, closed
  render, Escape and outside-click `popover-close`, focus). Full Vitest suite
  green (94 files / 485 tests) and `scripts/check.ps1` passes.

## 2026-11-20 - Data structure: `templates/` → `defaults/` (defines vs configs)

**Scope**
- Renamed the shipped tree to `defaults/` and split the single `defaults.json`
  by intent: `defaults/defines/instructions.json` (party/universe generation
  prompts, pacing, image textgen) and `defines/formatting.json`
  (instruction-grouping delimiters, party post wrap) hold text the server
  pastes into prompts; `defaults/configs/app.json` (listen/port, companion,
  compression) and `configs/scroll.json` (grouping, cache lifecycle, budget)
  hold values the server reads as settings. `defaults/universe/` and
  `defaults/character/` stay where they were, now under the same tree.
- `defaults.Load` accepts a directory: `LoadDir` deep-merges `defines/*.json`
  then `configs/*.json` (alphabetical inside each section) and decodes once.
  A single JSONC file is still accepted for fixtures/one-off tests; a missing
  path still boots on the built-in fallbacks.
- `defaults.Path()` resolves `<exe>/defaults`, then `./defaults`,
  `../defaults`; the `-defaults` flag / `CHRONICLES_DEFAULTS` now name the
  directory. Universe/character default roots, the packaging scripts, the E2E
  harnesses, and the shipped-tree tests moved with it.
- Runtime databases stay in the existing `data/` directory: `data/` is live
  state and `defaults/` is shipped read-only content, so the rename
  deliberately does not touch `-data`.

**Decisions**
- Split by lifetime, not by JSON section: a value is a *define* when changing
  it changes model behavior and a *config* when it changes server behavior.
  Both decode into the same `defaults.Defaults`, so no caller learns which file
  supplied a value.
- Keep merge order defines → configs so a config file can always win if a key
  ever straddles the line; slices replace (as before) so pacing lists and
  delimiter sets are atomic.
- Deferred validation/provenance and a deployment override directory to D-090
  and `docs/plans/data-structure.md`; Phase 0 is the structural move only.

**Verification**
- `defaults` tests: merge order (configs override defines, unset keys survive),
  missing-section fallback, and the shipped tree parses through `LoadDir`;
  `jsonc` parses every shipped file; universe/character template tests load the
  moved roots. `scripts/check.ps1` green.

## 2026-11-20 - Lorebook and universe editor cleanup

**Scope**
- Lorebook entry editor now presents **peer trigger methods** — turn cadence,
  keyword search, score match, probability — instead of nesting BM25 under
  keyword. **Score match** contains the BM25 block (enabled + k/b/top K), the
  **RRF** constant, and the reserved **vector retrieval** fields (threshold,
  max results). The scan window/cooldown stay with keyword search and are
  labelled as shared by both matchers.
- Entry rows in the lorebook pane carry a **leading enable switch**
  (`pick-panel` `PickItem.toggle`, styled inside `virtual-list`) that emits
  `toggle` without selecting the row; the transient flag remains a right-side
  badge. `chat-lorebook.toggleEntry` flips `enabled` via the entry PUT and
  reloads the book.
- **Clear/delete book** moved out of the entry editor into a ⋯ menu in the
  entries-pane header; the entry editor is now only about the entry.
- Universe editor form tabs are **General | Lorebook | Images | Characters**:
  the tagged gallery moved to Images, examples are a collapsed block on
  General, and Characters lists the read-only `characters/<key>.json` cards
  with **import into library**. Bundles/bulk amenities recorded as D-088
  (image import/editing) and D-089 (character-card authoring).

**Decisions**
- Keep the persisted matcher schema (`match.keyword`, `match.score_match.BM25`,
  `match.score_match.vector`); only the editor groups it by intent, so existing
  cards and the engine are untouched.
- A disable switch is a row affordance, not a selection: clicking it must not
  open the entry editor, which is why `pick-panel` stops propagation.
- Importing a universe character card is safe for template universes (it copies
  into the profile library), so the action is shown whenever the card exists.

**Verification**
- New/extended tests: `pick-panel` leading toggle (switch role, no select),
  `lorebook-views` entry row toggle/badges, entry-editor peer-method structure,
  universe-editor Images/Characters tabs + collapsed examples + card import
  row. Full Vitest suite green.

## 2026-11-20 - Chat surface cleanup: menus, budget row, party settings groups

**Scope**
- Removed the **Image lab** menu entries from the landing menu and the chat
  **Global** dropdown; the lab remains the Debug window's **Images** tab, so
  there is one entry instead of three. `imageLabItem` is gone from the menu
  builders.
- The compact **budget bar** moved out of `chat-history` into its own row in
  `chat-workspace`, directly above the history panel. The workspace subscribes
  to the store and re-renders only when the budget identity changes; the history
  component no longer imports `budget-bar`.
- Party settings reorganized into three sections: **General** (enabled, party
  text shown in, sort), **Party generation** (connection + method first, chain
  limit, collapsed instruction sets), **Universe generation** (connection +
  method first, pacing, volatile state notes, collapsed instruction sets).
  Instruction sets collapse under one summary per group.
- **One connection per generation group**: a party response exists either
  single or grouped, so the single/group/`group_connection` trio is replaced by
  one selector that writes the same id to `party_response_connection` and
  `party_generation_connection` and pins `group_connection: "party"`. The
  universe group keeps its own connection (separate reaction calls).
- Settings → Profile drops the duplicate "Default party connections" fieldset;
  the shared form's connection select now edits `user.config.connections`
  defaults, and profile mode no longer renders dead save/cancel buttons.
- The form grid is container-agnostic (`repeat(auto-fit, minmax(min(100%,
  170px), 1fr))`) so the narrow party rail collapses to one column instead of
  clipping selects; controls are `width: 100%; min-width: 0`.

**Decisions**
- Keep the persisted keys (`party_response_connection`,
  `party_generation_connection`) so existing chats/profile data still resolve;
  only the editor collapses them into one value. `chatPartyPatch` normalizes
  `group_connection` to `party` when a connection is chosen.
- Method wording now states the call shape: grouped (one call), individual
  (concurrent), individual (turn based); universe: user (inline, no extra
  call), grouped, individual (per member).

**Verification**
- New `party-settings-form` tests (three sections, connection+method first, one
  connection select per group, collapsed instruction sets, volatile switch
  placement, no dead buttons in profile mode); `landing-menu` labels test
  updated; `settingsDraft`/`profilePartyPatch` behavior covered by existing
  party tests.
- Visual check against the packaged build (party settings screenshot) plus DOM
  assertions that the budget row sits above `chat-history` and the menus no
  longer list Image lab.

## 2026-11-20 - Dropdown rows own their styles (`ui-select-option`)

**Scope**
- `ui-select`'s virtualized option lists render through `virtual-scroller`, so
  the component's `.option` CSS never reached the rows: they appeared as
  native content-width buttons (white boxes that could overflow the menu). Rows
  now render through **`ui-select-option`**, a component that owns its own
  shadow styles and is used by both the virtual and plain paths.
- Row invariants: `width:100%`, `min-width:0`, `box-sizing:border-box`, a
  flex main column (`flex:1 1 auto`) with ellipsized label/meta, fixed-size
  icon, and a badge capped at `max-width:40%` that also ellipsizes — so extra
  elements in the row cannot overflow the menu.
- `role="option"`/`aria-selected` stay on the row **host** (inside the
  scroller's shadow root but still in the listbox's flat tree); the inner
  button is presentation-only with `tabindex="-1"`.
- `ui-select` keeps only container CSS (`.options`, `.empty`) and passes
  label/meta/icon/badge/selected/active/disabled as properties; hover and
  active states live in the row component.

**Decisions**
- A component rather than inline styles: the repo's rule for virtualized rows
  is that the row owns its presentation, and inline `style` strings would not
  carry hover/selected states.
- Do not disable virtualization for short lists: that would only hide the bug
  for the activity rail while leaving the model picker broken.

**Verification**
- `ui-select` tests updated to query `ui-select-option` hosts and their shadow
  labels, plus host `role`/`aria-selected`; 6 tests pass.
- Visual check against the packaged build (activity rail image picker): rows
  fill the menu, the selected row uses the accent tint, and a long connection
  name truncates with an ellipsis while its meta line stays inside the row.

## 2026-11-20 - Companion port clarity (browser TLS on 8099)

**Scope**
- The companion now recognizes a TLS ClientHello (`0x16 0x03`) before the HTTP
  parser sees it: it answers JSON `400 {"error": "... plain-HTTP compression
  sidecar ...", "hint": "open the chronicles-server web UI port ..."}`, logs one
  rate-limited warning, and closes. Browsers still report
  `ERR_SSL_PROTOCOL_ERROR` (they reject the non-TLS reply), but the console is
  no longer filled with `code 400, message Bad request version` and binary
  request dumps.
- `log_message` sanitizes non-printables and caps the line length, so any other
  malformed traffic cannot dump raw bytes into the server log.
- `GET /` returns a small info document (service, protocol, endpoints, hint)
  instead of a bare 404, for anyone who opens the sidecar in a browser.
- Binding the companion to a non-loopback host now logs a warning: it has no
  auth or TLS.
- Docs: `companion/README.md` gains a **Ports** section (8099 = sidecar, the UI
  is the server port) and `docs/deploy.md` maps the browser errors to the
  mistake.

**Decisions**
- Do not try to speak TLS on the companion port: it is a loopback sidecar, and
  the correct guidance is "use the server port". Adding TLS would widen the
  surface for no benefit.
- Rate-limit the notice to one per minute instead of one per connection: a
  browser retries handshakes and would otherwise flood the log.

**Verification**
- Python tests: `GET /` info, and a raw `0x16 0x03` handshake gets a 400 JSON
  body containing "compression sidecar"/"web UI" (11 tests pass).
- Manual probe against a scratch server: clean 400 response and a single
  warning line.

## 2026-11-20 - Companion setup in the binary (no PowerShell policy)

**Scope**
- `companion.RunSetup` + `-companion-setup` / `-companion-setup-check` on
  `chronicles-server`: probes interpreters (version + `import llmlingua`),
  prints the table for `-check`, creates the venv with a discovered Python or
  with uv (`-companion-uv`), installs the CPU/CUDA requirements, and verifies
  `import torch, llmlingua`. Flags: `-companion-venv`, `-companion-force`,
  `-companion-skip-verify`.
- The Windows package now writes `setup-companion.cmd` at the package root: a
  double-click wrapper around the binary flag. Windows disables PowerShell
  scripts by default, so the previous `.ps1`-only path was a poor deployment
  story; `companion/setup-windows.ps1` and `setup.sh` remain for development
  checkouts.
- Cleanup: interpreter probes no longer set `PYLAUNCHER_ALLOW_INSTALL=0` (its
  presence, not its value, enables the py launcher's Store/winget install);
  the variable is stripped from the child environment instead.

**Decisions**
- Setup logic lives in Go, not a script: it is signed with the binary, works
  under the default execution policy, needs no elevated shell, and shares the
  interpreter rules with startup.
- The Go installer stays explicit (no silent auto-install during normal boot);
  a user must run the flag, so a server start never downloads 300 MB of wheels.

**Verification**
- `TestPlanSetup` (ready venv, force, supported/unsupported interpreters, uv
  fallback and explicit `-companion-uv`, CUDA index, dead launcher flags),
  `TestEnvWithout`, `TestVenvPythonPath`.
- Manual: `-companion-setup-check` reported the repo venv ready (exit 0) and a
  missing venv as not ready (exit 1); `-companion-setup -companion-uv` built a
  Python 3.12 venv from uv's cache, installed CPU torch/llmlingua, and passed
  the import check; a second run reported "nothing to do". The same flow was
  run through the packaged `setup-companion.cmd` in `builds/windows-amd64`
  (no execution-policy change), and its check then exited 0.

## 2026-11-20 - Windows companion Python setup and interpreter resolution

**Scope**
- `companion/setup-windows.ps1`: diagnoses and builds the companion venv —
  probes `py -3.12/-3.11/-3.10` plus PATH interpreters, **verifies the reported
  version** (a misregistered launcher can answer `-3.10` with 3.13), requires
  64-bit, prefers one that already imports `llmlingua`, creates an isolated
  `companion\.venv`, upgrades pip, installs requirements from the CPU torch
  index (`-Cuda` for CUDA), and verifies `import torch, llmlingua`. `-Check`
  prints the interpreter table; `-Force` recreates; `-VenvDir` relocates.
  `companion/setup.sh` is the Linux/macOS equivalent.
- `companion.ResolvePython` (Go): the server picks the interpreter the same way
  at startup (explicit config → venv → import-checked Python → newest
  supported → first interpreter that answers) and logs a one-line remediation
  when nothing imports. `Config.PythonArgs` carries launcher flags such as
  `-3.12`; the packaged `companion/` now ships both setup scripts.
- Python-side guard: `readiness()` checks `sys.version_info` before the import
  and appends a wheels hint for 3.13+, so a not-ready companion explains an
  unsupported interpreter instead of only a missing module.
- `companion/requirements.txt` now bounds `llmlingua`, `onnxruntime`,
  `transformers`, `accelerate`, and `numpy` to the ranges the companion is
  tested against (torch stays unpinned; the setup scripts choose the index).
- Installer note: **D-087** records a bundled Windows bootstrapper (embeddable
  Python + prebuilt CPU venv, Inno Setup/MSIX with repair) and its size/signing
  trade-offs. Backup paths documented: `-Uv` (uv downloads a managed Python,
  no admin), portable Python + `app.companion.python`, a remote sidecar under
  WSL/Docker/another host via `compressor.server.endpoint`, and the always-on
  heuristic + browser worker.

**Decisions**
- Resolution is by **importability**, not by version number alone: a 3.13 that
  can import llmlingua is usable, and a 3.10 launcher that actually starts 3.13
  is not.
- `PYLAUNCHER_ALLOW_INSTALL` must be *absent* (its presence enables a
  Store/winget install prompt even when set to `0`), so probes run without it.
- Interpreters that answer no version are never chosen over one that did; a
  dead `py -3.12` flag must not become the launch command.

**Verification**
- Go: `TestResolvePython*` (import preference, dead launcher flags, venv-first,
  override, unsupported-only, missing), `TestParsePythonVersion` incl.
  out-of-order traceback.
- Python: readiness tests (ready, missing llmlingua, too-old, 3.13 hint) and a
  `/health` not-ready test; the stale `FakeManager.compress` signature in the
  protocol tests was fixed.
- Manual: on a 3.13-only machine the server logs the remediation, the companion
  reports `not_ready` once with the wheels hint, and the supervisor keeps it
  alive; `setup-windows.ps1` exits 1 with install instructions and creates
  nothing. `-Uv` was then run for real: uv built a Python 3.12 venv, installed
  the CPU requirements, the import check passed, and a server pointed at that
  venv logs `companion: ready` (`/health` → `{"ready":true}`).

## 2026-11-20 - Deployment fixes: optional TLS, companion readiness, mobile note

**Scope**
- Optional built-in TLS: `-tls-cert`/`-tls-key` (`CHRONICLES_TLS_CERT`/`_KEY`)
  serve HTTPS through `ListenAndServeTLS`; both files are required together and
  validated at startup (`tlsEnabled`), the startup log prints the real scheme,
  and a plain-HTTP start logs the actionable hint for
  `SSL_ERROR_RX_RECORD_TOO_LONG` (an `https://` URL hitting the HTTP port).
  Docs cover the flag pair, the reverse-proxy alternative, and the browser
  error.
- Companion health split into liveness and readiness: `/health` now always
  answers 200 with `{"status":"ok"|"not_ready","ready":bool,"error":...}`
  instead of 503 when `llmlingua` is missing. `companion.Probe` parses it,
  `compressor.checkCompanionHTTP` requires `ready`, the supervisor only restarts
  a process that stops answering, logs the not-ready reason once, and backs off
  to a five-minute retry after five failed starts. A missing Python dependency
  can no longer produce a restart storm.
- Notes: `D-086` records a future mobile/responsive webui pass (shell stacking
  and drawer rails exist; composer/tail/history/settings remain desktop-first),
  linked from the roadmap deferred map.

**Decisions**
- TLS stays optional and manual (no ACME): the packaged server usually sits
  behind a proxy or on a LAN, and silently generating certificates would create
  trust-store surprises.
- Liveness is "answers 2xx"; readiness is the body. Restarting cannot fix a
  missing dependency, so the supervisor must not treat it as a crash.

**Verification**
- `TestTLSEnabled` (pairing/validation), `TestProbeReadiness`,
  `TestMarkAliveTracksReadiness`, `TestBackoffSlowsAfterRepeatedFailures`.
- Manual: built server serves `https://` (200 on `/healthz`, plain HTTP to that
  port rejected) and logs the plain-HTTP hint on a TLS-less start; the companion
  logs `not ready` once and stays up across probes.

## 2026-11-20 - Tooling: coverage gate, generated wire docs, E2E helpers (FH-23)

**Scope**
- Coverage gate: `server/cmd/covercheck` reads a `go test -coverprofile` profile
  and enforces a 65% total plus curated package floors (documented in
  `docs/testing.md`). `scripts/check` now runs the cover-profile test pass and
  the checker (`-SkipCoverage`/`--skip-coverage` for speed); CI runs it after
  the race suite.
- Generated wire docs: `docs/generated/api-requests.md` joins each
  `route(...)` handler in httpapi to the request type in its closure signature
  and renders that struct's exported fields (JSON name, type, doc), covering
  inline struct bodies by handler name. `docs/generated/routes.md` gains the
  child-window element table (`app-shell-windows.ts`) and the Settings /
  chat-settings tab catalogs.
- E2E helpers: `scripts/e2e/menu.mjs` installs page-side helpers behind
  `data-menu-id`/`data-panel-path` and exports `openMenu`/`clickMenuItem`/
  `menuHas`/`menuLabels`; `ui-smoke.mjs` uses them instead of inline shadow-root
  traversal.
- E2E drift fixes: the landing smoke now drives the current universe editor
  (`ui-tabs` for Form/JSON and General/Lorebook, `pick-panel` entries, and
  identity-prefixed universe keys such as `7L7_CYOA` for its verification
  fetch). The run scripts resolve the packaged binary under `builds/<target>/`
  and pass `-character-root`; the reply smoke is opt-in (`--reply`) pending a
  rewrite (D-085).
- CI: advisory `e2e` job (manual dispatch / version tags, `continue-on-error`)
  builds the Linux package and runs the landing smoke with `google-chrome`.
- Local race: `check.ps1 -Race` runs `go test -race` when `CGO_ENABLED=1` and
  prints a skip note otherwise.

**Decisions**
- Floors are curated, not global: whole-module coverage would let a weak package
  hide behind strong ones, and per-package floors everywhere would fail on
  fixture-heavy packages.
- Request-body docs come from the handler signature rather than a registry, so
  a new write route is documented the moment it is registered.
- The reply smoke is not silently "fixed" by loosening assertions: it targets a
  layout that no longer exists, so it is documented as opt-in and deferred
  instead of run red in CI.

**Verification**
- `go test ./...`, `go run ./cmd/covercheck -profile coverage.out` (68.6% total,
  all floors green), docsgen tests for the new extractors.
- `scripts/e2e/run.ps1` locally: landing/menu/universe smoke passes against the
  packaged Windows build.

## 2026-11-20 - Reply action framework + dice (FH-22, first slice)

**Scope**
- New `server/src/action/` package: the reply-block contract
  `Action{Tag, MainOnly, Parse, Apply}` and one pipeline
  `Run(ctx, text, actions, req) → {Visible, Blocks, Errors}`. Blocks are
  stripped only for registered tags, in slice order; bodies are collected per
  tag; a parse or handler error is collected and never discards the reply.
  `Pattern`/`Extract` define the block syntax once.
- `chat/actions.go` is the ordered built-in list: `<preplan>` (strip-only; the
  bodies join into the history summary) and `<state>` (`MainOnly`, parses
  `## Name` sections and writes enabled writable notes). `extractReplyBlocks`
  is now three lines over the pipeline.
- `summarizer.ExtractPreplans`/`Extract` and `chatsettings.ParseStateBlock`
  became thin wrappers (`chatsettings.ParseStateSections` is the new
  block-body parser), so party paths and existing tests keep their behavior.
- Dice: `/roll [NdM±K] [prompt]` joins `PROMPT_COMMANDS` with
  `parseDiceNotation`/`rollDice`/`parseRollCommand`/`resolveRollCommand`.
  Bare `/roll` is a d20; limits are 1-20 dice, d2-d100, ±99. The roll happens
  once when the prompt is enqueued (queue text/de-dupe see the final form) and
  is sent as `2d6+3 = 12 (4 + 5 + 3)` on its own line before the prompt text.

**Decisions**
- No global registry: the pipeline is an explicit ordered slice owned by
  `chat`, so packages never register through `init()` and tests can run with a
  subset. New blocks (expressions, trackers, guided generation) are entries in
  `chat/actions.go`.
- Unknown tags stay visible. Only a registered action strips its own block.
- `<state>` stays `MainOnly`; party/universe reactions strip but never write.
- Dice resolve client-side (no server route): a roll is a prompt decoration, so
  it needs no chat-schema or API change, and the displayed result equals what
  the model sees.

**Verification**
- Go: `action` package tests (strip/collect, unknown tags, dispatch order,
  main-only gating, error collection) plus the existing
  `TestExtractReplyBlocks`/`TestExtract`/`TestParseStateBlock`, with a new
  `TestParseStateSections`.
- WebUI: dice notation/roll/command tests with a fixed RNG and a
  reply-runtime test asserting the queued prompt text.

## 2026-11-20 - Compression ladder and keep-rate ownership (FH-21)

**Scope**
- Browser model load ladder (D-057): a failed `init` retries the next smaller
  export (DistilRoBERTa q8 → DistilBERT q8 → TinyBERT fp32) instead of stopping
  at `unavailable`. `compressorLoadingLadder` puts the configured checkpoint
  first, `COMPRESSOR_FALLBACK_LADDER` lists the rest, and the controller reports
  the active fallback through `onFallback`.
- Fallback surface: `store.compressorFallback` feeds a `(fallback <model>)`
  suffix on the status bar's compression line and a Settings → Compression
  notice with the failed model, the reason, and the retry hint. The fallback is
  session-only: `compressor.model` is never rewritten, so saving or **retry
  model load** starts from the user's explicit choice again.
- One keep-rate mapping: `compressor.KeepForLevel` (Go) owns the
  High .5 / Middle .65 / Low .8 / Off 0 table; `scroll.CompressionKeep`
  delegates to it and the browser keeps its mirrored helper. The rule that the
  Scroll budget level owns the effective keep rate/switch moved out of the
  `space.go` wiring into `compressor.ConfigFromProfile` (`ApplyScrollLevel`).
- Settings → Compression re-renders from the store, so worker status, download
  progress, and fallback notices update while the tab is open.

**Decisions**
- The ladder is ordered by download size/quality and excludes the configured
  model+dtype, so a custom id still keeps its own checkpoint first.
- A fallback is never persisted and never disables later retries; only a fully
  failed ladder reports `unavailable`.
- The C-bucket/keep-rate relationship needed no new knob: the allocator already
  measures each group's compressed rendering before admitting it, which
  `TestAllocateCompressionTargetUsesCompressedSize` now pins (an over-target
  group falls back to the summary head instead of overflowing C). Chunk/overlap
  and the LLMLingua force-token/drop-consecutive defaults were reviewed and kept.

**Verification**
- Go: `TestKeepForLevel`, `TestConfigFromProfileScrollLevel`,
  `TestAllocateCompressionTargetUsesCompressedSize` (plus the scoped
  `scroll`/`compressor`/`space`/`httpapi` suites).
- WebUI: compressor ladder + fallback controller tests (fallback reported,
  configured model retried and cleared, whole ladder failing reports
  unavailable).

## 2026-11-20 - Settings and connection UX, first slice (FH-20)

**Scope**
- One accessible switch: `ui-toggle` (`role="switch"`, `aria-checked`, focus
  ring, reduced motion) replaces the ad-hoc checkboxes in Settings -> Debug and
  the party settings form.
- Appearance presets: `state/ui.ts` exports `UI_PRESETS` (dark, light, high
  contrast); Settings -> Appearance applies a preset from one row and still
  edits individual tokens.
- Model picker: the API models routes accept `?all=1`, the response reports
  `filtered`, and `state/model-catalog.ts` carries `modelsPath`/`filtered`/
  `all`. The connection form shows a status line (count, type, resolved catalog
  path, filtered state) with a show-all/filter-by-type toggle and keeps the raw
  id input for manual overrides.
- Commands: the prompt bar's command help lists the profile quick replies with
  their shortcut and first line (reloading on change), so help and behavior
  cannot drift.
- Settings -> About: new `settings-about` tab with build identity and a
  diagnostic-bundle download.
- Connections nav titles are de-emphasized; the row id moves to the meta line.

**Decisions**
- The full Connections redesign (D-073) stays partial: the master-detail split,
  test button, and editor views already landed earlier, while the remaining
  generation/profile reorganization is deferred.
- The About tab reuses `state/diagnostics.ts` instead of adding a second
  artifact builder.

## 2026-11-20 - Image surface (FH-19)

**Scope**
- Per-image regenerate/retry: `POST /chats/{id}/images/{imageID}/regenerate`
  copies the source row with optional prompt/negative/size/steps/CFG/seed
  overrides and queues a new image row. Chat schema v6 adds `variant_of`
  (group root), `steps`, and `cfg`; `runImageJob` applies the row overrides and
  seed before the provider call.
- UI: `image-inspector` shows the metadata (origin, size, seed, steps/CFG,
  model/provider, anchor, timestamps) plus the override form and actions
  (regenerate/retry/delete). History groups variants into one card per original
  with ‹ › arrows (newest ready selected) and a "variant of #N" note in the
  inspector.
- Collapsible image rows: the card renders a thumbnail strip when
  `layout.images_collapsed` is set, with a per-row expand; the media-rail header
  owns the one global expand/collapse-all toggle, persisted in
  `user.config.layout`.
- Image lab is a top-level menu entry on landing and in the chat Global menu
  (opens the debug window's Images tab).
- Tests: `TestImageRegenerateVariant` (overrides reach the provider, root
  grouping, nested variant inherits prompt), `TestImageRegenerateMissingSource`,
  and a history test for variant grouping; `layout` normalization covers the new
  preference.

**Decisions**
- Variants are separate rows sharing `variant_of` rather than a JSON array: the
  existing image window/order, pagination, and delete paths keep working, and a
  deleted variant cannot orphan siblings.
- The collapse preference is profile-level (`user.config.layout`), matching the
  other layout values; there is no per-chat image density override.

## 2026-11-20 - Party completeness (FH-18)

**Scope**
- Per-member out-of-turn Generate: `POST /chats/{id}/party/generate` accepts
  `{"member":N}`; `StartParty` validates the roster row, the job carries the
  member, and `GenerateParty`/`runPartyPhases` take a forced member that skips
  triggers and turn-mode selection while keeping slot reservation, streaming,
  and commit behavior. The party panel's member rows have a ⚡ action (disabled
  while that member generates); the header ⚡ and `/party` still run everyone.
- Party display mode: `party.display` (`panel | last-reply | both`, default
  both) joins the layered party settings and the shared settings form. In
  `last-reply` the panel hides its swipe carousels; in `panel` the tail omits
  transient party drafts, placeholders, and live job boxes, and the panel lists
  the six newest committed party turns with click-to-expand text.
- Tests: Go `TestGeneratePartyForMember` (forced member commits only that
  member) and `TestPartyDisplaySetting` (default, patch, empty-inherit,
  validation); webui `last-reply` panel-mode test and party settings draft/
  patch display coverage.

**Decisions**
- Grouped regeneration of consecutive party replies is deferred as D-084;
  per-member regeneration already reopens the tail group and rebuilds the
  selected variant.
- The panel's committed list expands inline instead of a hover/click overlay;
  it reuses the existing history text rather than copying it into a second
  surface.

## 2026-11-20 - Debug observability, first increment (FH-17)

**Scope**
- Cache observability: `state/cache-summary.ts` derives read/created totals, a
  hit ratio, and a reported flag from `PromptMeta`; the Turn-details Prompt tab
  shows hit-ratio and usage-vs-estimate badges and explains the read share.
- Party diff: `state/prompt-diff.ts` compares message sequences; the payload
  viewer lists each party prompt's shared message count/chars and first
  divergence (plus copy and download of the whole preview).
- Correlation: `TurnMeta.JobID` (`job_id` in JSON) is stamped when a draft is
  created and when a regenerated variant is appended; the draft commit copies
  it to the turn. `JobView` already exposed `turn_id`/`draft_key`, and the
  client job type now carries both, so turns and jobs link both ways.
- Diagnostic bundle: `state/diagnostics.ts` builds one JSON artifact (system
  identity, chat, context payload, active jobs, capture entries, terminal
  tail); Settings → Debug downloads it.
- Tests: `cache-summary`, `prompt-diff`, `diagnostics`, plus a Go internal
  test for job-correlation stamping and `TurnMeta` round trip.

**Decisions**
- Replay is deferred as D-083. It needs a raw-body passthrough in the `api`
  protocol layer; rebuilding the body through `Client.Stream` would not be a
  replay, and captured payloads are opt-in. The bundle and correlation land now
  because they make the existing capture useful without that seam.

## 2026-11-20 - Documentation and artifact cleanup (FH-16)

**Scope**
- Audited `docs/archive/architectural-spec.txt` section by section against
  `readme.md` and `docs/systems.md`. Every live rule (topology and storage
  ownership, window arithmetic, payload buckets, compression, lorebook
  triggers, party, jobs, images) is covered there in current form; the export
  also described code that no longer exists (`swipe.go`, `App_Core.db` owning
  API keys, the old VB/CB allocator).
- Deleted the retired export and the empty `docs/archive/` folder, and removed
  its references from `readme.md`, `AGENTS.md`, and `docs/README.md`.
- `docs/README.md` now records the plan status vocabulary and the retirement
  rule: absorbed plans keep a status line, retired text is deleted (git
  history retains it).
- Pruned `docs/scratchpad.md` to verification notes; open work lives only in
  `deferred.md` and the active plan.
- Refreshed the `docs/plans/roadmap.md` baseline (43 Go packages, 40.8k Go /
  25.3k Go-test lines, 38.2k UI / 8.0k UI-test lines, 85 test files / 431
  tests, 18 `route` sites, 161 HTTP registrations, new largest-file lists).

**Decisions**
- The architectural spec is fully absorbed; D-007 is closed. There is no
  `archive/` folder at rest, so a docs sweep cannot cite a stale authority.
- `templates/config` and `templates/defines` were already removed in FH-00;
  `archive/wave-1.md` already carried its landed status, so neither needed work.

## 2026-11-20 - Release-gate dry run (FH-08)

**Scope**
- Exercised the 1.0 gate documented in `docs/versioning.md` on the current
  tree; no code or schema changes.
- Migration: `TestProfileAPITypeMigration` (v7 -> v8 profile),
  `TestChatStateMigration` (v3 -> v4 chat), and both fresh-baseline tests
  passed.
- Bundle boundary: v2 archive accepted by the v3 reader; v3 round trip and
  missing/extra/tampered-entry rejection passed; HTTP bundle export/import
  tests passed.
- Backup/restore: `storage.BackupData` produced a manifest and passed
  `CheckData`; `backup.Manager` create/list/detail/zip/stage/apply/delete
  passed, including the staged restore of a mutated shared note.
- Operator CLI: seeded a real data layout (`App_Core.db`, profile, chat,
  universes, shared folders), then ran
  `go run ./cmd/dbtool -data <dir> -check` (system 1 / profile 8 / chat 5,
  all `integrity=ok`), `dbtool -out <backup>` (6 files), and `dbtool -check` on
  the backup (all databases `ok`).

**Decisions**
- The release gate passes in the development environment. The remaining 1.0
  conditions are operational (tagging and a real deployment trial), not code.
- FH-08 is recorded as landed; the next work returns to the hardening plan
  (FH-09 reaction builder).

## 2026-11-19 - Profile-private sharing folder

**Scope**
- Added the per-profile drop area at `users/<id>/shared/` with the same
  `.json`/`.md`/`.txt`/`.zst` rules as the public `data/shared/` folder.
- Routes: `/shared/private` list/upload plus `/shared/private/{name}`
  download/delete; the public `/shared` routes are unchanged.
- Settings → Shared now has public and profile cards (upload/import/delete),
  and profile backups include the private folder.
- `Deps.ProfileSharedDir` / `Space.ProfileSharedDir` carry the path; the
  per-space mux keeps it account-scoped.

## 2026-11-19 - Scroll budget redesign (Simple / Traditional / Advanced)

**Scope**
- Replaced `min_window` and the fixed min/max block allocation with one budget:
  hard requirements first (INSTRUCT → CT → MRT → LB), then a context-scaled
  split of AT into R/V/C/S. `user.scroll.budget` drives Simple (formula),
  Traditional (verbatim only), or Advanced (explicit shares, compression/summary
  off). RBT auto-sizes from MCW unless a chat/profile override wins.
- Server: pure `scroll/budget.go` planner + `scroll/allocate_budget.go`, MCW
  resolution (chat → connection → 48k), live over-window rebuild check, lore
  ceiling vs actual LB, baked/transient sub-caps with `ignore_budget`, and a
  `BudgetReport` on `GET /chats/{id}/context` / `POST /chats/{id}/payload`.
- Compression is one topic: level (High 50% / Middle 65% / Low 80% / Off) sets
  the keep rate and Off disables the server worker; the browser worker follows
  the same level.
- CT is the measured primary payload (newest user message). The configured
  buffer is only the cache-build safety reserve when no user turn exists;
  INSTRUCT + CT overflow is a hard validation error, while MRT/LB deficits warn.
- LB starvation is a real pass: when CT/MRT leave less room than the configured
  lore ceiling, baked and transient references are re-rendered down to the
  available room (baked first, then transient) before AT is split.
- The configured lore ceiling remains the total: baked is resolved first and
  transient gets at most its sub-cap and the remaining ceiling, so the normal
  path cannot exceed LORE_BUDGET except for `ignore_budget`/allowed overage.
- Living appends have a separate per-append budget
  (`lore_append_tokens`/`lore_append_percent`) bounded by the remaining ceiling;
  over-cap new references defer to the next rebuild, while `(Updated)` directives
  always append.
- Removed `api.ChatOptions.min_window`, `chatsettings.ContextSettings.min_tokens`,
  `scroll.min_history_turns`, and `scroll.blocks`; legacy `scroll.lore` caps
  migrate into the budget on load.
- UI: Settings → Scroll (formula preview + live chat report), the shared
  `budget-bar` (D-080) in the context inspector and History header, a warning
  marker in the status meter, and `min_window`/`min_tokens` fields removed from
  the connection editor, inspector, and payload types.

## 2026-11-19 - Image model macro, help reference, activity window, out-of-turn party

**Scope**
- `{{image_model}}` macro: expands to the image target connection's model id in
  image style, textgen pre/post, prompt template, negative prompt, and focus
  text (chat images and entity Imagine).
- The prompt-bar help popup is now **Commands & macros**, listing commands and a
  `PROMPT_MACROS` table (user/universe/party/allparty/allnotuser/self/image_model
  with where they apply). `docs/systems.md` has the matching macro table.
- Deferred D-079: About/version row in Settings under Users.
- Fixed Lit select values (protocol etc.) with `?selected`; image/party panels
  too.
- **Out-of-turn party generation:** new `party` job kind,
  `POST /chats/{id}/party/generate` → `Manager.GenerateParty` (commits the tail,
  one transient group, party phase only), the party panel ⚡ button, and the
  `/party` command.
- **Activity panel** extracted to `activity-panel`: status/queue + quick chat,
  image, and image-text connection selectors, a connections-settings link, and a
  reload button; pops out as `?window=activity`. `ui-select` gained
  `menu-min-width` and a styled search field.
- Chat settings/lorebook/debug standalone windows now reflect `standalone`
  (the attribute is reflected), so the pop-out fills the window.
- Deferred D-078: collapsible image rows + expand/collapse-all.

## 2026-11-19 - Shipped image defaults, command registry, provider parity

**Scope**
- Image prompt-generation defaults are configuration: `templates/defaults.json
  user.image` (textgen pre/post, prompt, negative) with Go fallbacks; blank
  profile/connection fields follow them, and the UI shows the shipped text as a
  placeholder via a cached `GET /defaults` (`state/defaults.ts`). Updates can
  change a default without touching user config.
- **Prompt command registry** (`state/commands.ts`): `PROMPT_COMMANDS` drives
  the composer autocomplete and the new **Commands…** popup
  (`components/command-help.ts`), while `parseImageCommand` drives dispatch, so
  help and behavior share one source. Autocomplete now lists commands before
  quick replies.
- OpenAI/OpenRouter parity tests: a minimal OpenAI `/models` payload and a rich
  OpenRouter payload (string pricing, `top_provider.max_completion_tokens`)
  normalize to the same metadata fields; both presets use
  `/chat/completions`, `/models`, `/images/generations`.
- `metadata_source` is only set when the provider actually published metadata.
- Deferred: D-078 collapsible image rows + expand/collapse-all toggle.

## 2026-11-19 - Select value bug, direct image prompt, image management note

**Scope**
- Fixed `<select>` values that rendered as the first option (Lit commits
  `.value` before the options exist): provider **protocol** (so a NanoGPT row
  displayed/saved as `openai`), endpoint mode/scheme, client source, auth
  scheme, connection type, and the image connection/focus/source selectors now
  mark the matching `<option>` with `?selected`.
- `/image <prompt>` is now the **direct text→image** path. Scene mode is
  explicit (`/image scene`, a focus keyword, or bare `/image`); `raw`/`text`
  stay as aliases. `enqueue()` also routes any `/image` text through the image
  path, so no send route (including the pre-send payload preview) can commit it
  as a chat message.
- Deferred: D-077 image management (regenerate with adjusted generator
  variables, swipe variants, retry, metadata inspector).

## 2026-11-19 - Image prompt templates, textgen docs, inherited refresh, 401 guard

**Scope**
- Image prompt defaults moved to `templates/defaults.json user.image`
  (`textgen_pre`, `textgen_post`, `prompt`, `negative`) with Go fallbacks, so
  the shipped text is the single source and the UI can describe it.
- The `image_prompt` template now always preserves the generated description:
  `{{prompt}}` is replaced, a template without the macro is used as a prefix,
  and an empty template passes the description through. Negative prompts
  resolve `{{prompt}}` but never absorb the positive description.
- Settings → Images and the connection form explain that
  `image_textgen_pre/post` wrap the text model that *writes the image
  description*, with the built-in defaults spelled out and a `{{prompt}}`
  placeholder on the template.
- Chat Settings → Images now re-resolves `image_inherited` when the profile
  changes (or the window regains focus) without clobbering an unsaved draft,
  instead of showing "inherit — none" until a page reload.
- Image targets fail fast with `not_configured` when a **public** endpoint has
  no secret and auth is not `none`; provider 401/403 responses map to the same
  actionable message. Local/private/`.local` endpoints stay unauthenticated.
- The connection form shows the provider endpoint's auth state (scheme +
  secret) and warns when it has no secret.

## 2026-11-19 - Model catalogs, UI notes, connection form order

**Scope**
- NanoGPT paths corrected against the provider docs: image generation is
  `/api/v1/images/generations` (not `/v1/images/generations`), and text model
  discovery uses `/api/v1/models?detailed=true`.
- Per-type model catalogs (`ProviderSpec.ModelsPaths`): NanoGPT image
  connections list `/api/v1/image-models`, so an image connection no longer
  shows chat models. Both model routes accept `?type=` for an unsaved
  connection, and the connection form refetches when the type changes.
- Provider model payloads now supply metadata (`context_length`,
  `max_output_tokens`, `top_provider.max_completion_tokens`, unit-aware
  `pricing`, `capabilities`, `output_modalities`, `category`). Lists are
  filtered by connection type when the provider reports a mode; an id-only
  catalog is returned unchanged. LiteLLM enrichment only fills gaps.
- Connection form order is name → provider endpoint → type.
- The model field is now a searchable `ui-select` (search box + virtual list)
  with a per-model detail line (context/output/price/mode/vision/reasoning)
  and a "models" action button; a raw id input remains for manual overrides.
- `/image text <prompt>` is an alias of `/image raw` (direct text→image),
  alongside the scene path (`/image`, `/image scene`) that lets the text model
  write the prompt.
- Deferred: D-073 (whole Connections tab redesign, including the `Name #id`
  title convention) and D-074 (model picker catalog/filter affordances).

## 2026-11-19 - API vs connection split

**Scope**
- Removed `type` from the API row. Type is a connection setting only, so one
  provider account can back a `chat` and an `image` connection at the same
  time. API rows no longer validate or store a connection type; connections no
  longer have to match a parent type, only the protocol's supported types.
- `CreateConnection` defaults an omitted type to `chat` when supported (else the
  protocol's first type); `UpdateConnection` re-validates the type against the
  target API's protocol when either changes.
- Profile schema **v8** drops the legacy `api.type` column (`ALTER TABLE api
  DROP COLUMN type`, guarded for fresh databases). No data is rewritten:
  connection rows already carried their own type.
- UI: the provider form no longer shows a type; the connection form's type
  picker is filtered by the selected API's protocol capabilities and defaults
  from that list, and both forms now state which layer owns what. API rows in
  the nav show their connection count instead of a type.
- Docs: the two-layer contract is spelled out in `AGENTS.md`,
  `docs/systems.md`, `docs/database.md`, and `readme.md`.
- Tests: API CRUD without type, one account backing chat + image connections,
  implicit-type default, protocol/type rejection on update, v7→v8 column drop,
  and connection-type capability helpers.

## 2026-11-19 - Provider presets, LiteLLM metadata, image lab

**Scope**
- Added OpenRouter and NanoGPT provider presets. `ProviderSpec` now carries
  `default_base_url` plus default chat/models/image paths, resolved onto
  `ResolvedConnection`; NanoGPT's root `/v1/images/generations` no longer
  collides with its `/api/v1` chat/models base.
- Added `server/src/modelinfo`: LiteLLM's `model_prices_and_context_window.json`
  is cached under `<data>/cache/litellm-models.json`, loaded offline at boot,
  refreshed every 24h, and used to enrich provider model lists with context,
  max-output, pricing, mode, and vision/reasoning flags.
- Connection forms show model metadata, a model max-context/output cap, clamp
  context/max-response inputs to it, and offer a "use model max" context chip.
- A generic `openai` API row whose base URL host matches a preset inherits that
  preset's chat/models/image paths (`EffectiveProvider`), so a NanoGPT URL saved
  under OpenAI-compatible still pulls `/api/v1/models`. The provider form mirrors
  the match and offers to switch the protocol explicitly.
- Image testing: `/image raw <prompt>` skips history + textgen, `/image scene`
  aliases the normal path, and Debug → Images runs scene/raw requests with
  job/image results. A menu entry is deferred as D-071.
- Tests: provider preset/path resolution, modelinfo cache/offline/lookup,
  raw image mode, image-lab component, and command parsing.
- `go vet ./...`, `go test ./...`, `npm test` (381), `npm run build`, and
  `scripts/docs.ps1 -Check` pass.

## 2026-11-18 - Wave 2 FEAT-01: backup/restore UI

**Scope**
- Extracted the dbtool logic into `storage/backup.go` (`BackupData`,
  `CheckData`, `ReadBackupManifest`) so the CLI and the UI share one snapshot
  implementation.
- New `server/src/backup/` manager: server-side snapshots under
  `<data>/backups`, summaries/manifests, zip download, delete, and
  `StageRestore`/`ApplyPending`.
- `main` applies a staged restore before `bootstrap` opens any database handle;
  the swap moves the current data aside, validates the staged copy, and
  restores the backup's system DB/users/shared folder.
- Admin routes: `GET/POST /system/backups`,
  `GET/DELETE /system/backups/{name}`, `.../download`, `.../restore`,
  `GET /system/backups/pending`.
- New Settings → Backup tab: create/list/download/detail/delete backups and
  stage a restore with a restart warning.
- Tests: storage backup layout/integrity, backup manager create/list/zip/stage/
  apply/path guards, HTTP routes, and the UI component.
- `go vet ./...`, `go test ./...`, `npm test`, `npm run build`, and
  `scripts/docs.ps1 -Check` pass.

## 2026-11-18 - Wave 2 CMP-01: split the chat facade

**Scope**
- Split `server/src/chat/chat.go` (925 lines) into responsibility files:
  `session_create.go`, `turns.go`, `preview.go`, `session_info.go`,
  `party_facade.go`, `lifecycle.go`, and `refs.go`.
- `chat.go` keeps the package contract, Scroll boundary, setting keys,
  Manager/constructor, chat locks, connection helpers, and dependency setters
  (~210 lines).
- No behavior change: moved code verbatim, public `*Manager` API unchanged,
  existing tests pass without edits.
- `go vet ./...`, `go test ./...`, and `scripts/docs.ps1 -Check` pass;
  regenerated `docs/generated/packages.md` (chat package file count).

## 2026-11-18 - Wave 1 W1-3: shared image pipeline stages

**Scope**
- Added `chat/image_pipeline.go`: `resolveImageBackend` (connection, native
  mode, driver, image options) and `imageTextgen` (one text-generation call)
  shared by chat scene image jobs and entity "Imagine".
- Scene and entity entry points keep their own message builders, fallback
  prompts, templates, and result handling; no provider body or prompt text
  changed.
- Added `media.ExtensionForMIMEOr`; removed `chat.extensionForMIME`,
  `httpapi.generatedAssetExt`, and moved branch copies onto the shared helper.
- Added entity textgen and entity native tests; existing scene/native and
  entity fallback tests stay unchanged.
- `go vet ./...`, `go test ./...`, and `scripts/docs.ps1 -Check` pass.
- Wave 1 complete; roadmap `GEN-01`/`GEN-03` marked landed.

## 2026-11-18 - Wave 1 W1-2: one request-body entry point

**Scope**
- Deleted the one-caller `api.BuildRequestBody` alias; the debug payload preview
  and the protocol body tests now call `api.BuildBody` directly.
- Renamed the protocol tests to `TestBuildBody*` and regenerated
  `docs/generated/tests.md`.
- No wire-body change; `go test ./src/api/... ./src/chat/...` green.
- Roadmap `GEN-04` marked landed.

## 2026-11-18 - Wave 1 W1-1: large filter sets switch to multiselect

**Scope**
- `ui-multiselect` accepts string options or `{value,label,meta}` options; the
  emitted `change` values and the `currentValues` contract are unchanged.
- `pick-panel` adds `filterDisplay` (`auto|chips|multiselect`) and
  `filterThreshold` (default 20). Above the threshold it renders the searchable
  multiselect against the same filter keys/groups and emits the same
  `filter-change` payload.
- Tests cover label/count rendering, value emission, the 20/21 threshold,
  forced display modes, external `activeFilters`, and reset.
- D-070 and roadmap `QUAL-02` marked landed.

## 2026-11-18 - Plan rebuild, versioning policy, tag-filter note

**Scope**
- Replaced the active sequencing with `docs/plans/roadmap.md`: four tracks
  (`FEAT` implement, `QUAL` improve, `GEN` generalize, `CMP` compartmentalize),
  a re-measured baseline, wave sequencing, gates, and a deferred map.
  `priority-audit.md` remains the historical 2026-11-17 audit.
- Added `docs/versioning.md` and a readme summary: build/SemVer, independent
  system/profile/chat schema versions, bundle format versions, entity
  `created_by`/`version` as content revision, unversioned HTTP until an
  external client exists, and the pre-1.0 → 1.0 compatibility gate.
- Recorded D-070: `pick-panel` filter chips should switch to a multiselect
  above ~20 distinct tag options.
- Corrected `docs/database.md` (chat schema is v5) and aligned the versioning
  checklist with the migration rules.

## 2026-11-18 - Header close, resizable panels, tag combobox

**Scope**
- **Close chat** moved out of the Global dropdown to a red header button
  immediately left of the chat label (a spacer pushes it right), so it sits
  near the usual close corner without matching it.
- New `ui-splitter`: draggable `x`/`y` divider with arrow-key/Home/End,
  double-click reset, and a `storage-key` for persisted sizes. Wired into the
  library sidebar, the lorebook books/entries panes, the universe Lorebook
  tab, and resizable `pick-panel` heights (landing universes, party picker).
- New `ui-multiselect`: chip input with a suggestion menu (Enter/comma add,
  Backspace remove, case-insensitive dedupe, free text). Replaces the comma
  inputs for universe/character tags, party quick-create tags, and lorebook
  keyword lists; `formList` reads the chip values in form payloads.
- Rebuilt the packaged UI and server so the shipped `example` card field is
  accepted again.

## 2026-11-18 - Shared pick panel across every selection list

**Scope**
- `pick-panel` grew custom sort comparators (`PickSortOption.compare`),
  grouped filter chips (OR inside a group, AND across groups), hidden
  `keywords`, `values` for numeric sorts, per-row `rowActions`, an `activate`
  event (double-click), and a `visible-change` count event.
- Adopted by: lorebook books (name/entry-count sorts; chat/universe/user
  filters) and entries (name/priority sorts; trigger filters), the
  universe-card Lorebook tab, the universes / characters / promptbook library
  sidebars (search now lives in the panel; `library-shell` gained
  `own-search` + `list-title` and takes its count from `visible-change`), the
  landing chat list (most recent / name / turns, original/branch filters,
  resume/delete actions, double-click to open) and universe picker, and the
  party character picker (source/tag filters, add action).
- Trigger classification moved to `state/lorebook-filter.ts` and is shared by
  both lorebook entry lists.
- Chat Settings connection picker switched to the searchable `ui-select`.

## 2026-11-18 - Settings and editor UI pass

**Scope**
- Settings order: System (admin) → Connections → Global Queue → Images →
  Compression → Profile → Appearance → History → Quick replies → Regex →
  Shared → Debug; "Generation" is now "Global Queue".
- Connections nav: filter box, connection-type filter, type badges, and counts.
- Lorebook editor: vector/RRF fields moved under keyword/BM25 score matching;
  "enabled (gate only)" wording with a trigger hint.
- Universe editor: full-width form; instruction rules use a left column
  (required + name), right column (note/summary + default toggle), reorder and
  delete at the edge, instruction below.
- Promptbook attach list shows each entry's note.
- Character editor: General | Content | Extra Lore | Advanced; Advanced
  documents the `config` escape hatch; triggers collapse by default; notes
  default keyword is `{{self}}` (expanded to the character name at match time);
  clearer enabled wording.
- History pop-out opens the history browser directly.
- Rail splitters get a brighter line and a dotted drag grip.
- Deferred notes: toggle switch, Profile tab reorganization, built-in themes,
  popup component, and a unified generation workspace.

## 2026-11-18 - TTS plan saved, deferred

**Scope**
- Wrote `docs/plans/tts.md` (tts connections, schema v6 clips, provider
  registry, job priority, speak/playback UI, settings) and marked D-005 as a
  low-priority deferred feature; the provider/transport choice is pending.
- Next feature work: backup/restore UI (D-020), then the per-profile sharing
  folder (D-016).

## 2026-11-18 - Appearance settings + CSS-variable theming (D-048)

**Scope**
- `state/ui.ts` owns `user.config.ui`: body font, line height, spacing
  multiplier, radius, palette (bg/panel/panel-raised/border/border-strong/
  text/muted/accent/danger/success/dialogue/action), and custom CSS.
- `sharedStyles` tokens now fall back to document-level `--ui-*` variables, so
  every shadow root follows the theme; accent-soft/ring derive from the accent.
- Settings → Appearance previews immediately, debounces the profile save,
  resets colors/all, and documents the advanced CSS scope; `UI_CHANGED`
  reloads the theme in other windows.
- Tests: normalization/clamping/color validation and applying typography,
  spacing, radii, palette, line-height removal, and custom CSS.

## 2026-11-18 - Draggable rail splitters (D-047)

**Scope**
- The chat workspace grid uses `--party-w`/`--activity-w` variables with 8px
  splitter tracks between the party rail, history, and activity rail.
- Splitters drag with pointer events (clamped 200–460 / 220–520) and support
  ArrowLeft/Right plus Home/End when focused; rail widths and the prompt
  height persist per profile in `user.config.layout` (`state/layout.ts`) with a
  localStorage mirror.
- The ≤900px drawer layout hides the splitters and keeps the single-column grid.
- Tests: layout normalization (snake/camel, clamping, rounding) and keyboard
  width math.

## 2026-11-18 - Streaming debug capture (D-021)

**Scope**
- `state/capture.ts`: bounded in-memory history (8 jobs, 160 events each,
  20k chars per stream, 128 KiB request cap) of the client request body,
  lifecycle timeline, and per-member stream text/reasoning; relayed over
  `chronicles-decree-capture` with throttled snapshots.
- `api/sse.ts` feeds it from `startJob` (including rejected/aborted requests)
  and `attachJob` (reattached jobs are marked attached); terminal events finish
  the capture, and an error is never downgraded by a later done.
- The Debug window gains a **Capture** tab (`debug-capture`): recent jobs list,
  request JSON, per-member streams, timeline, copy/clear actions. Settings →
  Debug can pop it out directly; the chat menu adds Debug → Capture.
- Tests: capture store (coalescing, caps, error precedence, oversized request)
  and panel rendering/selection.

## 2026-11-18 - Stabilize the new core: swipe original + atomic branch

**Scope**
- Swiping a tail reply captures the committed group (`store.swipeOriginals`)
  and renders it read-only above the draft carousel until the new variant
  lands; terminal stream events and `refreshDrafts` prune the capture.
- Branching is one destination transaction (`storage.CloneChatBranch`):
  settings, roster, state notes, remapped turns, chat lorebook rows copied
  from the source DB, and image rows. Media copies run inside the clone and
  are compensating; the destination chat + assets are deleted on failure.
  `InsertChatTurnsRemapped` is retired.
- Tests: store capture/prune, `last-reply` original box, storage clone/rollback,
  missing-asset skip, and destination cleanup after a late failure.

## 2026-11-18 - Stabilize the new core: pending placeholders + optimistic user post

**Scope**
- Reserved party and universe slots now exist as `pending` draft rows before
  their provider calls start: no variants, ordered by the reserved position,
  filled by the real draft on success, and deleted on error, `OFFSTAGE`, or an
  unmatched grouped section. Commit skips pending rows, so a cancelled phase
  can never commit an empty turn. Chat schema v5 adds `turn_draft.pending`.
- `last-reply` renders pending drafts as ordered placeholders; a party
  placeholder borrows the live party job text/reasoning so streaming is never
  hidden, and an unmatched or failed member's row disappears on refresh.
- Submitting a prompt inserts an optimistic local user turn
  (`store.addOptimisticTurn`) that the next turn refresh replaces, so the post
  appears before the job's `start` event; `onError`/`onCancelled` reconcile.
- Drafts refresh once when the first party phase starts, so placeholders land
  before any party text streams.

## 2026-11-18 - Stabilize the new core: exact payload + Thinking + terminal cancel

**Scope**
- Added opt-in exact provider request storage on `PromptMeta` (`request`,
  `request_bytes`, `request_truncated`, 1 MiB cap). `api.BuildBody` exposes the
  protocol body; the Debug setting `store_payload` controls capture.
- Turn/draft details now has a **Thinking** tab (committed `meta.extra.reasoning`
  and draft variant reasoning) and a real **Payload** tab that renders the stored
  provider body. `DELETE /chats/{id}/payloads` clears stored requests; Settings →
  Debug exposes the toggle and clear action.
- The generation queue no longer shows a cancel action for the main reply job
  after its text completes; the bottom “cancel active” action is the explicit
  way to stop remaining party phases.

## 2026-11-18 - Stabilize the new core: lore budget + compression preview

**Scope**
- Added `scroll.lore` (`max_tokens`, `max_percent`, `compress_rate`). The
  effective baked-reference cap is the smaller non-zero of the token limit and
  the percentage of the target window. Entries are included in priority order;
  `ignore_budget` entries are always kept; dropped names and warnings ride on
  the context payload (`lore_baked_tokens`/`lore_budget`/`lore_dropped`/
  `lore_warning`).
- Added optional `compressed`/`compressed_at`/`compressed_model` fields to
  lorebook entries. The editor previews a compression candidate and writes it
  only after the user accepts; trigger matching still uses the original
  description. A server-side preview route is available when the browser
  compressor is not.
- Compression changes force a full scroll rebuild (`ActionCompressed`) so the
  baked reference is replaced rather than amended.
- Updated the context inspector, Settings → Profile → Scroll cache, readme,
  plans, AGENTS, and deferred entries D-063/D-064.

## 2026-11-18 - Party/universe generation + ScrollCache identity (D-061/D-062)

**Scope**
- Moved generation text to top-level `user.party_generation` and
  `user.universe_generation` (single/group/post, user/party wrappers, pacing,
  final instructions); removed the old `party_single_response_*` /
  `universe_*` keys. Profile and chat layers append instruction text; wrappers
  and the user final replace when present (an explicit empty user final
  disables the `<preplan>` anchor).
- Party generation now piggybacks the universe payload when the call runs on
  the universe connection identity and `party_specialized.enabled` is false.
  A different connection uses the short format automatically, and enabling
  `party_specialized` on the shared connection is the deliberate
  cache-breaking choice. The party final instruction is always inserted for
  separate universe-to-party calls.
- ScrollCache is now one entry per chat + connection identity
  (`base URL + secret account + model`), with idle/death TTLs, prefix-hash
  invalidation, `prompt_cache_key`/`previous_response_id` hints (response ids
  captured from providers that return them), `scroll.min_history_turns`,
  `party_turn_grouping`, and `POST /chats/{id}/close` staleness.
- Connections carry `context.min_window` (target fill) and
  `party_specialized {enabled,min_window,max_window}`; per-chat context exposes
  both `min_tokens` and `max_tokens`. The UI surfaces both plus the cache
  warning, and the profile gains a Scroll cache section.
- Characters gained plain `personality`/`example` party-generation text
  (profile v7); universes gained `example`/`party_example`. The profile
  `universe_override` table (v6) supplies per-universe exceptions for the
  universe party-response connection.
- Updated the party/universe settings form, character/universe editors,
  connection editor, context inspector, and the golden prompt tests.

## 2026-11-18 - Browser compressor: Distil base models + diagnostics

**Scope**
- Added DistilRoBERTa and DistilBERT as the browser middle-ground models:
  `Xenova/distilroberta-base` (default, q8 ~83 MB) and
  `Xenova/distilbert-base-uncased` (faster). The worker scores their MaskedLM
  vocabulary logits by token entropy of the vocabulary distribution and keeps
  the top `rate`; TinyBERT/XLM-R remain LLMLingua-2 keep/drop classifiers.
  `compressor-score.ts` owns the pure scoring helpers with tests.
- The Python companion reports `/health` 503 when `llmlingua` is missing, and
  the server worker treats that as unhealthy: it logs one fallback line and
  compresses with the pure-Go heuristic instead of sending every turn to a
  sidecar that can only answer 500.
- No legacy model-id mapping: saved configs keep their model string; invalid
  models surface the load error and can be corrected in Settings.
- Added worker `onerror` handling, an init timeout, and `dtype` selection
  (q8 for the Xenova Distil exports and XLM-R, fp32 for TinyBERT) so a failed
  or stalled load becomes a visible error instead of a permanent "loading"
  state.
- Added model-download progress (status bar + settings), the underlying error
  message in Settings → Compression, and a **retry model load** action.
- Fixed the controller's "already running" guard: after a failed load the loop
  was considered alive and could never restart on the same chat.
- MobileBERT was removed from the browser list: Transformers.js supports its
  tokenizer/base model but not `MobileBertForTokenClassification` (confirmed
  in 4.3.2 and the latest package), so the token-classification path rejects
  it regardless of the repo's ONNX files.
- Browser quantization is configurable (`compressor.quantize`): `auto`, `q8`,
  `q4`, `q4f16`, `fp16`, `fp32`. The settings only offer exports the selected
  checkpoint ships; the worker cache keys on model+dtype so a change reloads
  the model.
- Long turns are compressed in overlapping token windows instead of fixed
  character chunks: `compressor.chunkSize` (128/256/512, default 256) and
  `compressor.chunkOverlap` (0–30%, default 20). Overlap is context only, so
  boundary tokens are never emitted twice. The per-chat override supports
  `chunk_size`/`chunk_overlap`.
- The Python sidecar has its own precision setting,
  `compressor.server.quantize` (`auto`/`int8`/`fp16`), forwarded with every
  `/compress` request; `int8` is PyTorch CPU dynamic quantization, `fp16`
  halves the weights for CUDA.
- Compression defaults now live in `templates/defaults.json` under
  `app.compression` (including `max_per_scan`, the LLMLingua `force_tokens`
  list and `drop_consecutive`). `GET /defaults` feeds the browser worker's
  base config, profiles overlay `user.config.compressor`, and the Go worker
  starts from the same block. The settings UI exposes force tokens, drop
  consecutive, and max turns per scan.
- Party history posts now use `user.party_prefix` / `party_suffix` from
  `templates/defaults.json` (default `### {{self}}` / empty). `{{self}}`
  expands to the post's party owner; empty prefix and suffix keep the
  historical `Name: text` speaker tag. The wrap runs in the shared
  `chat/prompt.Messages` pipeline, so scene and party prompts agree.
- Documented D-057: a future compression model retry ladder that falls back to
  smaller/quantized checkpoints when the selected model fails to load.
- Transient drafts now expose the same **details** action as committed turns
  (`?window=turn-detail&chat=&draft=<key>`), showing the selected variant text
  and its per-variant prompt metadata.
- Auto-commit is resilient: `commitGroup` always refreshes turns/drafts even
  when the server timer already committed the group, and the master window
  polls drafts while any is open, so a server-side commit no longer disappears
  until a manual refresh.
- Party generation now uses the default piggyback path: the scene payload
  through the defined party insertion point, followed by the party-specific
  block and instructions; specialized is the separate short payload. Party
  calls therefore no longer start with a different system message.
  `POST /chats/{id}/payload` returns per-member and grouped party prompt
  previews (`party[]`), rendered in the Debug payload viewer's **Party** tab.
- Clarified the party payload design: the default (`specialized: false`)
  piggybacks the normal scene payload and places the party prompt at the
  volatile spot after the injected main reply (cache-preserving); specialized
  (`specialized: true`) is the deliberate short/cache-breaking payload. The
  UI gap for specialized-only controls is D-060.
- Added `docs/plans/party-generation.md` as the authoritative design for the
  two pipelines, connection-identity specialization rule, payload block order,
  universe `user`/`grouped`/`individual` modes, wrappers/pacing/post/final
  rules, entity personality/example fields, and the planned profile
  `universe_override` table for per-universe party-response connections.
  Corrected the old docs: `user` mode inserts `party.post_instruct` but not
  pacing, and connection data never belongs in a universe card or
  `defaults.json`.
- Added `docs/plans/scrollcache-identity.md`: per-chat + connection-identity
  ScrollCache, `last_activity`/`death_at` TTLs, `prompt_cache_key` /
  `previous_response_id` refresh, append-vs-rebuild staleness, chat-close
  invalidation, `scroll.party_turn_grouping` (`party_rows` default), min/max
  windows, and the dedicated party-generation scroll. Final instructions moved
  to `universe_generation.user.final_instruct` and
  `universe_generation.party.final_instruct`; pacing no longer gates them.
- Deferred notes: D-058 (swipe should keep the original reply visible while
  alternatives generate), D-059 (turn details needs a Thinking tab).
- Added `docs/plans/debugging-improvements.md`: a phased plan for payload
  persistence, party/cache diffs, thinking, job timelines, replay, and a
  redacted diagnostic bundle.
- The companion now stops with the server: the supervisor passes a random
  `--shutdown-token`, calls `POST /shutdown` on exit, waits briefly and kills
  as a fallback; on Windows the child is bound to a kill-on-close job object,
  so a force-killed server no longer leaves an orphaned Python sidecar.

## 2026-11-18 - Prompt metadata storage and Turn details → Prompt tab

**Scope**
- Every generated draft variant and committed turn now stores `prompt`
  metadata in its existing `TurnMeta` JSON (no schema change): prompt /
  completion / total tokens, cache read and cache-creation tokens, generated
  and finished timestamps (Unix ms), time-to-generate and first-token latency,
  model, connection id, usage-vs-estimate source, and `stale`.
- The API transport parses final usage frames for both streaming and
  non-streaming responses (OpenAI `prompt_tokens_details.cached_tokens`,
  Anthropic cache read/creation aliases, DeepSeek cache hit/miss aliases) and
  asks streaming providers for `stream_options.include_usage`. Missing counts
  fall back to the per-connection tokenizer and are labeled `estimate`.
- Prompt metadata rides on each draft variant, is copied to the committed turn
  on group commit, and is preserved when a group is reopened. Editing a draft
  variant marks its own prompt and sibling party/universe prompts stale;
  editing a committed turn marks its own and every later prompt stale.
  Deleting marks later prompts stale; reordering marks all prompts stale.
- The Turn details window gained a **Prompt** tab (tokens, timing, cache,
  timestamps, model/connection, source, current/stale) and history/tail
  headers show a `prompt stale` badge.

## 2026-11-18 - Character editor split, list-row contract, UI kit

**Scope**
- Split the character library like the universe library:
  `settings-characters` owns list/filter/import/reload/export/delete and
  `<character-editor>` owns the sheet tabs, description/notes/entries drafts,
  image gallery, and save payload. The editor emits `save` and `images-change`;
  the library owns API calls, reload, and selection.
- Documented and fixed the `virtual-list` row contract: row templates render
  inside the list's shadow root, so the owning screen's CSS cannot style them.
  Lists use `.row`/`.row-main`/`.row-name`/`.row-meta`/`.badge` plus plain
  `<button>` actions, which the list styles once. The character picker was
  still using `.pick-row` classes that never applied; it now uses the shared
  contract (and gained consistent row action buttons).
- Added a `?window=ui-kit` living design-system reference (tokens, button
  variants, fields/errors, checks/badges, trigger groups, tabs, message row,
  empty state), reachable from Settings → Debug via **open UI kit**.
- `ui-tabs` now renders `type="button"` (a tab strip embedded in a form must
  never submit it) with a regression assertion. The universe editor switched
  its Form/JSON mode switch and General/Lorebook tabs to the shared `ui-tabs`
  strip, removing the local tab CSS.

## 2026-11-18 - Shared turn view; append-only tail; history jump-latest

**Scope**
- Added `components/turn-view.ts` + `components/turn-styles.ts`: one committed
  message shape (header, thinking block, inline-editable body) shared by the
  history row (`chat-turn-row`) and the tail (`last-reply`). Actions are
  slotted, so history keeps its icon cluster and the tail keeps its text
  actions without duplicating the message markup.
- Fixed the disappearing-post bug: `last-reply` now renders committed tail
  turns **before** drafts and pending boxes instead of replacing them whenever
  a job is in flight. Only a draft for the same group (regeneration) hides its
  committed rows. This covers continue/new-message streaming and party pending
  phases.
- Draft and pending boxes now use the same `.turn` shell with a dashed accent,
  a transient/ready badge, and a typing indicator when no text has arrived yet.
- Committed turns now refresh **before** drafts on commit, reply done, party
  done, job done, edit, delete, move, and cross-window `TURN_UPDATE`/`DRAFT_COMMIT`
  notifications, so the draft mirror cannot empty before its committed
  replacement is in the store (the other half of the disappearing-post bug).
- History gained a floating **↓ latest** control when the reader scrolls away
  from the newest turn, the tail lost the extra horizontal padding so it aligns
  with history rows, and images anchored to the reserved tail reply now render
  **after** that reply instead of above it.
- Removed the resolved append-only transcript TODO; tests now assert the
  committed tail stays visible while the next reply streams.

## 2026-11-18 - Web UI design system: tokens, primitives, trigger editor

**Scope**
- `components/styles.ts` is now the design-system layer. `sharedStyles` carries
  theme tokens (surfaces, accent/danger/success, spacing scale, radii, type and
  control sizing, focus ring) and base native-control styling with
  default/primary/danger/ghost button variants. The new `uiStyles` sheet adds
  layout and field primitives: `.stack`/`.row`, `.grid-2/3`, `.field` +
  `.field-hint`, `.check-row`/`.check-grid`, `.section`/`.section-head`/
  `.section-body`, trigger `.group`, `.badge`, `.empty-state`, `.actions-bar`.
  `formStyles` and `libraryStyles` stay as compatibility shapes for screens not
  yet migrated.
- `lorebook-entry-editor` is rebuilt around the trigger engine instead of the
  raw schema: name + computed trigger badge, then enabled/transient/ignore
  budget, then the entry text, then three trigger groups in priority order
  (turn cadence → keyword/BM25 → probability), with placement/scope and the
  reserved vector knobs behind disclosures. The cadence control is
  off/every turn/every N, and the badge spells out the active methods so the
  "no method = always on" default is visible.
- Character Content is section-based (Description, Notes), reuses the same
  editor in a text-only variant, and Content is now the default tab for an
  existing character (General stays the landing tab for a new sheet because the
  name field lives there).
- Added the out-of-turn party Generate backlog note (per-member generation
  without a main reply or universe phase) to `party-manager.ts` and the
  temporary-code tracker.
## 2026-11-18 - Dialogue quotes preserved; transcript disappearance note

**Scope**
- Rich-text dialogue styling now keeps the original opening/closing quote
  characters (straight and curly). Quotes are content, not formatting
  delimiters; tests assert `"hello"` survives.
- Added a TODO/note for the reported UI issue where a committed post can
  disappear: the tail group is removed from history while drafts/pending
  refresh, so make history append-only and render drafts as an overlay after
  committed rows instead of replacing them.

## 2026-11-18 - Party placement slots + ordered universe reactions

**Scope**
- Party/universe placement is now **slot-based by selection order**: main
  reply, one reserved position per selected party member (roster/sort order),
  then universe reactions after every selected slot. A grouped model response
  that writes characters out of order no longer reorders committed turns, and
  an offstage/error member leaves a gap instead of shifting the universe reply
  forward.
- Universe reaction results are sorted by the same selected-member slots before
  the (individual) reaction chain runs, and their character context is narrowed
  to the members that actually reacted.
- The tail surface waits for the main reply draft before showing party pending
  boxes, so party rows cannot briefly appear before the universe reply while
  the draft refresh is in flight. Pending boxes now render **after** draft
  boxes, and a short-lived main placeholder keeps the universe reply above
  party rows during the refresh gap.
- Multi-delete selection no longer expands to the user prompt above the
  clicked post; only the clicked post through the newest reply is highlighted.
  The server's rewind may still drop an orphaned prompt, and the toast reports
  the actual count.
- Added TODO/notes for placeholder drafts per reserved party/universe slot
  (positions are reserved, rows still appear on first delta).

## 2026-11-18 - Turn inspector, queue idle buttons, payload note

**Scope**
- Added a **turn inspector** child window (`?window=turn-detail&chat=&turn=`)
  opened from the details action on every history row, the tail, and the
  history browser. It reads one turn fresh (`GET /chats/{id}/turns/{turnID}`)
  and tabs Original, Compressed (when `compressed_text` exists), Summary, and
  Payload (a placeholder until per-message payload persistence lands).
- Generation queue **clear queue** / **cancel active** are disabled (grayed)
  unless there is queued/active work.
- Added the note/placeholder for per-message payload persistence in the Debug
  payload section and the turn inspector Payload tab: the current preview is
  approximate and not stored; a future debug option will save the exact
  request with each committed message.

## 2026-11-18 - Continue from prompt, party single/parse, member-0 stream

**Scope**
- Fixed **generate reply** on a trailing user prompt: `StartContinue` now
  accepts a user tail just like `Continue`, so the endpoint no longer rejects
  the tail-reply generation path used by `last-reply`.
- **Single triggered party member uses the single prompt** even when the chat
  setting is grouped; the `<turn>` wrapper directive (and parser) is only
  used with two or more reacting members.
- The grouped-response parser is tolerant: `speaker`/`name`/`who` attributes,
  quoted or unquoted names, provider-escaped `&lt;turn&gt;`, uppercase close
  tags, and unclosed blocks. Member matching also accepts the raw card name
  (with identity prefix).
- Party jobs for member `0` are dropped at the store boundary. The grouped
  party start event has no member id; it previously created a
  "generating" row labeled with the user persona. `last-reply` and the
  generation queue also skip member `<= 0` defensively.
- Added a TODO (and temporary-code entry) for the short delay before the
  submitted post appears in history: the turn is only pulled after `onStart`
  instead of being inserted optimistically.
- Starting **generate reply** on a trailing prompt now moves that prompt into
  history immediately (the pending reply takes the tail row); it no longer
  disappears until the new reply completes.
- Live stream display strips `<preplan>` blocks before they reach the tail or
  party panel (saved text was already stripped server-side).
- The party panel host fills the popout height, its live job text wraps in a
  bounded scroll area instead of truncating at 80 chars, and it refreshes
  drafts on mount/focus so a popped-out window catches completed party turns.
- Added the deferred party-display note: configurable panel / last-reply /
  both modes, panel-mode swipe controls, generation status, context window,
  side overlay for full text, and block-level regeneration for consecutive
  party replies.

## 2026-11-18 - Tail after bulk delete + quick reply autocomplete/editor

**Scope**
- Bulk deleting from an assistant reply through the newest turn is now a
  **rewind**: the now-orphaned user prompt is removed too, in the same
  transaction (anchored images included), so the previous assistant reply is
  the newest turn and becomes the swipeable/regenerable tail again. A
  committed greeting is also a tail (with arrows that pick another scenario
  first message via `PATCH greeting_index`), and bulk deletion returns the
  history to the newest window. A trailing user prompt from a single-reply
  delete still becomes the tail and offers **generate reply**;
  `POST /chats/{id}/continue` accepts a user tail (the prompt stays in
  context), so the user can edit it first.
- Quick replies moved out of Settings → Profile into a dedicated **Settings →
  Quick replies** tab (`settings-tabs`/`settings-screen`; the prompt-bar
  "Manage quick replies…" opens it). The editor now has a filter, an explicit
  new action, client-side shortcut normalization/validation (`/image`
  reserved, no spaces), and text-required checks.
- The composer gained **slash autocomplete**: a whole `/` token (no trailing
  text) opens matching shortcuts above the prompt bar; ArrowUp/Down moves,
  Enter/Tab inserts the snippet, Escape closes, and `/image` stays reserved.
  Typing arguments (`/hi there`) never opens the popup. `state/quick-replies`
  owns the matcher (`quickReplySuggestions`) and the existing send-time
  resolver still expands unselected shortcuts.

## 2026-11-17 - Native multimodal image provider (rank 36)

**Scope**
- Replaced `image.NativeStub` with `image.NativeChat` (driver `native`): one
  OpenAI-compatible chat-completions request with
  `modalities:["image","text"]`. It reads `message.images[]`, image parts in
  `content[]`, and images-API `data[]`, accepts data URLs, HTTP(S) URLs, and
  bare base64, and merges `params.image.request_json` last.
- Native prompt context no longer uses the prompt-writing pre/post defaults:
  chat scenes and entity **Imagine** get a direct-image system pre and a
  "Generate the image now" directive, while style, scenario, focus, and
  history still apply. Negative prompts append an avoid instruction.
- Provider-neutral chat completions has no size/steps/CFG/seed spelling, so
  those stay available through `params.image.request_json`; native image rows
  store the focus directive as their prompt note.
- Tests: native request shape + request_json merge, content-part extraction,
  text-only error, and a chat image job that returns image bytes directly.

## 2026-11-17 - {{universe}} macro + image prompt macro fix + lorebook save

**Scope**
- Added `{{universe}}` (active card display name, prefix stripped) to the
  prompt macro set (`macros.ExpandUniverse`, `prompt.Rules.Universe`,
  `promptRules` resolves the chat's card). Empty context leaves it literal.
- Fixed `{{user}}` (and added `{{universe}}`/roster macros) in image textgen:
  chat image prompt pre/style/post/focus and entity **Imagine** metadata/direction
  now expand macros before reaching the provider. Entity Imagine passes the
  card name, or a character's source universe, for `{{universe}}`.
- Added `{{self}}`: the owning entity's display name for universe
  instructions/scenario/post-instructions/lorebook entries and character
  description/notes/entries + party sheets. Expanded at block/render time so
  multi-character party prompts name each sheet; promptbook/chat/state leave
  it literal. Entity Imagine expands it with the generated entity's name.
- `{{user}}` now resolves to the chat's user-row persona display name when one
  is selected (else the profile name), including inbound/outbound regex
  compilation and outbound expansion.
- Universe editor's Lorebook tab now has a **save universe** button (the main
  form action could sit below the scroll area), so lorebook edits are visibly
  saveable.
- The activity-rail connection selector no longer gets a 180px flex-basis
  height; `ui-select` fills its row (`width:100%` host/select/control) instead
  of looking like a content-sized button.

## 2026-11-17 - Generated entity images (rank 35)

**Scope**
- `chat.GenerateEntityImage` runs the profile image layer (`user.config.image`
  + image-target defaults, no chat layer): textgen when
  `image_text_connection` is set, otherwise a deterministic metadata prompt;
  then the existing image driver registry. Native multimodal targets use the
  same messages (native remains the rank-36 stub).
- Routes: `POST /characters/{id}/images/generate` and
  `POST /universes/{name}/images/generate` with `{prompt, negative, style,
  tags, seed}`, bounded to 180s. Success stores a gallery asset tagged
  `generated` (+ request tags) with the final prompt as its note; failures
  write nothing. Template universes are rejected before generation.
- UI: the shared `image-gallery` gained an **Imagine** section (prompt, style,
  negative, tags, generate) used by the character and universe editors; the
  result flows through the normal gallery change path and avatar/cover
  display.
- Tests: chat generation with a mock image provider (prompt content, bytes,
  fallback), missing-connection error, HTTP generate route + asset tags/note,
  and the not-configured response.
- Docs: `AGENTS.md`, `docs/systems.md`, `docs/routing.md`, entity image plan,
  deferred, this log. Regenerated `docs/generated`.

## 2026-11-17 - Character template folders + reload

**Scope**
- `templates/character/**/*.json` is now scanned when a profile space opens
  (`-character-root` / `CHRONICLES_CHARACTER_ROOT`, default
  `<exe>/templates/character`). Each file installs a library row with
  `source=template` and its relative path as `source_key`.
- Sync rules: missing → added, identical content → duplicate, same creator +
  higher version → updated in place, otherwise kept. Launch never clobbers
  user edits; the explicit reload does.
- `POST /characters/reload` forces template-sourced rows to match the files
  (stable IDs), reports `added/updated/duplicates/skipped` + warnings, and
  leaves user-created rows alone. Deleted files do not delete rows.
- WebUI: a **reload templates** button in the Characters library, a `template`
  source badge, and source filtering. API client `characters.reload`.
- Tests: manager sync (seed, idempotent, version upgrade, force, broken file
  warning), HTTP reload route, and space constructor wiring.
- Docs: character templates README, AGENTS, systems, routing, deploy env table.

## 2026-11-17 - Prompt macros: allparty / allnotuser (rank 34)

**Scope**
- `macros.ExpandAll(text, user, roster, hasUser)` expands `{{user}}` then
  `{{allparty}}` (every roster name, user row included) and `{{allnotuser}}`
  (same minus the user row). `hasUser` marks roster[0] as the id-0 row so a
  deleted user row never drops the first NPC.
- `chat/prompt.Rules` carries `Roster`/`RosterHasUser`; `prompt.Messages` calls
  `ExpandAll` for every block, so scene, party, universe reactions,
  image-textgen, and the debug preview share it. `{{party}}` stays party-only
  and is never global.
- `chat/prompt_rules.go` builds the roster from the full party table (disabled,
  offstage, and connectionless members included), resolves names with
  `identity.DisplayName`, and maps the user row to its persona character or the
  profile name. Unnamed rows are skipped; no roster leaves tokens literal.
- Tests cover each token, user inclusion/exclusion, deleted user row,
  disabled/offstage inclusion, no-roster literals, and no `{{party}}` leakage
  into the scene prompt.

## 2026-11-17 - Lorebook triggers: optional keyword + OR conditions

**Scope**
- `Spec.Normalize` no longer rejects a missing keyword block: a nil keyword is
  an empty list, so probability-only and turn-count-only universe entries load
  (the LIES card failed card validation before this).
- Trigger methods are now **OR'd in priority order** with `enabled` as the only
  absolute gate: turn-count cadence → keyword/BM25 → probability. The first
  satisfied method triggers; an entry with **no configured method is
  always-on** (the deliberate default — a silent entry is more error-prone;
  `on_turn_count: 1` is the explicit spelling). Scope text, match window,
  turn type, cooldown, and recursion bound what a method scans or when it may
  fire. The universe template documents the full priority model per field.
- Probability is an independent last-priority trigger path: it is rolled only
  when the turn/keyword methods miss, and a probability-triggered reference is
  always transient. A keyword match is never suppressed by a low probability.
- `scroll` no longer skips every `probability > 0` entry in the append/edit
  paths; it uses the deterministic trigger result, so keyword/turn matches on
  probability-bearing entries can append while probability-only entries stay
  transient. Transient re-rolls now skip references already baked or appended
  for the current scroll, so probability cannot duplicate a static insertion.
  An audit test pins that a non-baked reference appends exactly once across
  repeated pulls and additional matching turns.
- Tests updated for OR behavior (turn+keyword, probability-only, keyword +
  low probability), and docs (`AGENTS.md`, `docs/systems.md`, `readme.md`,
  `templates/universe/template.json`, entry editor hint) now describe the OR
  model. A regression test loads the shipped `templates/universe` tree (the
  LIES card) so a keyword-less probability entry cannot silently fail card
  validation again.

## 2026-11-17 - Quick replies (rank 33)

**Scope**
- New `server/src/quickreplies`: profile-scoped composer snippets in
  `profile.db.quick_reply` (profile schema **v5**): `name` unique, `text`,
  optional `shortcut` (`/hi`) + `category`, `position`, timestamps.
  `Manager{List, Get, Upsert, Delete, Reorder}`; PUT-by-name upserts keep
  creation time/position; shortcuts auto-prefix `/`, are lowercased, reject
  spaces, are unique case-insensitively, and cannot be `/image`. Reorder is
  stale-client safe.
- Storage repo `storage/quickreply.go` (append-only migration v5), routes
  `GET /quickreplies`, `POST /quickreplies/reorder`,
  `GET/PUT/DELETE /quickreplies/{name}`; `httpapi.Deps.QuickReplies` wired
  through the space. The old `user.quickreplies.go` stub and `user.Store` seam
  are deleted.
- Composer: the prompt bar menu inserts a snippet into the composer
  (newline-joined) or sends it immediately; a leading slash shortcut expands at
  send time in `app-shell.handleSend`, so macros resolve server-side and
  `/image` still takes the image path. The prompt bar has "Quick replies" and
  "Send quick reply" submenus plus "Manage quick replies…" (Settings →
  Profile).
- WebUI: `api.quickReplies` CRUD/reorder, `state/quick-replies.ts` (one cached
  list, local subscribers, `QUICK_REPLIES_CHANGED` broadcast, slash resolver),
  and `settings-quick-replies` in the Profile tab (list, inline form,
  reorder/delete).

**Verification:** Go storage/manager/HTTP tests (CRUD, ordering, reorder,
validation, reserved/duplicate shortcuts, 404/409); WebUI resolver/subscriber
tests; full Go lint/test, WebUI build+tests, docs regeneration.

## 2026-11-17 - Entity image galleries (rank 32)

**Scope**
- New `server/src/imageasset`: shared `Asset{file, tags, note}` gallery shape
  plus `Normalize`, `Save`, `Resolve`, `Remove` (8 MiB cap, generated
  `img-<unixnano>.<ext>` names, path containment).
- Characters: `character.images` JSON via profile schema **v4**; files live in
  the existing `<data>/characters/<slug>/` asset dir. Manager gains
  `AddImage/UpdateImage/DeleteImage/SetPrimaryImage/ImageFile`; a rename moves
  the folder and delete removes it. An omitted `images` field on a sheet write
  preserves the gallery (`[]` clears it).
- Universes: `images` round-trips in `universe.json`; files live in
  `<root>/<folder>/images/` so `Copy`, folder bundles, and archives carry them.
  Templates serve shipped images but reject uploads. The same manager ops exist
  and card saves preserve omitted galleries.
- HTTP (both `/characters/{id}` and `/universes/{name}`): `POST .../images`
  (raw bytes or multipart `file`/`tags`/`note`, sniffed to png/jpeg/webp/gif),
  `GET .../images/{file}`, `PATCH .../images/{file}` (tags/note),
  `DELETE .../images/{file}`, `PUT .../images/primary`; mutations return the
  updated entity. `GET /universes` summaries carry the default cover `image`.
- UI: shared `image-gallery` editor (upload, tags, note, set default, remove) in
  the character and universe General tabs; `entity-avatar` (initials fallback)
  in character/universe library rows, the character picker, and the party
  roster; universe bookmarks strip the creation prefix via the existing
  `displayName`.
- Tags are free-form (`expression:*`, `state:*`, `scene`, `alt`) so the future
  LLM expression system can select images without a schema change.

**Verification:** Go tests for the gallery package, managers (upload, tags,
primary, delete, rename, delete-with-sheet, copy carry-through, template
rejection), storage migration v4, and HTTP routes; WebUI helper tests; full Go
lint/test, WebUI build+tests, docs regeneration.

## 2026-11-17 - Server-side compression + browser default on

**Scope**
- `compressor.Service` (per profile) runs a background queue: chat mutations
  and keepalives enqueue a chat, it scans oldest turns (skipping the newest
  `keepTurns`, short text, and already-compressed rows), and writes
  `chatlog.compressed_text`. It never blocks the Scroll and stops with the
  space.
- **Python companion** (`companion/compressor_server.py`): a separate pure-Python
  LLMLingua-2 process on loopback. `defaults.json app.companion {autolaunch,
  listen, port}` makes the Go server launch it with `--host`/`--port`, probe
  `/health` periodically, restart it after an exit or a long unhealthy period,
  and pipe its logs through the server log; `autolaunch:false` is for an
  externally managed instance. The worker defaults to the configured endpoint,
  probes `/health` (30s cache, 1.5s timeout), and falls back to the heuristic
  when the companion is absent. This keeps the Go build CGo-free while making
  the actual models the fast path.
- Providers: `heuristic` (pure Go extractive; preserves punctuation, numbers,
  and capitalized/named tokens, drops low-salience stopwords) and
  `llmlingua2` (HTTP companion `POST {text, rate, model} → {text}`), selected by
  `provider=auto` with the health probe, explicit provider, or heuristic
  fallback.
- Config resolves from `user.config.compressor` + nested `server`
  (`enabled`/`provider`/`endpoint`/`model`/`timeoutSecs`, shared
  rate/keepTurns/minChars). Server worker is enabled by default.
- Browser compression is on by default; both sides default to the middle mBERT
  Base model (`llmlingua-2-bert-base-multilingual-cased-meetingbank`), with
  quantized (best) and TinyBERT (weak devices) options in both model selects.
- Settings → Compression gained the browser model select and a server section
  (enabled/provider/endpoint/model/timeout) with the sidecar contract hint.
- Chat manager enqueues compression on append/edit/delete/reorder and on
  keepalive; `SetCompressor` is the wiring seam.

**Decisions**
- No CGo/embedded ONNX: the server build stays pure Go; the optional sidecar
  owns the heavy model runtime and can be local or remote.
- Browser remains the preferred compressor when available; server work skips
  rows already compressed and is coalesced per chat.

**Verification**
- Go: config parsing, heuristic salience, sidecar request/response, service
  scan (compresses old rows, leaves newest two raw, disabled skips); WebUI:
  model defaults/options and settings shape; full checks.
  D-003/D-032 resolved.

## 2026-11-17 - ScrollCache hardening: final instruction + summary fallback

**Scope**
- `defaults.User.FinalUniverseInstruct` (`final_universe_instruct`) is appended
  as the last system block of the **user scene reply only** (not party
  reactions), via `chat.finalUniverseInstruction`. The shipped text is the
  `<preplan>` COT anchor; `user.config.final_universe_instruct` overrides it
  and an explicit empty value disables it. `scroll.SourceFinalInstruction`
  marks the block.
- Summary head hardening in `scroll/allocate.go`:
  - Each older turn is represented by its `<preplan>` summary; when missing,
    the engine falls back to `compressed_text`, then the original turn text
    (the requested order).
  - The summary head now fills only the remaining window budget
    (newest-first), so fallback originals cannot overrun `max_window`.
  - A small summary reserve keeps old history alive when raw middle/verbatim
    would otherwise consume the whole window; overflow still collapses the
    oldest middle/verbatim turns into summary candidates.
- Tests: fallback order (summary → compressed → original), summary-head
  fallback content/tokens, summary budget/window bound, and final instruction
  inclusion/override/disable (scene reply vs reaction).

**Decisions**
- The final instruction is resolved per profile (defaults → profile override),
  not stored per chat, matching the defaults.json placement.
- Summary fallback is per turn; the head stays a single `SourceSummaryHead`
  block so block order/caching are unchanged.

## 2026-11-17 - Priority revision: entity images first, bundles last

**Scope**
- Reordered the remaining merged list: universe/character image **galleries**
  with tags (new D-050, rank 32) come first, then quick replies (rank 33) and
  the macro expansion set (rank 34: `{{user}}`, context-aware `{{party}}`, new
  `{{allparty}}`, `{{allnotuser}}`). Generated entity images are lower (D-051,
  rank 35) since most users upload specific art; native multimodal, TTS, and
  the server compressor follow.
- Retrieval/websearch (D-031) is now low priority (rank 52); chat sharing
  bundles (D-038) are last (rank 53).
- Added plans: [entity-images.md](plans/entity-images.md) (tagged galleries,
  default asset, bundle travel, expression-ready framework),
  [quick-replies.md](plans/quick-replies.md), [macros.md](plans/macros.md),
  and [llm-instruction-parse.md](plans/llm-instruction-parse.md) for the
  generic instruction/parse framework (expressions/trackers/dice/guided
  generation; future Risor seam).
- Deferred table notes the deprioritization and tracks D-050–D-056, including
  guided universe/character generation (D-053) and in-chat dice buttons
  (D-054), both note-only.

**Decisions**
- Visual identity of universes/characters is a foundational RP surface, so it
  outranks retrieval and chat export. Multiple tagged images are modeled from
  the start so a future LLM expression system needs only a parser/selection
  hook, not a data migration.
- Quick replies and macros are cheap foundational wins and come before
  generated images.
- Expressions, inventory/scene trackers, dice, and guided card generation
  should share one instruction/parse framework instead of growing bespoke
  regex parsers; Risor is a deferred scripting seam, not a first step.

## 2026-11-17 - Phase 26: state-note toggle for reactions (T4, rank 31)

**Scope**
- `PartySettings.UniverseResponseStateNotes` (default true) with a
  `PartySettingsPatch` pointer, so profile defaults and per-chat party patches
  both control it.
- `universeBlocks` omits the split-out volatile state blocks from party
  reactions when off (default and specialized layouts); the scene reply to the
  user always keeps them.
- UI: the shared `<party-settings-form>` universe-response section has an
  **include volatile state notes in party reactions** checkbox; the draft,
  effective defaults, chat patch, and profile patch carry the field.
- Test: with the toggle off, the reaction payload has no state note while the
  main reply still does.

**Decisions**
- The toggle lives on party settings (not chat state settings) because it
  controls reaction payload shape, not note storage.
- Default on preserves the current payload; specialized reactions honor it too.

**Verification**
- Go chat/universe-prompt tests, WebUI state tests + build, docs regenerated,
  full checks. Next: rank 32 (chat sharing bundles).

## 2026-11-17 - Phase 26: state notes in the chat table (T4, rank 30)

**Scope**
- New chat table `chat_state` (id, name unique, note, text, section, ord,
  enabled, writable) and chat schema **v4**; the migration imports the old
  `universe_settings[state.entries]` JSON array (trimmed names, first duplicate
  wins, bad JSON discarded) and deletes the key.
- Storage repo `storage/chat_state.go`: `ListChatState` (ordered by `ord,
  name`), `ReplaceChatState` (one transaction), `PutChatState` (name upsert),
  `DeleteChatState`.
- `chat` maps entries via `chatsettings.FromRecords`/`ToRecords`; `ListState`,
  `PutState`, the new `PutStateEntry`/`DeleteStateEntry`, and
  `applyStateWrites` all use the table. The 64-entry cap is lifted (512).
- Scroll reads notes from the table (`loadStateEntries`) for rebuild and the
  `ChangeState` re-render.
- Branching copies `chat_state` rows to the new chat and drops the old settings
  key from the copied map.
- API: `POST /chats/{id}/state` upserts one note and
  `PUT`/`DELETE /chats/{id}/state/{name}` update/remove one note; every
  per-row response returns the whole list. `GET/PUT /chats/{id}/state` still
  replace/read the list.

**Decisions**
- State rows stay in `Chat_[ID].db` (per-chat isolation, same DB as turns)
  rather than the profile DB; the validated replace/upsert paths keep the
  prompt contract unchanged.
- The JSON blob is migrated once and removed; no dual-read fallback remains.

**Verification**
- Go: storage repo CRUD/ordering/100-row lists, migration import, chat per-row
  upsert/delete + large lists, httpapi per-row routes, scroll/branch suites;
  WebUI suite/build unchanged; docs regenerated + `scripts/check.ps1`.
  Next: rank 31 (volatile state notes toggle in reactions).

## 2026-11-17 - Phase 26: LLM-written state notes (T4, rank 29)

**Scope**
- `chatsettings.StateEntry` gained `writable`; `WritableNames` and
  `StateWriteInstruction` render a volatile `state-writer` instruction listing
  the writable notes and the `<state>\n## Name\ntext\n</state>` reply format.
- `ParseStateBlock` extracts `<state>` blocks (case-insensitive, multiple
  blocks merge with later wins), strips them, and returns name → text.
- Scroll contributor `state-writer` sits before the volatile notes; the
  universe/party reaction builders drop it so only the scene reply is asked to
  write state.
- The main reply pipeline (`generateMainReply`) and main-turn regeneration call
  `extractReplyBlocks`, which strips `<preplan>` then `<state>` and applies the
  updates. Party/member variants strip the block but never write.
- `applyStateWrites` updates only enabled writable notes; unknown names,
  disabled notes, empty text, and over-long text are ignored, and notes are
  never created or cleared. A failed write never discards the reply.
- Chat Settings → State gained a **model-writable** checkbox; `SessionInfo`
  state notes already round-trip the field.

**Decisions**
- The model writes only existing writable notes; creating/removing notes stays
  a manual action (safer and keeps the prompt contract small).
- State writes land before the outbound regex, so rules never see the block.
- Party/universe reactions never receive the writer instruction and never apply
  state updates.

**Verification**
- Go: parsing/instruction/writable-name tests, `applyStateWrites` gating, and
  scroll block-order/writer tests; WebUI state panel field + full suite;
  `npm run build`; docs regenerated. Next: rank 30 (state table).

## 2026-11-17 - Lorebook `match` block (template scope clarification)

**Scope**
- `templates/universe/template.json` now groups the matcher config under
  `match` (`match_turns`, `match_token_window`, `keyword`,
  `score_match{enabled,k,b,tk}`), making the relationship explicit: the match
  window is only scanned by the keyword/score matchers.
- `lorebooks.Spec` gained the canonical nested `match` block plus
  `ScoreSpec.Enabled`, with `score_match{enabled, BM25{k,b,tk},
  vector{st,tk,k}}`; the previous flat `match_turns`/`match_token_window`/
  `keyword`/`score_match` fields remain read-only fallbacks (nested wins key by
  key). `Spec()` always emits the nested form. BM25 knobs are validated and
  used; vector settings (`st` 0..1, `tk`/`k` >= 1) are validated and persisted
  for the future RRF retrieval (D-031) but not evaluated yet.
- `jsonc` now tolerates trailing commas before `}`/`]` (the shipped universe
  template uses them), so annotated templates stay loadable.
- Behavior: always-on entries (empty keyword list) no longer require
  scannable scope text — only `enabled`, scope-independent turn cadence, and
  probability apply. The window/scope text is built only when keywords exist.
  `score_match.enabled: false` disables the BM25 half while keyword matching
  still runs.
- `templates/character/template.json` extra `entries` use the nested `match`
  block; character `description`/`notes` keep their flat trigger object (the
  character-sheet shape; `MatchParts` reads either).
- UI: `LorebookSpec`/`LorebookMatch`/`LorebookScoreMatch` types, the shared
  `lorebook-entry-editor` writes the nested block (migrating flat inputs on
  the first edit) with a BM25 `enabled` checkbox and a window hint, and the
  chat lorebook search reads nested keywords.

**Decisions**
- Nested `match` is canonical; flat fields are compatibility reads only and
  are dropped on the next write.
- An always-on entry (no keywords) ignores the window and scope text rather
  than requiring a non-empty scan.

**Verification**
- Go: nested parse/normalize/round-trip, window-only-for-matchers, and the
  score-enabled gate tests; character/universe/httpapi/scroll suites pass.
- WebUI: editor migration test + full Vitest/build; docs regenerated.

## 2026-11-17 - Instruction grouping, Context screen, trigger caching (requested)

**Scope**
- **Instruction grouping (paired delimiters):** `defaults.InstructGrouping`
  (8 strings) on the user block, `MergeInstructGrouping` (present key wins,
  explicit empty removes), and `scroll.Manager.SetDefaults` wired from
  `space`. `scroll/grouping.go` wraps the four core groups in order — card
  instructions + promptbook (`<instructions>`), scenario instruction
  (`<scenario>`), baked references (`<core_references>`), transient
  references (`<dynamic_references>`) — as `SourceGrouping` payload blocks
  in their own section. Living appends, chat history, chat defines, party
  cast, and state notes stay unwrapped. Settings → Profile gained the four
  header/footer pairs stored in `user.config.instruct_grouping`; blank =
  removed, so headers-only and ungrouped prompts are valid. Profile changes
  already invalidate open engines.
- **Context screen:** the chat bar now has **Context** next to **Chat
  settings** (the Global item is gone); the panel uses tabs **Settings /
  Static / Volatile** (static+scroll vs transient+volatile) and scrolls.
  Settings holds per-chat **max tokens** and **max turns before rebuild**
  (`context.settings`) plus chat-level compression overrides
  (`compressor.settings`): enabled/rate/keep turns/min chars/model, blank =
  inherit. `PATCH /chats/{id}` validates and stores both via sparse patches;
  `SessionInfo` exposes the raw overrides. Scroll resolves the budget per
  pull (chat → connection `context_size` → default window; chat RB →
  manager RB) and reports the effective values. The browser compressor
  merges the chat override over the profile config and restarts when the
  effective config changes.
- **Trigger optimization:** `textmatch.Prepared` (one lowercase pass + lazy
  token view) with `Keywords`/`BM25` delegating to it, and a per-pull
  `map[scopeKey]*Prepared` cache in `lorebooks.Evaluate`, so entries that
  share a scope shape reuse one lowercased/tokenized context text instead
  of copying it per entry. Nothing is persisted (no extra row space).

**Decisions**
- Grouping is user-level only (not per chat/card); delimiters are real
  payload blocks so token accounting and the inspector stay honest.
- Empty delimiter strings are meaningful values, not "inherit" — the UI
  saves the whole object.
- Per-chat context/compression overrides are sparse and blank-means-inherit;
  the payload stays the source of truth for effective budget values.
- Trigger caching is per evaluation, keyed by the scope shape + recursion
  corpus; `Entry.Triggered` keeps its one-shot behavior for append/update
  scans, so no call site changes semantics.

**Verification**
- Go: `gofmt`/`go vet`/`go test ./...` (grouping, budget override, settings
  round-trip/clear/validation, Prepared equivalence); WebUI: `npm test`
  (273 tests) + `npm run build`; docs regenerated.
- The D-level priority list resumes afterwards (rank 29).

## 2026-11-17 - Phase 26: per-job cancel in the generation queue (T4, rank 28)

**Scope**
- `store.activeJobs: JobView[]` + `store.refreshJobs()` (single in-flight
  guard, chat-id recheck, resets on load/close). Refreshed on chat open, on
  job `queued`/`done`/`cancelled`/`error` in `createReplyHandlers`, and by the
  queue panel's 5 s ticker.
- `generation-queue` now lists every other active server job (image work,
  queued text jobs) with kind/state/queue-position/member and a per-row
  **cancel** button calling `POST /chats/{id}/jobs/{jobID}/cancel`; the live
  universe row is cancellable too (through `generation.jobId`). `clear queue`
  and `cancel active` refresh the list afterwards, and cancel failures toast.
- New pure `state/jobs.ts` (`jobKindLabel`, `jobStateLabel`,
  `isCancellableJob`) with `jobs.test.ts`, so the row labels are testable
  without a DOM.

**Decisions**
- Cancellation targets server job ids only; the client prompt queue stays
  local (`GenerationQueue` in `state/queue.ts`) and is unchanged.
- The attached live job is excluded from the list to avoid a duplicate row;
  it is cancelled from its own row.

**Verification**
- `npm test` (267 tests / 61 files), `npm run build`; Go suite unchanged;
  docs regenerated. Next: rank 29 (LLM-written chat state notes).

## 2026-11-17 - Phase 25: deletion pass (T3, rank 27)

**Scope**
- Chat: removed the legacy single-trigger party shape end to end —
  `PartyConfig.Trigger/Probability/Keywords`, the `PartyTrigger*` constants,
  their validation, the alternate selection branch in `party_turns.go`, and the
  `Triggers == nil` legacy fallback in `partyconfig.go` (`partyTriggerFires` now
  treats a nil trigger set as "always speaks", preserving the empty-config
  behavior). Client `PartyConfig`/`PartyTrigger` types and the
  `state/party.ts` migration branches are gone; `triggerSummary(nil)` is
  "always".
- API: deleted the connection-level `ConnectionConfig.Endpoint` fallback
  (`api/types.go`, `api/manager.go`, `httpapi/api_routes.go`) and the
  `TestEndpointValidationAndFallback` remainder, renamed to
  `TestEndpointValidation`.
- Drafts: removed the greeting-drafts-without-a-group fallback in
  `draft_groups.go` (greeting drafts always have a group row).
- WebUI dead surface: 11 unused client methods (`connections.get`,
  `apis.connections`, `chats.job`, `chats.generationLimits`, `chats.drafts`,
  `chats.startRegenerateDraft`, `chats.appendTurn`, `lorebooks.entry`,
  `lorebooks.putBook`, `characters.get`, `promptbook.get`); the retired child
  windows `last-reply`/`prompt-bar`/`users` from the router (and their
  `renderSingle` cases), the now-dead `SEND_PROMPT` broadcast path in
  `prompt-bar` + `app-shell`, unused side-effect imports; `GENERATION_DONE`,
  `STATUS`, `eventId` from `state/sync.ts` and `store.lastEventId`; the
  duplicate `display` declaration in `generation-queue.ts`; and the mangled
  branch-name separator (`"${name} ? branch"` → `"${name} · branch"`) in
  `chat-history.ts`.

**Decisions**
- `image.Provider` stays: the audit's "unused" note was stale, `image.Driver.TwoStep`
  consumes it.
- Removing the party legacy fields is a breaking config change (fine: undeployed);
  stored blobs that still carry `trigger`/`probability`/`keywords` are ignored by
  the decoder and dropped on the next write.
- `users` remains an *overlay* kind (Settings → System); only its unreachable
  `?window=users` route was deleted.

**Verification**
- `gofmt -l`, `go vet ./...`, `go test ./... -count=1`, `golangci-lint` (0
  issues); `npm test` (264 tests), `npm run build`; docs regenerated. Phase 25
  (T3 deletion) is complete; rank 28 (per-job cancel UI) starts Phase 26.

## 2026-11-17 - Phase 24: accessibility pass (T2, rank 26)

**Scope**
- `prompt-dialog` is a real modal: `role="dialog"`, `aria-modal`,
  `aria-labelledby`/`aria-describedby`, a Tab focus trap, Escape/Enter (works
  in confirm/info too because the confirm button is focused on open), and the
  opener's focus is restored on close.
- `app-overlays` closes the active overlay on Escape unless a child dialog
  already consumed it (`defaultPrevented`).
- `app-menu` skips `disabled` entries when arrowing (`button[data-path]:not([disabled])`)
  in both `focusFirst` and `focusSibling`.
- `ui-tabs`: `role="tablist"` with roving tabindex, ArrowLeft/Right/Home/End
  navigation (emits `tab-change` + moves focus), and `aria-controls` via a new
  `panel-prefix` property; the character editor wires `role="tabpanel"` ids.
- Narrow layout: below 900px the party/activity rails become fixed overlay
  drawers instead of being hidden, so the toolbar toggles, connection selector,
  and queue stay reachable; settings/party forms collapse to one column at
  780px.
- Tests: `prompt-dialog.test.ts` (modal semantics, confirm focus, Escape,
  prompt input focus) and `ui-tabs.test.ts` (aria/tabindex, arrow/Home/End
  navigation), plus a menu test that arrows skip disabled entries.

**Decisions**
- Focus restoration lives in the dialog, not the callers, so every
  prompt/confirm/info path restores the previous element.
- Overlay Escape respects `defaultPrevented` so nested dialogs win without
  stopPropagation.
- Tab panels remain owner-rendered; `ui-tabs` only advertises `aria-controls`
  when the owner provides a panel id prefix (wired for characters now).

**Verification**
- `npm test` (265 tests), `npm run build` (`tsc --noEmit` + vite); Go suite
  unchanged; docs check. Phase 24 (T2) is complete.

## 2026-11-17 - Phase 24: component splits + shared party form (T2, rank 25)

**Scope**
- `party-manager.ts` 1445 → 854 lines. `CharacterPicker` moved to
  `components/character-picker.ts` (353); the settings tab now renders the
  shared `<party-settings-form>`; the trigger modal reads/writes through
  `state/party.ts`.
- New `state/party.ts` (pure, tested): `triggerDraft`/`triggerConfig` (unknown-key
  preservation, clamping; the legacy-field migration was removed in Phase 25),
  `triggerSummary`, and
  `settingsDraft`/`chatPartyPatch`/`profilePartyPatch` with
  `DEFAULT_PARTY_SETTINGS`/`effectiveParty`.
- New `components/party-settings-form.ts` used by both the chat panel
  (`mode="chat"`: raw append boxes + effective hints + connection overrides)
  and Settings → Profile (`mode="profile"`: appends over `defaults.json`).
  The profile now offers `individual (turn based)` too — the drift is gone.
- `settings-connections.ts` 1283 → 819 lines: nav + secret form moved to
  `connection-editor-views.ts` (126) and the provider-endpoint/connection
  forms to `connection-form-views.ts` (417), both render-only over a small
  host interface; the screen keeps selection/loading/persistence.
- `settings-profile.ts` now delegates its party defaults to the shared form
  and `profilePartyPatch` (323 lines).

**Decisions**
- The shared form is controlled: it takes a draft and emits `draft-change`,
  so each owner keeps its own persistence semantics (chat `PATCH`, profile
  `config.party` merge) without duplicating field markup.
- Profile party defaults keep connection selectors in their canonical
  `user.config.connections` fieldset; the shared form shows connection
  selects only in chat mode.
- Connection forms receive the screen instance through a narrow host
  interface rather than a prop soup; handlers stay on the screen, so the
  payload/validation behavior is unchanged.

**Verification**
- `npm test` (259 tests incl. new `state/party-config.test.ts` covering the
  trigger migration/summary and the chat/profile payloads), `npm run build`
  (`tsc --noEmit` + vite), existing `settings-connections` DOM tests, Go
  suite unchanged, docs check.

## 2026-11-17 - Phase 24: regenerate reuses the reply handlers (T2, rank 24)

**Scope**
- `state/regenerate.ts` now calls `createReplyHandlers` (the same handler set
  as the reply queue and reattached jobs) instead of its divergent copy, so
  regeneration/continue emit `TURN_UPDATE` (turns+drafts+images refresh),
  handle `onQueued`/`onSnapshot`/`onThrottled`/`onCancelled`/`onJobDone`,
  surface `onError` codes to the connection guide, and poke the compressor.
- `state/reply-runtime.ts` exports `beginGeneration(chatId)` (party-job reset
  + generation state + `GENERATION_START`); both the reply queue and the
  regenerate path start through it.
- New `state/generation.ts` holds the compressor-poke hook:
  `CompressorRuntime` registers its controller poke once and
  `createReplyHandlers` defaults to it (the `ReplyRuntime` option is gone),
  so every completion path pokes compression without threading callbacks.
- `api/sse.ts` has one `startJob` (POST → error unwrap → `onQueued` →
  `attachJob`) used by reply, regenerate, draft regenerate, and continue;
  `api/client.ts` exposes `unwrapError(res, fallback)` and uses it for the
  request helper, shared upload, archive export, archive import, and SSE
  attach failures (one `{error, code}` reader).

**Decisions**
- Reusing the handlers intentionally changes regenerate broadcasts from
  `DRAFT_UPDATE` to `TURN_UPDATE`, which also refreshes turns/images and
  pokes the compressor in other windows (a superset of the old behavior).
- `unwrapError` keeps a caller-supplied fallback so non-JSON error bodies
  still produce the same messages as before.

**Verification**
- `npm test` (251 tests, incl. new `unwrapError` cases), `npm run build`
  (`tsc --noEmit` + vite); Go suite unchanged; docs check.

## 2026-11-17 - Phase 24: connections reactor + shared capabilities (T2, rank 23)

**Scope**
- `state/connections.ts` is now the single connection source: a cache
  (`snapshot()`, `load(force)`, `reload()`, `invalidate()`), reference-counted
  `subscribe()` (starts with the first subscriber, stops with the last), and
  one 30 s poller that only ticks on visible tabs. It refreshes on `focus`,
  `visibilitychange`, the `chronicles:connections-changed` DOM event, and the
  `CONNECTIONS_CHANGED` broadcast, so no component polls on its own.
- Capability predicates gained `isImageTextCapable`; `connectionsFor` now
  serves `chat` / `image` / `image_text`, replacing the inline predicates in
  the images panels and the exact `?type=chat` fetch in the profile picker
  (which used to hide multimodal chat models).
- `chat-connection`, `party-manager`, `chat-explorer`, `chat-settings`,
  `chat-images-panel`, `settings-images`, `settings-profile`, and
  `settings-connections` all read through the reactor (the writer screen
  forces a reload and invalidates before broadcasting).

**Decisions**
- The reactor is a module singleton with listeners only while mounted, so a
  closed window stops polling; concurrent callers share one request.
- `subscribe()` emits cached data immediately (or after the first load), so
  screens can drop their own "load then set" paths.
- Tests that assert loaded fields now wait for a real loaded marker; the
  shared cache resolved earlier than the old per-component fetch, which had
  masked the race.
- Added reactor tests (request dedupe, cache until invalidated, subscriber
  notification) and `image_text` predicate coverage.

**Verification**
- `npm test` (248 tests), `npm run build` (`tsc --noEmit` + vite); Go suite
  unchanged; docs check.

## 2026-11-17 - Phase 24: sparse-override controller + shared matchers (T2, rank 22)

**Scope**
- New `state/overrides.ts`: `SparseOverrides<T, P, K>` is the one immutable
  chat-override controller. It holds draft / inherited / stored overrides /
  pending patch / clear, and exposes `get`, `inheritedValue`, `isOverridden`,
  `withValue`, `withReset`, `dirty`, `payload()` and `resetAllPayload()`. A
  `FieldAccess` supplies the config shape: history is flat and normalizes on
  set; images flatten `auto` into the patch keys.
- `ChatHistoryPanel` and `ChatImagesPanel` now hold one reactive `_o`
  controller instead of `_draft/_inherited/_overrides/_patch/_clear` and
  their duplicated set/reset/payload logic; the render code and request
  payloads are unchanged.
- `HistorySettingsPatch`/`ImageSettingsPatch` are derived from
  `Partial<HistoryConfig>` / `Partial<Omit<ImageSettings,"auto">> &
  Partial<ImageAutoSettings>` instead of restating every field.
- New `state/search.ts` (`matchesSearch(fields, query)`) replaces the
  per-screen field matchers in promptbook, characters, universes,
  chat-explorer (prompts/chats/universes), chat-lorebook, `ui-select`,
  `debug-terminal`, and party-manager. New `state/forms.ts` (`formValue`)
  replaces the four private `field(form, name)` copies in the settings
  editors and universe editor.

**Decisions**
- The controller is immutable so a Lit screen can keep it in one reactive
  property; each edit is a new instance. The accessor owns normalization
  (history clamps; images nest), so the controller never knows a config shape.
- `payload()` returns the typed patch through one internal cast; panels send
  it directly (`{ history }` / `{ image }`), so no panel builds the clear list.
- `matchesSearch` matches per field rather than joining fields with spaces;
  cross-field matches from the old joined-string matchers no longer happen.
- Tests added for the controller state machine and the matcher.

**Verification**
- `npm test` (244 tests, including the existing history/images panel DOM
  tests, which pin the save/clear request shapes), `npm run build`
  (`tsc --noEmit` + vite); Go suite unchanged; docs check.

## 2026-11-17 - Phase 24: `<library-shell>` (T2, rank 21)

**Scope**
- New `components/library-shell.ts`: one master-detail component for the
  three libraries. Props `title`/`count`/`total`/`unit`/`query`/
  `searchPlaceholder`/`createTitle`/`emptyList`; slots `filters`, `list`,
  `detail-actions`, `detail`; events `library-search` (query string) and
  `library-create`. It renders the sidebar head (search + `+`), filter row,
  `${count} of ${total} ${unit}` line, the list slot with an empty
  fallback, and the detail pane with title/actions/body.
- `settings-promptbook`, `settings-characters`, and `settings-universes` now
  render only their filters, `virtual-list`, status lines, and editor inside
  the shell; each keeps its own data, filtering, sorting, and save flows.
- Deleted the dead `_ok` status state from promptbook and characters
  (assigned `""`, never set to a message).
- Shell styling reuses `libraryStyles` and adds `::slotted(select|button)`
  sizing so filter controls laid out by the shell keep their former shape.

**Decisions**
- Slotted content stays in the owning screen's tree, so screens keep
  `sharedStyles`/`libraryStyles` for rows, badges, forms, and status lines;
  the shell owns only layout that depends on its own containers.
- The shell takes the query as a prop and emits changes (no two-way binding),
  matching how the screens already held `_query`.
- Empty-list text is a prop so each library keeps its wording.

**Verification**
- `npm test`, `npm run build` (`tsc --noEmit` + vite), Go suite unchanged;
  docs check.

## 2026-11-17 - Phase 24: httpapi route split + typed write helper (T2, rank 20)

**Scope**
- `chat_routes.go` (681 lines) split by resource: `chat_routes.go` keeps
  sessions (`create/get/patch/delete`, context, branch, payload preview,
  keepalive, list) at 167 lines; `turn_routes.go` owns turn types, the pull
  window parser, list/append/edit/delete/range-delete/move/compressed;
  `party_routes.go` owns `pathMemberID`, the roster/party request types,
  `listParty`, `addPartyMember` (moved out of `character_routes.go`),
  `putPartyMember`, `deletePartyMember`, `rawIfValid`; `draft_routes.go` owns
  draft listing, variant select/edit, group commit, and draft regeneration.
- New `route.go`: `route[TReq](w, r, status, fn)` is the one JSON write
  shape (decode body → call → map error → status/JSON, with 204 writing an
  empty body), and `handleErr(w, err) bool` is its no-body counterpart.
  Applied to every body handler in the four files plus `addPartyMember`;
  bodiless handlers use `handleErr`.
- `character_routes.go` is now characters only (127 lines, no `encoding/json`).

**Decisions**
- Path/query parsing stays outside the closure so each parser keeps writing
  its own 400; `route` only owns the body contract and error mapping.
- Handlers that write a custom success shape (`appendTurn`) or accept an
  optional body (draft commit/regenerate) keep explicit decode/`handleErr`
  sequences; `putCompressed` keeps its hand-written "text is required" 400
  so its response body is unchanged.
- Route registration is untouched (`Mount` still names the same handler
  methods), so the API surface is identical.

**Verification**
- All 29 handler/helper functions and 14 request/resource types from the
  old file are present exactly once across the four new files.
- `go test ./src/httpapi/ -count=1`, then the full suite, vet, gofmt,
  golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 24: chat package split (T2, rank 19)

**Scope**
- `chat/jobs.go` (1404 lines) → `jobs.go` (types, `JobManager`
  construction, runner table, ticker, job context), `jobs_submit.go`
  (start entry points, `jobSpec`/`enqueue`, resource aux),
  `jobs_schedule.go` (pending sort, admission, run, events, finish,
  release, `Close`), `jobs_calls.go` (transport call, per-call holds,
  retry/backoff, failure classification), `jobs_views.go` (view/list/get,
  cancel/clear/cancel-active/cancel-chat), `jobs_config.go` (ids, caps,
  secret account, generation config, pruning).
- `chat/drafts.go` (1142 lines) → `drafts.go` (API views, in-memory draft
  state, group ids, row mapping, cache load/persist), `draft_groups.go`
  (create/list/view, group timers, cache teardown, member-draft delete),
  `draft_variants.go` (select/edit/add variant, commit group/all),
  `draft_greeting.go` (greeting seed/delete/ensure), `draft_regenerate.go`
  (`RegenerateDraft`, `RegenerateTurn`, transactional reopen),
  `draft_turns.go` (committed-turn ↔ draft helpers, party results, slots).
- `chat/party_turns.go` (903 lines) → `party_turns.go` (member/result
  types, roster, trigger selection, shuffle, party phase, per-member
  commit, offstage), `partyconfig.go` (turn counters, trigger evaluation,
  toggle/last-spoke state, config map surgery incl. `mutatePartyConfig`),
  `party_universe.go` (`runUniversePhase`, `streamUniverse`,
  `streamPartyRaw`), `party_prompt.go` (history-only blocks, single/group
  prompts + connections, grouped `<turn>` parser).
- Largest file per group is now 325 lines (`jobs.go`); the previous
  `chat/party_turns.go`+`party.go` prompt/parse blend is gone.

**Decisions**
- Splits follow ownership, not line count: jobs keeps lifecycle vs
  submission vs scheduling vs call resources vs views vs config; drafts
  keeps persistence/cache vs group state machine vs variants vs greeting
  vs regeneration vs committed-turn helpers; party keeps config surgery in
  `partyconfig.go` (the P-03 `mutatePartyConfig` home).
- No behavior, API, lock, or storage change. Verification includes a
  line-multiset comparison of each split group against the pre-split file
  (Go ignores top-level declaration order, so equality of the sorted
  non-blank, header-stripped line sets proves nothing was lost/duplicated).

**Verification**
- `go test ./src/chat/ -count=1` plus the full suite, vet, gofmt,
  golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 24: Scroll engine split (T2, rank 18)

**Scope**
- `scroll/manager.go` (1268 lines) split by responsibility, no behavior change:
  - `engine.go` — package doc, `Manager` (fields/constructor/wiring), session
    lifecycle (`Open`/`ContextWindow`/`Notify`/`NotifyAll`/`Forget`/
    `RefreshActivity`), `Engine` state, `noteChange`, `recount`/`snapshot`,
    and the payload utilities (`count`, `tokensOf`, `maxTurnID`).
  - `rebuild.go` — the pull cycle: `contextWindow` decision, `rebuild`,
    `rollAppend`, `compose`.
  - `allocate.go` — allocation thresholds, grouping modes, `groupTurns`,
    `allocateTurns(For)`, turn blocks, summary join, token sums.
  - `lore.go` — living lorebook: `appendTriggers`, `applyLoreChanges`,
    `refreshTransient`, transient/append block rendering, `loreContext` /
    `loreTurns` / `lorebookRandFn`, `tagsOf`/`removeLoreTag`.
  - `characters.go` — party cast (`partyParticipants`, `partyCastBlock`) and
    character-sheet G5 entry synthesis (`characterNoteEntries`,
    `loadLoreEntries`).
  - `refs.go` — connection/tokenizer resolution, `turnGrouping`, toggle and
    promptbook reference readers, shared setting keys.
- Largest file is now `engine.go` at 274 lines; the split files total 1316
  lines (the extra 48 are the six package/import headers).

**Decisions**
- `characters.go` is one file beyond the planned list: keeping party cast and
  character-note synthesis together leaves `lore.go` at 248 lines instead of
  ~375, and matches the `character` dependency group.
- No exported API, payload shape, allocation math, or block order changed;
  golden prompt tests and `scroll_test.go`'s pinned order pass unmodified.
- Deleted the stale `mergeRefs` doc comment that had survived the earlier
  `refs` package extraction.

**Verification**
- `go test ./src/scroll/ ./src/chat/ ./src/httpapi/ -count=1`, then the full
  suite, vet, gofmt, golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 24: notify change bus (T2, rank 17)

**Scope**
- New `server/src/notify` package: `Bus`/`Change`/`Kind`/`Scope`/`Action`,
  plus an embeddable `Publisher` (`SetNotifier`/`Emit`). `Bus.Subscribe`
  returns a stable cancel; `Publish` copies the subscriber slice so a listener
  may publish or subscribe safely.
- Managers publish after a committed write: `character` (create/update/delete
  and both import paths), `promptbook` (upsert/delete), `user` (update),
  `universe` (save/delete/copy/import), and `lorebookmgr` (entry add/update/
  delete carries the stored entry id; whole-book writes use
  `replaced`/`deleted` with no entry id).
- `scroll.Manager.Subscribe(bus)` is the single subscriber: chat-scoped
  lorebook entry edits map to `Notify(ChangeLorebook)` (append/update path),
  everything else maps to `NotifyAll(ChangeSettings)`.
- Wired one bus per space in `space.open` and in the httpapi fixtures.
- Deleted all 17 route-level `Chats.InvalidateAll()` calls across seven route
  files, `handlers.notifyEntry`, `chat.Manager.NotifyLorebook`, and
  `chat.Manager.InvalidateAll` (with `TestInvalidateAll`). The Scroll
  `NotifyAll` seam remains and is now bus-driven.

**Decisions**
- Publication lives in the manager, not the handler, so bundle/share imports
  and future callers inherit invalidation instead of remembering it.
- `Publisher` is embedded, so a manager gains two promoted methods and no
  struct fields; an unwired manager is a no-op, so tests wire only what they
  exercise.
- Dropped `notify.KindParty`: party roster edits already notify the chat
  engine directly with `ChangeParty`.
- Chat-scoped whole-book writes invalidate all (same behavior as before);
  entry-level chat edits keep the append path.

**Verification**
- New tests: `notify` bus delivery/cancel/nil safety; Scroll
  `lorebookChange` mapping table; `lorebookmgr` emission payload (scope,
  target, chat id, entry id, action; whole-book replace/delete).
- `go test ./... -count=1`, vet, gofmt, golangci-lint; webui tests; docs
  check. Phase 24 continues with P-16 (Scroll split).

## 2026-11-17 - Phase 23: extension seams (T1, rank 16)

**Scope**
- Interface-only seams for the remaining stubs (no implementations):
  - `compressor.Provider` — `Compress(ctx, text, rate)` + `Name()`, the
    server-side compression backend (D-003/D-032). The browser worker stays
    primary; a provider never blocks the Scroll.
  - `tts.Provider` — `Synthesize(ctx, rc, secret, Request) (Result, error)`,
    modeled on the image drivers (D-005).
  - `user.Store` — quick-reply persistence (`List`/`Upsert`/`Delete`),
    profile-scoped like promptbook (D-006).
- Deleted the unused `compressor.Compress(text)` placeholder function (no
  callers) so the package presents one contract.
- Documented every seam and its removal condition in `docs/temporary-code.md`.

**Decisions**
- Seams are declared at the implementation boundary (backend adapter), not in
  chat/scheduler code; future work is additive (a job runner registration or
  a provider lookup), keeping the scheduler free of new branches.
- No noop implementations: the absence of a provider is the current state.

**Verification**
- `go build ./...`, `go test ./... -count=1`, vet, gofmt, golangci-lint;
  docs check. Phase 23 (P-05…P-14) is complete.

## 2026-11-17 - Phase 23: lorebook home adapters (T1, rank 15)

**Scope**
- `lorebookmgr` now resolves a target to one `home` adapter (`home.go`:
  `userHome`, `chatHome`, `universeHome`) with a single contract: `name`,
  `bookExists`, `prepareCreate`, `entries`, `replace`, `clear`, `putEntry`,
  `deleteEntry`. `Book`, `CreateBook`, `PutBook`, `DeleteBook`, `GetEntry`,
  `DeleteEntry`, `putEntry`, `entriesFor`, and the book listing all route
  through it; the five `switch target.Type` blocks and `bookName` are gone.
- `prepareCreate` owns the create-time semantics that differ by home: user
  books check/insert the metadata row, chat and universe books report
  `ErrInUse` when entries already exist.
- Shared helpers `encodeSpec` and `entriesFromRows` replace the per-home row
  marshalling and scan loops.

**Decisions**
- Chat/universe `bookExists` is true (the owner's existence is already
  validated), so `Book` does not double-query entries; create-time emptiness is
  a separate check in `prepareCreate`.
- Universe `putEntry` still re-reads the saved entry to get its anchor index,
  matching the previous behavior.
- No API or storage changes; the adapters are internal to `lorebookmgr`.

**Verification**
- Existing `lorebookmgr` suites (books/bulk, entry CRUD, ResolveChat, user-book
  filters, validation) cover all three homes and pass unchanged, as do the
  httpapi lorebook and Scroll suites.
- Go `./...` -count=1, vet, gofmt, golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 23: shared text matcher (T1, rank 14)

**Scope**
- New `server/src/textmatch`: `Keywords(text, keywords, fuzzy)` (case-insensitive
  substring + fuzzy at 0.85 via single-word edit ratio and multi-word
  token-set Jaccard), `BM25(text, keywords, Score)` (term frequency with
  length normalization, TopK cap), `Score{k,b,tk}` with nil = defaults and
  explicit zero honored, and the shared tokenizer. Defaults moved here
  (`DefaultK/B/TopK`).
- `lorebooks` keeps the trigger policy, normalization, and `Evaluate`; its
  scorer copies are deleted and `ScoreMatch` is now a type alias for
  `textmatch.Score` (same JSON keys), so the spec shape is unchanged.
- `chat` party keyword triggers (single-turn and toggled) call
  `textmatch.Keywords`; the local `keywordMatch` is gone. This also makes them
  case-insensitive regardless of caller input.
- D-031's scorer prerequisite is satisfied (retrieval itself remains deferred).

**Decisions**
- The matcher is a leaf package (no domain imports); retrieval (BM25 + vectors
  + RRF) can consume it directly.
- `Score` uses pointers so "inherit this default" and "explicit zero" remain
  distinguishable, matching the previous JSON behavior.

**Verification**
- New `textmatch` tests: case-insensitive keywords, fuzzy typo/reorder/
  short-word rules, BM25 presence/case/TopK/defaults, explicit zero knobs.
- Existing lorebook trigger suites (fuzzy, BM25, windows, cadence) and party
  trigger tests pass unchanged.
- Go `./...` -count=1, vet, gofmt, golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 23: one import/naming engine (T1, rank 13)

**Scope**
- New `library` package: `Mode` (skip|overwrite|copy) + `ParseMode`, `Action`
  (added|updated|overwritten|renamed|skipped|duplicate), `Resolve` (the
  collision decision: identical → duplicate, same-creator newer version →
  updated even in skip, then skip/overwrite/copy with a caller allocator),
  `Unique` (`(n)` suffix), `Tally` (bundle action counts), `Slug` (character
  asset folder). It imports no manager package.
- Universe and character imports now share that decision; both use
  `identity.CanUpgrade(creator, version, …)` (new) instead of local copies.
  `universe.Import`/`ImportCard` and `character.ImportSheet` take
  `library.Mode` and return `library.Action`.
- JSON bundle import parses the mode once and uses `Resolve` + `Unique` for
  promptbook/lorebook items; tar.zst import parses once and tallies actions
  through `library.Tally`. Deleted `uniquePromptbookName`/`uniqueLorebookName`
  and the duplicated mode switches/tallies.
- `character.slugify` replaced by `library.Slug`. Archive filename and path
  segment sanitizers remain distinct on purpose (tar entries allow spaces and
  the rules differ from a slug).

**Decisions**
- Actions stay string-typed values, so existing call sites/tests comparing
  against untyped constants keep compiling; responses are unchanged.
- The allocator is a callback: universes/characters use `identity.Allocate`,
  promptbooks/lorebooks use `library.Unique`.
- Invalid mode is now `ErrValidation` through the normal error body (code
  `validation`) instead of a hand-written 400 message.

**Verification**
- New `library` tests: mode parsing, decision table (duplicate/upgrade/skip/
  overwrite/copy), unique allocation, tally, slug.
- Existing universe/character import suites (modes, duplicate/upgrade,
  prefixes, collisions) and share/bundle route tests pass unchanged.
- Go `./...` -count=1, vet, gofmt, golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 23: one sparse-settings engine (T1, rank 12)

**Scope**
- New `chat/sparse_settings.go`: `settingsLayer[T, P]` resolves every layered
  chat setting as defaults → profile patch (`user.config.<key>`) → domain
  `customize` layers → sparse chat patch (`universe_settings.<key>`), with one
  profile read and one decode rule. `storePatch` merges through
  `chatsettings.MergeJSON` (clear handled once).
- Image, history, and party converted:
  - history: defaults + profile + chat;
  - image: + scenario `image_style` + image-target connection defaults;
  - party: + `defaults.json` base prompts and `user.config.connections`
    defaults.
  Each keeps only its domain `apply` (clamping, prompt appends) and validation.
- Deleted `chat.basePartyPrompts` (a third copy of the fallback prompt text);
  `defaults.EnsureUser(u)` is now the one fallback path, used by party's
  defaults. Fallback output is pinned equal to `Parse("{}")` by a test.
- New `refs` package (`Normalize` / `NormalizeFold` / `Merge`): promptbook and
  character resolution, chat promptbook/lorebook refs, and Scroll profile+chat
  merging now share one dedupe rule (lorebook attachments keep
  case-insensitive fold). Deleted the local `normalizeRefs`/`mergeRefs` copies.

**Decisions**
- The generic layer owns ordering and decoding, not value semantics: `apply`
  stays domain-specific because clamping/appends/enums genuinely differ.
- Profile read errors keep the old behavior (ignored → inherited defaults).
- `Clear` remains a field on each patch struct (public JSON contract) but the
  merge is only implemented in `chatsettings`.

**Verification**
- New tests: `chat/sparse_settings_test.go` (layer order, garbage inheritance,
  missing-chat error), `defaults` fallback equality/preservation, `refs` unit
  tests. Existing image/history/party override + clear suites pass unchanged.
- Go `./...` -count=1, vet, gofmt, golangci-lint; webui tests; docs check.

## 2026-11-17 - Phase 23: one main-reply pipeline (T1, rank 11)

**Scope**
- `Reply` and `Continue` now share `generateMainReply`: preconditions →
  generation guard → plan setup → scroll prompt → stream → `<preplan>`/
  outbound transforms → main draft → `done` → party/universe phases → group
  finalize + autosave timer → auto image. The plan carries only the guard
  origin (`user` | `continue`) and a setup closure that returns the anchor turn
  (append the user turn, or commit pending groups and anchor after the tail).
- The duplicated main-draft literal, meta shape, position rule, and party-phase
  invocation are gone; `continue.go` keeps only tail validation and the
  `tailTurn`/`inTailGroup` helpers.
- Behavior alignment: Continue now also writes the group back as `transient`
  and arms the autosave timer, matching Reply (previously it left the group in
  `generating` with no timer, so it only committed on the next prompt/close).

**Decisions**
- The shared pipeline owns everything after the anchor decision. Setup is a
  closure because the two paths differ in one step and nothing else.
- `Continue` keeps its tail validation before the pipeline so a non-tail
  request fails without resolving a connection.

**Verification**
- New `TestContinueUsesSharedMainReplyPipeline`: after Continue there is one
  transient group anchored at the tail, and the main draft replies to the
  tail's position/id. Existing reply/continue/party/regenerate suites pass.
- Go `./...` -count=1, vet, gofmt, golangci-lint; docs check.

## 2026-11-17 - Phase 23: shared HTTP client + connection resolver (T1, rank 10)

**Scope**
- New `api/http.go` is the one outbound scaffold: `DoRequest` (URL join,
  config headers, auth, caller-owned body), `DoJSON` (bounded read + typed
  status error), `StatusError` (body snippet + `Retry-After` in seconds or
  HTTP-date). OpenAI, KoboldCpp, model discovery, health probes, and the
  OpenAI image driver all use it; the duplicate `applyAuth`/`pathOr`/
  `retryAfter` copies in `image` are gone. The image driver's Retry-After now
  honors HTTP-date, matching the chat transports.
- New `chat/connections.go` is the one resolver: a `connectionUse`
  (`useChat`/`useImage`/`useImageText`) predicate table, `validateConnection`
  (all failures `ErrNotConfigured`), `resolveConnection` (validate → resolved
  endpoint/model), and `generationFor` (secret fetch). `prepareGenerationFor`,
  `resolveImageGeneration`, `resolveImageTextGeneration`, and the image
  settings validators are thin wrappers; secret handling exists once.
- Incidental robustness: `newGroupID` appends an atomic sequence suffix, so
  two rapid replies can no longer share a group id on a coarse clock (the
  intermittent `TestRegenerateRejectsNonTail` failure).

**Decisions**
- Timeouts stay with the caller: streaming is deliberately open-ended, and
  non-streaming keeps its 120s default in the dialect.
- The resolver intentionally validates before resolving (one extra local
  `GetConnection` read) so every use shares the same error vocabulary.
- Health probes inspect the status directly; models/streams use `StatusError`.

**Verification**
- New tests: `api/http_test.go` (URL/header/auth/body, typed status error,
  HTTP-date Retry-After, base-URL guard) and `chat/connections_test.go`
  (capability table for chat/image/image-text/multimodal, stale id, missing
  secret → `not_configured`, successful secret fetch).
- `go test ./... -count=1`, vet, gofmt, golangci-lint; webui tests/build;
  docs check.

## 2026-11-17 - Phase 23: machine-readable errors (T1, rank 9)

**Scope**
- `apperr` gained stable codes (`validation`, `not_found`, `in_use`, `busy`,
  `queue_full`, `job_not_found`, `not_configured`, `conflict`, `timeout`,
  `internal`) and `Code(err)`, classifying apperr + storage sentinels.
  `ErrNotConfigured` is the new precondition sentinel (missing chat connection,
  deleted/unresolvable connection, missing secret, missing image target).
- Every HTTP error body is `{error, code}`. `writeError` sets explicit codes;
  direct `errorBody` writes inherit a status-derived code in `writeJSON`
  (`validation`/`unauthorized`/`forbidden`/`not_found`/`conflict`/
  `rate_limited`/`timeout`/`internal`), so no route can return a code-less
  error.
- `chat.generation`/`image_prompt`/`image_settings`/`StartImage` now return
  `ErrNotConfigured` for those preconditions instead of generic validation, so
  the UI can route them to the connection guide (D-037).
- Job events carry the code: `JobView.Code`, `JobEvent.Code` (set from
  `apperr.Code`), and the SSE writer emits `"code"` on `error`/`party_error`.
- Webui: `ApiError` parses `code`; SSE handlers pass the code through; a
  `not_configured` streamed error or rejected submit dispatches
  `chronicles:connection-needed`, which the shell turns into the
  connection-guide overlay instead of a bare toast.

**Decisions**
- `not_configured` maps to HTTP 400 (the historical missing-connection status)
  while carrying a distinct code; the UI branches on the code, not the status.
- Storage/universe/bundle sentinels are classified in `httpapi` (which may
  import them); `apperr.Code` covers apperr + `storage` so chat/job events get
  the same vocabulary without an import cycle.
- The webui opens the guide only for `not_configured`; other failures keep the
  toast so transient provider errors do not hijack the screen.

**Verification**
- New tests: `apperr` sentinel→code table + not_configured/validation
  distinctness; `httpapi` route codes (path validation, not_found,
  not_configured for reply and image) and an SSE `error` event carrying
  `"code":"internal"`.
- Go `./...`, vet, gofmt, golangci-lint; webui `npm test` + build; docs check.

## 2026-11-17 - Phase 23: extension registries (T1, rank 8)

**Scope**
- `api` wire dialects are a registry (`protocol.go`): `protocol{Stream,
  ListModels, CheckHealth, Body}` plus `registerProtocol`. OpenAI moved to
  `openai.go`, KoboldCpp stays in `kobold.go` and registers itself; `Client`
  dispatch is one lookup per call. Unknown/empty protocols keep the historical
  OpenAI fallback. `Client.httpClient()` is the one transport helper.
- `image` backends are a registry (`driver.go`): `Driver{Name, TwoStep, Native}`,
  `Register`, `Select(name, native)`. `openai` (two-step) and `native`
  (multimodal stub) register at init. `api.ImageOptions` gained `provider`;
  `params.image.provider` overrides the mode default, and a capability
  mismatch returns an explicit error instead of silently falling back.
  `chat/image.go` selects the driver once and calls it; the hard-coded
  `&OpenAIImages{}`/`NativeStub{}` branches are gone.
- Job submission is one helper (`JobManager.enqueue`): generation resolution,
  cap check + registry insert under a single lock, job construction, the
  `queued` event, and the signal. `submit` (text, dedupes request ids) and
  `submitImage` (never dedupes) both use it. The dead
  `prepareResource` image branch is removed, and a rejected submission now
  cancels its job context instead of leaking it.

**Decisions**
- Registration is an `init()`-time map with panic-on-conflict; a duplicate or
  empty registration is a programming error, not a runtime condition.
- Capability mismatches surface as errors: a provider name that cannot serve
  the requested mode is a configuration bug the user should see.
- Unknown protocols fall back to OpenAI only for wire dispatch; the strict
  provider catalog still rejects unknown protocol keys at create/update time.
- Queue caps are now checked after generation resolution. Image error ordering
  changes slightly (a full queue reports queue-full even if the connection is
  also broken), and the check is no longer a TOCTOU pair.

**Verification**
- New tests: `api/protocol_test.go` (OpenAI + KoboldCpp wire bodies, request
  JSON ordering, unknown-protocol fallback), `image/driver_test.go` (mode
  defaults, explicit capability errors, registration guards).
- Existing suites cover both dispatch paths unchanged (streaming, reasoning,
  Kobold prompt/health, image generation, queue caps, request dedupe).
- Go `./...`, vet, gofmt, golangci-lint, docs check.

## 2026-11-17 - Phase 23: one prompt pipeline (T1, rank 5)

**Scope**
- New `server/src/chat/prompt` package: `Messages(blocks, Rules)` is the only
  block→message transform. It expands `{{user}}`, applies inbound regex, tags
  member turns (`Name: ` when the roster has >1 name), clamps roles, and merges
  consecutive same-role runs. Scene, party (single/grouped/regenerate),
  universe reaction, image-textgen, and the debug preview all call it;
  `messagesFromPayload` is deleted.
- Party prompts are assembled as blocks (`SourcePartyPrompt` pre/post,
  `SourceCharacterInfo` sheet, history, injected main reply, directive) and
  converted by the shared pipeline. Consequences: the pre and sheet merge into
  one system message, and inbound regex/`{{user}}` now apply to party pre,
  sheet, main reply, and directive.
- Speaker tags resolve from the **whole roster** (`memberNameMap`), so a
  historical speaker stays attributable after leaving the cast. The tag
  threshold (>1 name) is unchanged.
- `chat/prompt.Budget` estimates the prompt against the Scroll's `max_window`,
  trims the oldest volatile turns then the summary head, and never trims the
  cached prefix, instruction blocks, or the newest chat turn. The debug preview
  reports `tail_tokens`, `budget_trimmed`, and `budget_over`.
- `user.config.chat.final_message_role` (`user` default, `system` opt-in)
  moves the **trailing instruction block** (universe prompt, party prompt,
  card/scenario post instruction) to `system`. A trailing chat turn is never
  rewritten. Implements D-039, D-042 and closes the `TODO(final-role)` marker.
- `PreviewPayload` builds the draft as a normal user block through the same
  pipeline (macros/regex/merge now match the wire) and returns the budget
  metadata; the payload viewer shows it.

**Decisions**
- One transform, many builders: builders own *which* blocks exist; the prompt
  package owns *how* blocks become messages. No second macro/regex/merge path.
- Budget trims history only. Instructions and the current prompt are load-bearing;
  an over-budget prompt reports `budget_over` instead of silently dropping them.
- The party pre and sheet are adjacent system blocks, so merging them is the
  shared rule, not a party special case.

**Verification**
- Golden provider arrays pinned before the refactor (`chat/testdata/*.golden`,
  `-update` flag local only): scene, party individual, party grouped, universe
  reaction, preview draft. The reviewed diff is exactly the intended changes:
  party pre+sheet merge and preview macro expansion.
- New tests: `chat/prompt` transform/budget tables; party inbound regex;
  historical-speaker tags; final-role setting; preview budget metadata.
- Go `./...`, vet, gofmt, golangci-lint, webui `npm test` + build, docs check.

## 2026-11-17 - Phase 22: integrity hardening (T0)

**Scope**
- Profile settings writes are sparse: `PATCH /user` shallow-merges
  `config` keys (optional `clear`) instead of requiring a whole-object PUT.
  The webui now has one cached profile (`state/profile.ts`) with a serialized
  write queue, optimistic config updates, and one `/user` read for every
  screen; the compressor/history/debug localStorage mirrors are offline
  fallbacks only.
- Draft mutation paths take the per-chat lock: `CreateDraft`,
  `CreateTurnGroup`, `SelectDraftVariant`, `UpdateDraftVariant`,
  `addDraftVariant`, `ListDraftGroups`/`ListDrafts`, `EnsureGreetingGroup`,
  `DeleteGreetingDraft`, `DeleteDraftsForMember`. Internal `*Locked` variants
  are used by `applySettingsLocked` and `DeletePartyMember` so the lock is
  never re-entered.
- Swipe/regenerate no longer loses replies: `storage.ReopenGroup` upserts the
  group, deletes the committed turns, clears stale drafts, and inserts the new
  drafts in one transaction (the old code ignored both errors); `RegenerateTurn`
  holds the chat lock across read/validate/reopen and releases it before prompt
  assembly and streaming.
- Party config writes re-read the row under the chat lock
  (`mutatePartyConfig`), so a UI trigger toggle and an in-flight generation
  cannot clobber each other's keys (legacy snapshot writes removed).
- Session creation commits settings + roster + seeded ids in one transaction
  (`storage.InitChatSession`); branch clone inserts turns and remaps their
  reply/anchor ids in one transaction (`storage.InsertChatTurnsRemapped`) and
  writes the roster in one batch; range delete removes turns and anchored image
  rows together (`storage.DeleteChatTurnsFromPositionWithImages`) and deletes
  asset files after commit; the auto-image counter increments atomically
  (`storage.BumpSettingInt`).
- `CreateSession` removes its empty chat DB when a later step fails.

**Decisions**
- The server merges profile config; the client never sends a whole-config blob.
  Top-level keys are the merge unit because each domain is owned whole by one
  screen.
- Draft/party mutations stay serialized by the striped chat lock; the lock is
  still never held across provider calls.
- Branch lorebook rows and image asset files remain compensating copies outside
  the session transaction (see D-049); settings, roster, and turns are atomic.

**Verification**
- Go `./...` tests + vet + gofmt; new tests:
  `TestPartyConfigMutationKeepsConcurrentWrites`, `TestReopenGroupIsAtomic`,
  `TestPatchUserMergesConfig`. Webui `npm test` (232) + `npm run build`.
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
