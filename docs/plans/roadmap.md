# Roadmap and Planning Structure (2026-11-18)

> **Status:** inventory reference. The **sequencing** was superseded by
> [foundation-replan.md](foundation-replan.md) (2026-11-21), which closed
> 2026-11-22; there is no active sequence now. This file remains the track
> inventory and the verified baseline (refreshed 2026-11-20 by FH-16); put new
> sequencing in [deferred.md](../deferred.md) or a feature plan, not here.
>
> **Premise:** the system is undeployed. Breaking changes are allowed. Prefer
> one implementation with several consumers over two paths kept in sync. Every
> packet below is independently shippable and behavior-preserving unless it is
> explicitly a feature packet.

## How to read this plan

Four tracks, one ID scheme:

| Track | Prefix | Meaning |
|---|---|---|
| Implement | `FEAT-*` | Missing capability or deferred feature. |
| Improve | `QUAL-*` | Correctness, UX, accessibility, tests, tooling, docs. |
| Refactor â€” generalize | `GEN-*` | One mechanism with one implementation, several consumers. |
| Refactor â€” compartmentalize | `CMP-*` | Split an oversized owner by responsibility, no public API change. |

Rules:

1. **Golden test first** for prompt order, provider bodies, import modes, and
   budget behavior. Those are load-bearing.
2. **Two consumers before a shared module.** If a second consumer does not
   exist, leave the code alone (this is why `storage` repos and `scroll`
   contributors are not re-split further).
3. **No boundary churn.** `chat.Scroll`, `api.Client`, `storage.Manager`, the
   contributor list, and route shapes stay stable unless a packet says so.
4. **Green after every packet:** `gofmt`, `go vet ./...`, `go test ./...`,
   `scripts/check`; `npm test` + `npm run build` for UI packets; `scripts/docs`
   after route/schema/package changes.
5. Deferred IDs (`D-###`) are the durable record. A roadmap packet that is not
   picked up in the current wave moves to [deferred.md](../deferred.md) instead
   of lingering here.

## Baseline (refreshed 2026-11-20)

| Metric | Value |
|---|---|
| Go packages | 45 (including `src/` subpackages and the three `cmd/` tools) |
| Go source / tests | 42,183 / 27,437 lines (209 / 167 files) |
| WebUI source / tests | 43,272 / 10,466 lines (182 / 104 files) |
| `go test ./...` | green (all packages) |
| `npm test` | green (104 files, 547 tests) |
| `golangci-lint run` | 0 issues |
| HTTP route registrations | 167 |
| Typed `route[T]` write helper | 29 call sites |
| Hand-written `errorBody{...}` sites | 124 |
| Largest Go files (`src/`) | `storage/chatlog.go` 952, `auth/auth.go` 664, `api/types.go` 521, `api/manager.go` 517, `scroll/engine.go` 502, `httpapi/api_routes.go` 487 |
| Largest TS files | `universe-editor.ts` 1339, `settings-connections.ts` 891, `app-shell.ts` 834, `party-manager.ts` 824, `state/compressor.ts` 748, `lorebook-entry-editor.ts` 716 |

Refreshed 2026-11-20 after the editor/UI cleanup pass, D-089 (universe
character-card authoring), D-069 (Generation workspace), D-086 (mobile pass),
and the defaults/universe/character folder-naming work. Counts are `wc`-style lines under
`server/src` and `webui/app/src`, measured from the current tree; re-measure
before using these numbers to size new work.


**Healthy â€” do not churn:** dependency direction still holds (`storage` is the
only `database/sql` owner, no cycles), `scroll` is read-only with the ordered
contributor list pinned by a golden test, jobs/pools/SSE replay work, error
codes are machine-readable, prompts flow through one `prompt.Messages`
transform, and asset containment lives in `media`/`imageasset`.

**Already landed â€” do not re-plan:** Phases 22â€“25 (P-01â€¦P-23: profile write
serialization, draft locking, atomic party config, transactional session writes,
one blockâ†’message pipeline, tail budgeting, error codes, `textmatch`, import
engine, change bus, manager splits, library shell, override controller,
connections reactor, accessibility pass, deletion pass). Feature ranks 28â€“41
(per-job cancel, LLM state notes, state table, entity images + Imagine, quick
replies, macros, native multimodal images, server compressor, theming, rail
splitters, debug capture). The recent `pick-panel`/`ui-splitter`/
`ui-multiselect`/header work is also landed.

