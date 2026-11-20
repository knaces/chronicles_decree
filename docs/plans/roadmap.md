# Roadmap and Planning Structure (2026-11-18)

> **Status:** inventory reference. The **sequencing** is superseded by
> [foundation-hardening.md](foundation-hardening.md) (2026-11-19), which
> re-checks the tree, prioritizes foundation hardening, and reconciles stale
> statuses. This file remains the track inventory and the verified baseline
> (refreshed 2026-11-20 by FH-16); put new sequencing in the hardening plan.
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
| Refactor — generalize | `GEN-*` | One mechanism with one implementation, several consumers. |
| Refactor — compartmentalize | `CMP-*` | Split an oversized owner by responsibility, no public API change. |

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
| Go packages | 43 (41 under `src/`, including the root and `chat/prompt`; 2 `cmd/`) |
| Go source / tests | 40,804 / 25,278 lines (202 / 154 files) |
| WebUI source / tests | 38,211 / 8,034 lines (167 / 85 files) |
| `go test ./...` | green (all packages) |
| `npm test` | green (89 files, 461 tests) |
| `golangci-lint run` | 0 issues |
| HTTP route registrations | 161 |
| Typed `route[T]` write helper | 18 call sites |
| Hand-written `errorBody{...}` sites | 124 |
| Largest Go files | `storage/chatlog.go` 952, `cmd/docsgen/main.go` 824, `auth/auth.go` 664, `api/types.go` 521, `api/manager.go` 517, `scroll/engine.go` 502, `httpapi/api_routes.go` 468, `lorebooks/spec.go` 465 |
| Largest TS files | `settings-connections.ts` 886, `app-shell.ts` 803, `universe-editor.ts` 710, `party-manager.ts` 671, `connection-form-views.ts` 637, `state/compressor.ts` 637, `lorebook-entry-editor.ts` 631, `last-reply.ts` 617 |

Refreshed by FH-16 after the hardening waves (FH-00 to FH-15): the largest
owners shrank through the server/UI compartmentalization packets, and the
baseline counts the post-split tree. Re-measure before using these numbers to
size new work.


**Healthy — do not churn:** dependency direction still holds (`storage` is the
only `database/sql` owner, no cycles), `scroll` is read-only with the ordered
contributor list pinned by a golden test, jobs/pools/SSE replay work, error
codes are machine-readable, prompts flow through one `prompt.Messages`
transform, and asset containment lives in `media`/`imageasset`.

**Already landed — do not re-plan:** Phases 22–25 (P-01…P-23: profile write
serialization, draft locking, atomic party config, transactional session writes,
one block→message pipeline, tail budgeting, error codes, `textmatch`, import
engine, change bus, manager splits, library shell, override controller,
connections reactor, accessibility pass, deletion pass). Feature ranks 28–41
(per-job cancel, LLM state notes, state table, entity images + Imagine, quick
replies, macros, native multimodal images, server compressor, theming, rail
splitters, debug capture). The recent `pick-panel`/`ui-splitter`/
`ui-multiselect`/header work is also landed.

---

## A. Implement (`FEAT`)

No feature blocks the current stack. Pick by user value, not architecture.

