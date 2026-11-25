# History

Phase-level log of milestones and decisions. Add an entry at the end of each
phase; do not log every commit here.

## 2026-11-25 - Guided step base and correctness close-out

**Scope**
- Added `GuidedStepBase`, a reactive LitElement base (chosen over a
  controller/mixin) that owns guide load, override diff, debounced
  request-sequenced preview, server `output_cap` fit text, brief/review state,
  and error/retry. The universe/scenario/greeting steps are now markup plus
  hooks; the wizard and standalone dialog hosts are unchanged (D-147).
- Closed the behavior/cleanup slices in `correctness-hardening.md`: continue
  origin exposed in the history filter, debug image lab canonicalized on
  `IMAGE_FOCUS`/`free`, dead `storage.NextImagePosition` and
  `chat.extractReplyBlocks` removed, and context-inspector overrides routed
  through `sparseFields`/`clearFields`.
- Docs QA: `docs/README.md` gained the landed `ui-picker`,
  `entity-imagine-async`, and `server-seams` plans, `D-147` moved to
  `archive/deferred-resolved.md`, and stale `NextImagePosition` references in
  the image-history plan were corrected.

**Open**
- The nine subsystem pages still need their per-page verification passes
  (D-154).
- `R-208`, `R-215`/`R-216`, `R-211`, and the parked H3 refactors are deferred;
  product queue is `D-143`, `D-157`, `D-158`.

## 2026-11-25 - Tier 1 architecture trimmed

**Scope**
- Rewrote `ARCHITECTURE.md` from 26.6 KB to 9.1 KB: process boundaries, package
  split, storage tiers, config scopes, request/write/invalidation lifecycle,
  four core invariants, top-level layout, and the subsystem index.
- Removed the status snapshot (feature inventory), the per-file Go listings, the
  duplicated storage-tier and prompt-order sections, and the compression deep
  dive. The verified compression write path moved to
  `subsystems/prompting.md`.
- Corrected stale claims: three storage tiers (not "two"), the shipped WebUI
  (not "Frontend (planned)"), the completed configuration seed contract (no
  pending "C1"), the Scroll window story (MCW chain with `DefaultMaxWindow`
  48000 and auto `MCW/4000` clamped 4..32, not "24k-48k" / `RB = 16`), and the
  verbatim tail (newest turns with `recent_rounds` default 4, not "latest 4
  turns").

**Open**
- The nine subsystem pages still need their per-page verification passes
  (D-154).

## 2026-11-25 - Documentation archive hygiene

**Scope**
- Closed material left the active surface; no content was deleted except one
  stub.
- `docs/deferred.md` is open-only: 116 resolved rows moved to
  `docs/archive/deferred-resolved.md` (158 -> 42 rows).
- `docs/history.md` keeps 2026-11-22 onward (787 lines); 2026-11-21 and earlier
  moved to `docs/archive/logs/2026-11-foundation.md`.
- Deleted `docs/plans/import-export-and-naming.md`, a "moved" stub pointing at
  an absolute local path; the notes live in `identity-and-sharing.md`.
- Bannered `systems.md`, `database.md`, `auth.md`, `routing.md`,
  `agent-reference.md`, and `scrollcache.md` with their canonical owner and fold
  target; `docs/README.md` demotes them to a "Legacy pages (fold pending)"
  table instead of "Start here".

**Open**
- D-154 still needs the per-page verification passes and those folds; landed
  plans wait for their inbound-link rewrites before moving to `archive/plans/`.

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

Older entries (2026-11-21 and earlier) are archived in
[archive/logs/2026-11-foundation.md](archive/logs/2026-11-foundation.md).