---

## A. Implement (`FEAT`)

No feature blocks the current stack. Pick by user value, not architecture.

| ID | Item | Notes | Depends | Effort |
|---|---|---|---|---|
| FEAT-01 | **Backup / restore UI** (D-020) â€” **done** (2026-11-18) | `storage.BackupData/CheckData` now back both `dbtool` and the UI. Settings â†’ Backup creates server-side snapshots under `<data>/backups`, lists/downloads them as zip, shows the manifest, and stages a restore that swaps in before the next start (`backup.ApplyPending`). | â€” | M |
| FEAT-02 | **Per-profile public sharing folder** (D-016) â€” **done** (2026-11-19) | `users/<id>/shared/` mirrors the public `data/shared/` rules and routes under `/shared/private`; Settings â†’ Shared shows both cards with upload/import/delete. Backups include the profile folder. | â€” | S |
| FEAT-03 | **Party display modes** â€” **done 2026-11-20** (FH-18) | `party.display` = `panel \| last-reply \| both` picks the reading surface; the panel lists recent committed turns in an anchored popover and hides its swipes in `last-reply`, the tail omits transient party drafts in `panel`, and generation status/compact context are live. Block-level regeneration of consecutive party replies stays open (D-084). | FEAT-04 design, GEN-08 only if it touches builders | M |
| FEAT-04 | **Out-of-turn party generation** â€” **done 2026-11-20** (FH-18) | `party` job kind, `POST /chats/{id}/party/generate`, `Manager.GenerateParty`, and `/party` run the whole party; an optional `member` runs one member's individual prompt and blocks only while that member generates. The panel's âš¡ button drives both. | FEAT-03 | M |
| FEAT-05 | **TTS pipeline** (D-005) | Deferred low priority; the plan is ready in [tts.md](tts.md). Wait for a provider/transport choice. | â€” | Mâ€“L |
| FEAT-06 | **Retrieval / volatile history + websearch** (D-031) | `textmatch` and the vector/RRF fields are ready; embedding generation, vector search, and fusion are not. Low priority until long-chat recall hurts. | â€” | L |
| FEAT-07 | **Chat sharing bundles** (D-038) | Lowest priority; branching already covers internal copies. | â€” | M |
| FEAT-08 | **Generic instruction â†’ parse â†’ dispatch framework** (D-052) â€” **first slice landed 2026-11-20; /db slice landed 2026-11-22** | `server/src/action/` owns strip â†’ parse â†’ dispatch; `<db>` and `<state>` are the built-in actions, and dice (D-054) plus state notes are consumers. Guided card generation (D-053) and expressions (D-056) remain handlers to add; the streamed block gate + `/db` executor slice is landed in [stream-actions-and-db.md](stream-actions-and-db.md). | â€” | M |
| FEAT-09 | **OpenRouter + NanoGPT provider presets** â€” **done** (2026-11-19) | Provider specs now carry `default_base_url` + default chat/models/image paths. OpenRouter uses `https://openrouter.ai/api/v1`; NanoGPT uses `https://api.nano-gpt.com` with `/api/v1` chat/models and root `/v1/images/generations`. | â€” | S |
| FEAT-10 | **LiteLLM model metadata cache** â€” **done** (2026-11-19) | `modelinfo` loads `<data>/cache/litellm-models.json` as an offline fallback, refreshes every 24h, and enriches provider model lists with context/output limits, pricing, mode, and vision/reasoning flags. | â€” | M |
| FEAT-11 | **Image test commands + lab** â€” **done** (2026-11-19) | `/image scene` and `/image raw`; raw skips history/textgen and sends the exact prompt to the driver. Debug â†’ Images (Image lab tab) runs scene/raw and shows job/image results; the separate menu entries were removed in the D-071 revision. | D-071 | Sâ€“M |
| FEAT-12 | **Scroll budget modes (Simple / Traditional / Advanced)** â€” **done** (2026-11-19) | Hard requirements (INSTRUCT/CT/MRT/LB) then a context-scaled AT split (V/C/R/S); removes `min_window`; adds the budget payload, Settings â†’ Scroll, and the segmented context bar. Supersedes [scroll-context-profiles.md](../archive/scroll-context-profiles.md). Design + plan: [scroll-budget.md](scroll-budget.md). | D-080 (budget bar) | L |