| ID | Item | Notes | Depends | Effort |
|---|---|---|---|---|
| FEAT-01 | **Backup / restore UI** (D-020) — **done** (2026-11-18) | `storage.BackupData/CheckData` now back both `dbtool` and the UI. Settings → Backup creates server-side snapshots under `<data>/backups`, lists/downloads them as zip, shows the manifest, and stages a restore that swaps in before the next start (`backup.ApplyPending`). | — | M |
| FEAT-02 | **Per-profile public sharing folder** (D-016) — **done** (2026-11-19) | `users/<id>/shared/` mirrors the public `data/shared/` rules and routes under `/shared/private`; Settings → Shared shows both cards with upload/import/delete. Backups include the profile folder. | — | S |
| FEAT-03 | **Party display modes** | Temporary code calls this out: committed party turns only appear in the main tail, the panel mirrors live drafts, and the popout has no full-message surface. Add `panel \| last-reply \| both`, swipe controls, generation status, compact context, and block-level regeneration for consecutive party replies. | FEAT-04 design, GEN-08 only if it touches builders | M |
| FEAT-04 | **Out-of-turn party generation** — **partially landed** (2026-11-19) | Party-wide generation landed: `party` job kind, `POST /chats/{id}/party/generate`, `Manager.GenerateParty`, `/party`, and the panel ⚡ button. Remaining: a per-member **Generate** action that runs one member's individual prompt and appends to an open or standalone party-only group, disabled while that member or the main turn runs. | FEAT-03 | M |
| FEAT-05 | **TTS pipeline** (D-005) | Deferred low priority; the plan is ready in [tts.md](tts.md). Wait for a provider/transport choice. | — | M–L |
| FEAT-06 | **Retrieval / volatile history + websearch** (D-031) | `textmatch` and the vector/RRF fields are ready; embedding generation, vector search, and fusion are not. Low priority until long-chat recall hurts. | — | L |
| FEAT-07 | **Chat sharing bundles** (D-038) | Lowest priority; branching already covers internal copies. | — | M |
| FEAT-08 | **Generic instruction → parse → dispatch framework** (D-052) | Only when a third parser is scheduled. Then guided card generation (D-053), dice (D-054), and expressions (D-056) become handlers instead of new bespoke paths. | — | M |
| FEAT-09 | **OpenRouter + NanoGPT provider presets** — **done** (2026-11-19) | Provider specs now carry `default_base_url` + default chat/models/image paths. OpenRouter uses `https://openrouter.ai/api/v1`; NanoGPT uses `https://api.nano-gpt.com` with `/api/v1` chat/models and root `/v1/images/generations`. | — | S |
| FEAT-10 | **LiteLLM model metadata cache** — **done** (2026-11-19) | `modelinfo` loads `<data>/cache/litellm-models.json` as an offline fallback, refreshes every 24h, and enriches provider model lists with context/output limits, pricing, mode, and vision/reasoning flags. | — | M |
| FEAT-11 | **Image test commands + lab** — **done** (2026-11-19) | `/image scene` and `/image raw`; raw skips history/textgen and sends the exact prompt to the driver. Debug → Images runs scene/raw and shows job/image results. Menu entry deferred as D-071. | D-071 | S–M |
| FEAT-12 | **Scroll budget modes (Simple / Traditional / Advanced)** — **done** (2026-11-19) | Hard requirements (INSTRUCT/CT/MRT/LB) then a context-scaled AT split (V/C/R/S); removes `min_window`; adds the budget payload, Settings → Scroll, and the segmented context bar. Supersedes [scroll-context-profiles.md](scroll-context-profiles.md). Design + plan: [scroll-budget.md](scroll-budget.md). | D-080 (budget bar) | L |

## B. Improve (`QUAL`)

| ID | Item | Notes | Source | Effort |
|---|---|---|---|---|
| QUAL-01 | **Versioning policy + first tag** | Landed as [versioning.md](../versioning.md) with the build/schema/bundle/API rules. Next action is a release decision, not more code: tag `v0.1.0` when a wave is presentable, `v1.0.0` only after migration + import + backup gates. | this change | S |
| QUAL-02 | **Tag filters switch to multiselect above ~20 options** — **done** (W1-1) | `pick-panel` renders every filter as a chip row (`pick-panel.ts:189-211`, `:417`). Above ~20 options it now switches to the searchable `ui-multiselect` (or a filter mode of it), keeping chips for small sets. | D-070 | S |
| QUAL-03 | **Profile tab reorganization** — **done 2026-11-20** | Settings → Profile accumulated identity, party defaults, scroll/cache, prompt defaults, and connection defaults with little inline help. Group them and document each section. | D-066 | M |
| QUAL-04 | **Toggle-switch component** | One accessible on/off control to replace plain checkboxes in settings and trigger rows. | D-065 | S–M |
| QUAL-05 | **Built-in theme presets** | Bright and low-contrast palettes on the existing `--ui-*` system, with a picker in Appearance. | D-067 | M |
| QUAL-06 | **Popover / anchored panel** — **done 2026-11-20** (`ui-popover`; party committed-turn reader + UI kit) | Only when a real consumer appears (party reading mode, quick actions). | D-068 | S-M |
| QUAL-07 | **Unified "Generation" workspace** | Optional merge of Connections, Global Queue, and Images once Settings is reworked. | D-069 | M |
| QUAL-08 | **Menu accessibility follow-up** — **done 2026-11-20** | Menus already support click/hover/arrows/Escape/focus restore; complete WAI-ARIA menubar semantics and small-viewport overflow. Also give `pick-panel` filters keyboard navigation. | D-025 | M |
| QUAL-09 | **UI test coverage + coverage gate** | Component/state gaps remain (D-011). Add a coverage report first; enforce only after a stable baseline. | D-011 | M |
| QUAL-10 | **E2E in CI + menu helper library** | The CDP harness is local-only and menu paths traverse shadow roots inline. | D-010, D-027 | M |
| QUAL-11 | **Schema docs from Go types** | Route tables are generated; request/response payloads are curated prose. | D-015 | M |
| QUAL-12 | **Tooling cleanup** | Local `go test -race` on Windows (D-008), deeper frontend route extraction in `docsgen` (D-009), absorb the archived spec (D-007). | D-007/008/009 | S |
| QUAL-13 | **Version-doc lockstep** | Corrected `database.md` (chat schema is v5). Keep schema versions, generated facts, and the versioning checklist in the same change as any migration. | this change | S |