## B. Improve (`QUAL`)

| ID | Item | Notes | Source | Effort |
|---|---|---|---|---|
| QUAL-01 | **Versioning policy + first tag** | Landed as [versioning.md](../versioning.md) with the build/schema/bundle/API rules. Next action is a release decision, not more code: tag `v0.1.0` when a wave is presentable, `v1.0.0` only after migration + import + backup gates. | this change | S |
| QUAL-02 | **Tag filters switch to multiselect above ~20 options** â€” **done** (W1-1) | `pick-panel` renders every filter as a chip row (`pick-panel.ts:189-211`, `:417`). Above ~20 options it now switches to the searchable `ui-multiselect` (or a filter mode of it), keeping chips for small sets. | D-070 | S |
| QUAL-03 | **Profile tab reorganization** â€” **done 2026-11-20** | Settings â†’ Profile accumulated identity, party defaults, scroll/cache, prompt defaults, and connection defaults with little inline help. Group them and document each section. | D-066 | M |
| QUAL-04 | **Toggle-switch component** â€” **done 2026-11-20** (`ui-toggle` in party settings and Debug) | One accessible on/off control to replace plain checkboxes in settings and trigger rows. | D-065 | Sâ€“M |
| QUAL-05 | **Built-in theme presets** â€” **done 2026-11-20** (`UI_PRESETS` dark/light/high-contrast) | Bright and low-contrast palettes on the existing `--ui-*` system, with a picker in Appearance. | D-067 | M |
| QUAL-06 | **Popover / anchored panel** â€” **done 2026-11-20** (`ui-popover`; party committed-turn reader + UI kit) | Only when a real consumer appears (party reading mode, quick actions). | D-068 | S-M |
| QUAL-07 | **Unified "Generation" workspace** - **done 2026-11-20** | Connections, Global Queue, and Images are one Generation tab with shared sub-navigation (panes keep their components/layouts); `generationPane(tab)` keeps the old deep links working and the Settings menu nests the panes. | Extend `GENERATION_PANES` when image/queue setup grows another step. | M |
| QUAL-08 | **Menu accessibility follow-up** â€” **done 2026-11-20** | Menus already support click/hover/arrows/Escape/focus restore; complete WAI-ARIA menubar semantics and small-viewport overflow. Also give `pick-panel` filters keyboard navigation. | D-025 | M |
| QUAL-09 | **UI test coverage + coverage gate** â€” **Go gate done** (65% floor); WebUI report/gate remains | Component/state gaps remain. The WebUI suite is green (104 files, 547 tests) but has no coverage report; add one before enforcing. | D-011 | M |
| QUAL-10 | **E2E in CI + menu helper library** â€” **menu helper done**; advisory CI job landed, blocking status open | The CDP harness runs locally and in the manual/tag-only advisory job; promotion waits on a pinned browser image. | D-010, D-027 | M |
| QUAL-11 | **Schema docs from Go types** â€” **request bodies done** (`docs/generated/api-requests.md`); response shapes open | Route tables and request structs are generated; response payloads remain curated prose. | D-015 | M |
| QUAL-12 | **Tooling cleanup** â€” **D-007/D-009 done**; local Windows race run needs a C compiler | D-008 remains: install MinGW/LLVM and set `CGO_ENABLED=1`; `scripts/check -Race` already runs when available. | D-007/008/009 | S |
| QUAL-13 | **Version-doc lockstep** - **current** (profile v10, chat v6 documented) | Keep schema versions, generated facts, and the versioning checklist in the same change as any migration. | this change | S |

## C. Refactor â€” Generalize (`GEN`)

| ID | Item | Evidence | Rule / target | Effort |
|---|---|---|---|---|
| GEN-01 | **One image generation pipeline** â€” **done** (W1-3) | `chat/image.go` (chat scene) and `chat/entity_image.go` (Imagine) repeated native detection, driver selection, textgen call, empty-prompt fallback, template application, macro expansion, and provider reporting. | Shared `resolveImageBackend` + `imageTextgen` in `chat/image_pipeline.go`; the two entry points keep their own prompt builders. | M |
| GEN-02 | **One gallery mutation + route shape** â€” **done 2026-11-20** | `imageasset` owns `Add/Update/Delete/Promote` over the shared `[]Asset`; `httpapi/entity_image_routes.go` has one upload/patch/delete/primary/serve shape plus the shared Imagine tail (`generateGalleryImage`), leaving only thin per-entity wrappers for the manager calls. | Shared helpers landed; a typed generic HTTP adapter was not needed. | M |
| GEN-03 | **One MIMEâ†’extension helper** â€” **done** (W1-3) | `chat/image_prompt.go` (`extensionForMIME`) and `httpapi/entity_image_routes.go` (`generatedAssetExt`) duplicated `media.ExtensionForMIME` plus a PNG fallback. | `media.ExtensionForMIMEOr(mime, fallback)` is the one helper; scene finish, branch copies, and entity Imagine use it. | S |
| GEN-04 | **One request-body entry point** â€” **done** (W1-2) | `api.BuildRequestBody` (`api/transport.go`) was a duplicate of `api.BuildBody` (`api/protocol.go:47-51`); only `chat/chat.go` called the alias. | Deleted the alias; the debug payload preview and protocol tests use `BuildBody`. | S |
| GEN-05 | **Finish typed route-helper adoption** - **closed 2026-11-22** | The clean JSON write resources are converted: `state` per-row writes, image start/regenerate (202), and token counting, on top of the earlier user/promptbook/lorebook/compression sites - 43 `route[T]` call sites, 21 hand-written `decodeBody` sites left. The remainder are the deliberate exceptions documented in `route.go`: auth/account/admin (cookies, guards, per-case bodies), job starts (SSE branch), multipart/raw uploads, provider diagnostics (guided), per-case status/body handlers (character import, universe copy, entity Imagine, bundle format check), and the optional-body draft commit. | Extend `route`/`handleErr` only when a listed exception grows a standard shape; never convert by changing a response body. | M |
| GEN-06 | **Shared combobox core for select/multiselect** â€” **done 2026-11-20** | `combobox.ts` owns search filtering (`filterCombobox`), enabled-item navigation (`first/last/move`), open keys, and fixed anchored menu geometry (`measureComboboxMenu`/`sameMenuPosition`). `ui-select` and `ui-multiselect` keep their own trigger/chip views; the multiselect now uses the same fixed menu placement, so filter suggestions cannot be clipped by a panel. | Shared core landed; the single-select vs chip views stay separate by design. | M |
| GEN-07 | **Cache-hint wrappers (optional)** â€” **evaluated 2026-11-20: not planned** | `contextWindowFor`/`contextWindowPartyFor` and `applyCacheHints`/`applyPartyCacheHints` differ only by the Scroll identity mode. Those are the only two modes: main scene/reply and the party short-format payload. | Keep the two wrappers and document the deliberate duplication; collapse to a kind parameter only when a third identity mode (or a third cache entry kind) actually appears. | S |
| GEN-08 | **Reaction prompt builder** â€” **done 2026-11-20** | `reactionPlan`/`reactionMessages` already own the shared assembly for all five layouts (universe user/party/short, party piggyback/short): one ordered `blocks()` plus shared main-reply, reaction-wrap, pacing, post, and final appenders. Added golden tests for every layout and the shared wrapping, and made empty pre/post blocks no-ops. The remaining switch only encodes each layout's order. | Keep the layout switch; collapse further only if FEAT-03/04 changes the piece order or a third reaction surface appears. | Mâ€“L |

## D. Refactor â€” Compartmentalize (`CMP`)