## C. Refactor — Generalize (`GEN`)

| ID | Item | Evidence | Rule / target | Effort |
|---|---|---|---|---|
| GEN-01 | **One image generation pipeline** — **done** (W1-3) | `chat/image.go` (chat scene) and `chat/entity_image.go` (Imagine) repeated native detection, driver selection, textgen call, empty-prompt fallback, template application, macro expansion, and provider reporting. | Shared `resolveImageBackend` + `imageTextgen` in `chat/image_pipeline.go`; the two entry points keep their own prompt builders. | M |
| GEN-02 | **One gallery mutation + route shape** | `character/images.go` (134) and `universe/images.go` (144) repeat add/update/delete/set-primary; `httpapi/entity_image_routes.go:138-221` and `:330-397` repeat five handlers each. | Add slice-level gallery helpers in `imageasset` (add/update/delete/primary) and thin per-entity wrappers. A typed generic HTTP adapter is optional — do not force it if signatures fight. | M |
| GEN-03 | **One MIME→extension helper** — **done** (W1-3) | `chat/image_prompt.go` (`extensionForMIME`) and `httpapi/entity_image_routes.go` (`generatedAssetExt`) duplicated `media.ExtensionForMIME` plus a PNG fallback. | `media.ExtensionForMIMEOr(mime, fallback)` is the one helper; scene finish, branch copies, and entity Imagine use it. | S |
| GEN-04 | **One request-body entry point** — **done** (W1-2) | `api.BuildRequestBody` (`api/transport.go`) was a duplicate of `api.BuildBody` (`api/protocol.go:47-51`); only `chat/chat.go` called the alias. | Deleted the alias; the debug payload preview and protocol tests use `BuildBody`. | S |
| GEN-05 | **Finish typed route-helper adoption** | 12 `route[T]` call sites vs 149 route registrations. Hand-written decode/status/error blocks still vary. | Convert one resource file per packet; do not do a 149-handler sweep. Behavior-preserving. | M |
| GEN-06 | **Shared combobox core for select/multiselect** | `ui-select.ts` (583) and `ui-multiselect.ts` (328) both implement query filtering, suggestion state, Arrow/Enter/Escape handling, and an anchored list. | Extract the query/navigation core; keep single-select vs chips as the differing view. This is the cheapest route to QUAL-02. Gate: only if the filter mode actually uses it. | M |
| GEN-07 | **Cache-hint wrappers (optional)** | `contextWindowFor`/`contextWindowPartyFor` and `applyCacheHints`/`applyPartyCacheHints` (`chat/prompt_identity.go:14-36`, `:97-120`) differ only by payload kind. | Collapse with a kind parameter **only when** a third identity mode appears; otherwise the duplication is clearer than the parameter. | S |
| GEN-08 | **Reaction prompt builder (conditional)** | `partyMessages`/`partyPiggybackMessages`/`partyShortMessages` (`chat/party_prompt.go`) and `universeResponseMessages`/`universeShortBlocks` (`chat/universe_prompt.go`) repeat prefix/tail/wrap/budget assembly. | Only if FEAT-03/04 touches the builders. Golden-test every mode first; the current split is readable. | M–L |

## D. Refactor — Compartmentalize (`CMP`)