| ID | Owner | Split | Target |
|---|---|---|---|
| CMP-01 | `chat/chat.go` (925 â†’ 176) â€” **done** (2026-11-18) | `session_create.go` (CreateSessionOpts/CreateSession), `turns.go` (append/edit/delete/move/list/get + greeting sync + ContextWindow), `preview.go` (PayloadPreview + party previews), `session_info.go` (SessionInfo type/view), `party_facade.go` (roster facade), `lifecycle.go` (keepalive/close/delete/notify/compress hook), `refs.go` (parseRefs). `chat.go` keeps the package doc, Scroll boundary, settings keys, Manager, constructor, locks, connection helpers, dependency setters. | No file > ~400; public `*Manager` API unchanged; tests pass without edits. |
| CMP-02 | `lorebooks/lorebooks.go` â€” **done 2026-11-20** | Split into `spec.go` (types, Normalize, Spec, Validate), `evaluate.go` (trigger/turn/window/Evaluate), and `render.go` (baked/append/update/transient). | Engine policy unchanged. |
| CMP-03 | `lorebookmgr/manager.go` â€” **done 2026-11-20** | Split into `target.go` (type/target/return + validation), `books.go`, `entries.go`, and `resolve.go`; `home.go` owns the storage adapters. | Manager surface unchanged. |
| CMP-04 | `character/character.go`, `universe/manager.go` â€” **done 2026-11-20** | Character split into `sheet.go`, `import.go`, `templates.go`, and `render.go`; universe into `types.go`, `lorebook.go`, `import.go`, and `manager.go`. | No behavior change. |
| CMP-05 | `chat/party.go` â€” **done 2026-11-20** | Split into `party_settings.go`, `party_roster.go`, `party_triggers.go`, `party_turns.go`/`party_universe.go`/`party_prompt.go`; `partyconfig.go` keeps the atomic mutation. | No behavior change. |
| CMP-06 | `storage/chatlog.go` â€” **done 2026-11-21** | `chatlog.go` (row type/constants + append/insert + tx helpers), `chatlog_read.go` (list/window/count/by-id + scan), `chatlog_edit.go` (meta/staleness/text), `chatlog_compressed.go` (compressor state), `chatlog_position.go` (move/rebalance), `chatlog_delete.go` (row/range/image cleanup). | Storage stays the only SQL importer; no behavior change. |
| CMP-07 | `auth/auth.go` (**done 2026-11-22**) | Split into `auth.go` (package doc, constants/errors, account/session/device/invite types, `Manager` + `New`), `accounts.go` (auth mode, account CRUD/auth, last-admin protection, password hashing), `sessions.go` (access sessions, attestation, listing/revocation/cleanup), and `invitations.go` (invite issue/validate/accept/cancel/cleanup); token signing/rotation stays in `session_tokens.go`. | No behavior change. |
| CMP-08 | WebUI orchestration â€” **closed 2026-11-22** | Auth gate, window/open-overlay routing, connection polling, model catalog, and profile writes live in state controllers. `app-shell.ts` now renders its chrome through `components/shell-views.ts` (login gate, fault/step-up banners, landing/chat header, workspace/explorer, defaults picker, master/child overlay hosts) and keeps lifecycle/routing/action ownership; `party-manager.ts` renders its tabbed panel, settings form, and trigger modal through `party-manager-views.ts`; `settings-connections.ts` already renders through `connection-editor-views.ts`/`connection-form-views.ts` and keeps selection/loading/persistence. Extend the host-view module when a screen grows markup; no further controller extraction without a second consumer. | Extract selection/render orchestration only; leave the elements' public props/events intact. |
| CMP-09 | WebUI screens â€” **closed 2026-11-22** | `chat-lorebook.ts`, `chat-explorer.ts`, and `context-inspector.ts` render through view modules, and `last-reply.ts` now renders its committed-turn action row, swipe originals, draft carousels, and pending/live boxes through `last-reply-views.ts` (ordering stays in `last-reply-boxes.ts`); the element keeps the store subscription, snapshots, and draft/greeting actions. | Move markup into the view module when a screen next grows; no element owns a growing `render()` body. |
| CMP-10 | `api/types.ts` â€” **done 2026-11-20** | Split by domain into `types-*.ts` behind the `types.ts` barrel. | Type-only move; imports keep working through the barrel. |

**Do not split:** `scroll/*` (largest 487, cohesive), `chat/prompt`, `imageasset`,
`media`, `macros`, `textmatch`, `notify`, and storage repos that already map one
table family per file. Line count alone is not a reason.

---

## Sequencing

Wave 1 (small, immediate) â€” **complete**; detailed execution plan: [wave-1.md](../archive/wave-1.md).