| ID | Owner | Split | Target |
|---|---|---|---|
| CMP-01 | `chat/chat.go` (925 → 176) — **done** (2026-11-18) | `session_create.go` (CreateSessionOpts/CreateSession), `turns.go` (append/edit/delete/move/list/get + greeting sync + ContextWindow), `preview.go` (PayloadPreview + party previews), `session_info.go` (SessionInfo type/view), `party_facade.go` (roster facade), `lifecycle.go` (keepalive/close/delete/notify/compress hook), `refs.go` (parseRefs). `chat.go` keeps the package doc, Scroll boundary, settings keys, Manager, constructor, locks, connection helpers, dependency setters. | No file > ~400; public `*Manager` API unchanged; tests pass without edits. |
| CMP-02 | `lorebooks/lorebooks.go` (809) | `spec.go` (types, Normalize, Spec, Validate), `evaluate.go` (Triggered/trigger/turn/window/Evaluate), `render.go` (baked/append/update/transient). | Engine policy unchanged; only moves. |
| CMP-03 | `lorebookmgr/manager.go` (720) | `target.go` (type/target/return parsing + validation), `books.go` (listing/filtering/book detail), `entries.go` (entry CRUD + emit), `resolve.go` (ResolveChat). `home.go` already owns storage adapters. | Manager surface unchanged. |
| CMP-04 | `character/character.go` (737), `universe/manager.go` (679) | Character: `sheet.go` (types/normalize/validate/records), `manager.go` (CRUD), `import.go` (ImportSheet/Import/templates). Universe: extract lorebook CRUD to `lorebook.go` and folder copy/import to `import.go`. | Keep asset/gallery ops in their existing `images.go`. |
| CMP-05 | `chat/party.go` (550) | `party_settings.go` (settings/patch/apply/effective), `party_roster.go` (add/seed/persona/normalize), `party_triggers.go` (trigger types); `partyconfig.go` keeps the atomic mutation. | Avoid a third party file that only forwards. |
| CMP-06 | `storage/chatlog.go` (907) | `chatlog_write.go` (append/insert/meta/staleness), `chatlog_read.go` (list/window/count/by-id), `chatlog_position.go` (edit/delete/move/rebalance), `chatlog_compressed.go` + `chatlog_delete.go` (range/image cleanup). | Storage stays the only SQL importer. **Optional:** high cohesion means line count alone is not a reason. |
| CMP-07 | `auth/auth.go` (612) | `accounts.go`, `sessions.go`, `invitations.go` (only if auth is touched again). | No behavior change. |
| CMP-08 | WebUI orchestration | `app-shell.ts` (826): extract window/open-overlay navigation and the auth gate into state controllers. `settings-connections.ts` (848): move model/address caching to a state module, leaving selection + forms. `party-manager.ts` (840): extract the trigger modal and party-draft actions. | Screens keep their public element tags and events. |
| CMP-09 | WebUI screens | `chat-lorebook.ts` (701) → books pane / entries pane / editor host; `chat-explorer.ts` (660) → last-chat + chat list + new-chat form; `context-inspector.ts` (630) → settings tab / block views; `last-reply.ts` (591) → pending/stream boxes if FEAT-03 grows it. | One concern per file; shared primitives stay. |
| CMP-10 | `api/types.ts` (950) | Split by domain (`connections`, `chats`, `party`, `images`, `entities`, `settings`) behind a barrel re-export. | Type-only move; imports keep working through the barrel. |

**Do not split:** `scroll/*` (largest 487, cohesive), `chat/prompt`, `imageasset`,
`media`, `macros`, `textmatch`, `notify`, and storage repos that already map one
table family per file. Line count alone is not a reason.

---

## Sequencing

Wave 1 (small, immediate) — **complete**; detailed execution plan: [wave-1.md](wave-1.md).

1. **QUAL-01 / QUAL-13** — keep the versioning doc and schema versions honest.
2. **QUAL-02 / D-070** — filter multiselect; uses/extends `ui-multiselect`.
3. **GEN-04** — delete the `BuildRequestBody` alias.
4. **GEN-01 / GEN-03** — image pipeline stages + one extension helper, with a
   golden test for both scene and entity output.

Wave 2 (navigation + data safety):

5. **CMP-01** — **done 2026-11-18**: `chat/chat.go` split by responsibility;
   this was the biggest day-to-day reading cost.
6. **FEAT-01** — **done 2026-11-18**: backup/restore UI (Settings → Backup)
   with server-side snapshots, zip download, and a restart-applied restore.
7. **GEN-02** — gallery helpers/routes, if CMP-04 has not already touched them.

Wave 3 (feature + consolidation):

8. **FEAT-02** — per-profile sharing folder.
9. **CMP-02 / CMP-03 / CMP-04** — lorebook engine, lorebook manager, and
   character/universe owners.
10. **FEAT-03 / FEAT-04** — party display modes and out-of-turn generation
    (decide GEN-08 first; do not add a fourth prompt builder).
11. **CMP-08 / CMP-09** — split the three largest screens touched by the party
    and history work.
12. **QUAL-03…QUAL-10** — settings/UX/testing follow-ups as capacity allows.

Wave 4 (deferred features): FEAT-05…FEAT-08 by user value, not by plan order.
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
| FEAT-01…FEAT-08 | D-020, D-016, D-005, D-031, D-038, D-052—D-056 |
| Post-1.0 UX | D-086 (mobile/responsive webui) |
| Universe authoring | D-088 (Images tab bulk/edit), D-089 (character-card authoring) |
| Editor UX | D-091 (promptbook attach picker), D-092 (state notes editor), D-093 (tooltips/help), D-094 (editor token counters), D-095 (change propagation) |
| Packaging | D-087 (Windows companion bootstrapper/installer) |
| QUAL-02…QUAL-12 | D-070, D-066, D-065, D-067—D-069, D-025, D-011, D-010, D-027, D-015, D-007—D-009 |
| GEN-01…GEN-08 | replaces the remaining duplication called out by priority-audit N-06…N-11; no new `D-*` unless an item slips a wave |
| CMP-01…CMP-10 | continuation of P-16…P-22; no new `D-*` |

Resolved entries stay closed; do not renumber them. New durable deferrals go to
[deferred.md](../deferred.md) with the next free `D-###`.