1. **QUAL-01 / QUAL-13** â€” keep the versioning doc and schema versions honest.
2. **QUAL-02 / D-070** â€” filter multiselect; uses/extends `ui-multiselect`.
3. **GEN-04** â€” delete the `BuildRequestBody` alias.
4. **GEN-01 / GEN-03** â€” image pipeline stages + one extension helper, with a
   golden test for both scene and entity output.

Wave 2 (navigation + data safety):

5. **CMP-01** â€” **done 2026-11-18**: `chat/chat.go` split by responsibility;
   this was the biggest day-to-day reading cost.
6. **FEAT-01** â€” **done 2026-11-18**: backup/restore UI (Settings â†’ Backup)
   with server-side snapshots, zip download, and a restart-applied restore.
7. **GEN-02** â€” gallery helpers/routes, if CMP-04 has not already touched them.

Wave 3 (feature + consolidation):

8. **FEAT-02** â€” per-profile sharing folder.
9. **CMP-02 / CMP-03 / CMP-04** â€” lorebook engine, lorebook manager, and
   character/universe owners.
10. **FEAT-03 / FEAT-04** â€” **done 2026-11-20**: party display modes and
    out-of-turn generation (party-wide + per-member) reuse `reactionPlan`; no
    fourth prompt builder was added.
11. **CMP-08 / CMP-09** â€” split the three largest screens touched by the party
    and history work.
12. **QUAL-03â€¦QUAL-10** â€” settings/UX/testing follow-ups as capacity allows.

Wave 4 (deferred features): FEAT-05â€¦FEAT-08 by user value, not by plan order.
TTS stays last unless spoken replies are requested; retrieval stays low and chat
bundles stay lowest.

## Gates and verification

- **Server:** `gofmt`, `go vet ./...`, `go test ./...`; `scripts/check.ps1` at
  each wave boundary.
- **Refactors:** add or extend the golden test **before** moving code (message
  arrays per response kind, both protocol bodies, import actions, budget
  trimming, gallery add/update/delete).
- **Schema/route/package changes:** run `scripts/docs.ps1`; never hand-edit
  `docs/generated/`.
- **UI:** `npm test`, `npm run build`; component tests for any extracted state
  controller or shared combobox behavior.
- **1.0 gate:** a schema migration exercised on a copy of a real data directory,
  a bundle imported across a version boundary, and operator-usable backup/
  restore (FEAT-01).

## Risk register

| Risk | Mitigation |
|---|---|
| Over-abstraction from a helper with one caller | Two-consumer rule; delete dead helpers in the same change. |
| Prompt-cache regression from reordering blocks | Contributors untouched; block-order golden test stays; builders only add/remove tail blocks at documented seams. |
| Image refactor changing wire bodies | Golden test both scene and entity Imagine before GEN-01; keep `image.Request` as the boundary. |
| Route churn while converting to `route[T]` | One resource file per packet; no behavior edits mixed with the conversion. |
| Concurrent work in the tree | Small packets; rebase before a split; never move a file and change behavior in the same commit. |
| Feature work re-creating a removed path | Every feature packet names the one existing mechanism it extends (job runner, driver, contributor, gallery helper). |

## Deferred map

| Roadmap | Deferred IDs |
|---|---|
| FEAT-01â€¦FEAT-08 | D-020, D-016, D-005, D-031, D-038, D-052â€”D-056 |
| Mobile / responsive UI | Resolved 2026-11-20 (D-086 same-bundle pass + installable PWA) |
| Universe authoring | D-088 (Images tab bulk/edit), D-097 (card-level regex/tracking rules) |
| Editor UX | Resolved 2026-11-20 (D-093 unified label tooltips, D-094 editor token counters) |
| Packaging | D-087 (Windows companion bootstrapper/installer) |
| QUAL-02â€¦QUAL-12 | D-070, D-066, D-065, D-067, D-068, D-025, D-011, D-010, D-027, D-015, D-007â€”D-009 |
| GEN-01â€¦GEN-08 | replaces the remaining duplication called out by priority-audit N-06â€¦N-11; no new `D-*` unless an item slips a wave |
| CMP-01â€¦CMP-10 | continuation of P-16â€¦P-22; no new `D-*` |

Resolved entries stay closed; do not renumber them. New durable deferrals go to
[deferred.md](../deferred.md) with the next free `D-###`.

