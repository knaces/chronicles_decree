# Backlog and deferred decisions (authoritative index)

**Purpose:** single owner for open, deferred, scheduled-backlog, and dropped-or-retracted items so design pages keep only genuinely future hooks. Design pages own current behavior; this page owns what is not built yet.

## Decisions made (Wave B)

| Topic | Decision | State |
|---|---|---|
| Outbox scope | Outbox covers action streams and UI-state writes/deletes; other mutations (records/library/profile/admin/media/settings CRUD, uploads) are validated direct RPCs through the facade. Full-CRUD outbox requires a result-wait contract and stays unscheduled. `blueprint.md` reconciled. | Decided (doc reconciled) |
| Browser compression worker | Retracted; server-side compression (companion/heuristic) only. Browser profile knobs, UI fields, browser-only HTTP lease/write routes removed; server-internal lease/CAS and profile opt-in/threshold keys kept; profile catalog v8. | Implemented -> [compression-retraction.md](../archive/plans/compression-retraction.md) |
| Universe entity image action + D-110 image row edits | Implemented `POST /universes/{id}/actions` + universe UI image generation/cancel, and the five chat image row routes/managers (prompt/negative/focus metadata, anchor set/detach, move by row/image neighbor, leaf delete, group delete) with CAS/active-row/root-with-variants guards + bytes compensation; regenerate-in-place deferred. | Implemented -> [universe-actions-image-rows.md](../archive/plans/universe-actions-image-rows.md) |
| Shared-folder writes | Drop; shared drop folders stay read-only (list/read); no write/import/export routes. | Dropped (`docs/dropped.md`) |
| PWA / mobile packaging | Drop; desktop multi-window SharedWorker app, no manifest/service worker. | Dropped (`docs/dropped.md`) |
| Shared label-help copy system | Drop; per-field inline help + vendor tooltips + tour/shortcut help cover it. | Dropped (`docs/dropped.md`) |
| Live debug activity terminal | Drop; debug surface + per-job streams/documents are the model (events are mutation notifications, not a stored view log). | Dropped (`docs/dropped.md`) |
| Reasoning display | Scheduled (not dropped): provisional live reasoning contract (memory-only, never rows/history/prompt/prefix, resume/snapshot) frozen in [reasoning-display.md](reasoning-display.md); UI lane landed in `ui/nuxtui` rebuild Phase 2; server Phase 1 landed (provider callback, reasoning events/rollup/snapshot clearing, docs/tests); Phase 3 docs regeneration/handoff pending (remediation-2 R2 cutover gate). | In progress -> [reasoning-display.md](reasoning-display.md) |
| Nuxt UI sister UI | New independent project `ui/nuxtui` (theme `nuxtui`, served `/nuxtui/`): Nuxt UI v4 + Tailwind v4 + carried-over SharedWorker/Dexie/Pinia sync; container-shell IA/design, chat workspace, library/connections/settings containers, multi-window/overlay/keyboard/a11y; phases 1-7 landed; cutover gated on remediation-2 R1-R8 + real-server smoke + sign-off; `ui/default` stays `/` until explicit cutover. | Active -> [nuxtui-rebuild.md](nuxtui-rebuild.md) |
| Editor token counters | Schedule backlog (UI-only): reuse `POST /prompting/tokens`; decide connection context for editors (lorebook/promptbook/character/universe/chat settings/quick replies/guided). | Backlog |
| Ranked FTS search | Schedule backlog: FTS5 `bm25()` ordering + snippet fields (contract + UI) and profile-wide ordering rules. | Backlog |
| SillyTavern card/world-info import (D-106) | Implemented: stdlib PNG chunk/JSON V1-V3 card parser + world-info JSON, mapping to universe cards (instructions/scenario+greetings/example/note/tags/embedded or user lorebook) and user lorebooks, preview (read-only) + atomic import through the shared decision contract; review dialog in Library/lorebook workspaces; docs/contracts/mocks/tests updated. | Implemented -> [sillytavern-import.md](../archive/plans/sillytavern-import.md) |
| Step-up reload + store wrapping (Wave E) | Implemented: `/auth/status` `step_up_required` for drifted valid sessions (no account leakage; passwordless sole-admin waived), worker `step_up` state with feed/outbox paused, `/step-up` AuthView screen + guards, mock UA/IP drift parity + 403/step-up rebind, shared `withStepUp` helper wrapping all direct store RPCs, chat failed-action retry step-up gate, dead wrapper/sync cleanup, per-owner reset hooks, doc drift sweep. | Implemented -> [wave-e-shoring.md](../archive/plans/wave-e-shoring.md) |
| ID hygiene | D-162 = model metadata fallback chain only (context-size backfill is landed current behavior); D-170 = compression split (landed/retracted browser part); sidecar residency/eviction loses D-170 and stays open; D-140 has no definition/reference and is dropped. D-161/D-144/D-117/D-168/D-084/D-163/D-015 landed hooks removed from design Future hooks. | Reconciled |
| Browser metadata drift | `readme.md` client endpoint wording fixed (`client` rejected); README future list drops landed admin/session/audit surfaces. | Reconciled |

## Ready plans

- [Nuxt UI sister UI](nuxtui-rebuild.md) -- phases 1-7 landed; Phase 8 cutover gated on remediation-2 R1-R8 + real-server smoke + sign-off (review decisions in [nuxtui-remediation-2.md](nuxtui-remediation-2.md)).
- [Reasoning display](reasoning-display.md) -- contract frozen; UI lane landed in `ui/nuxtui` rebuild Phase 2; server Phase 1 landed (provider callback, reasoning events/rollup/snapshot clearing, docs/tests); Phase 3 docs regeneration/handoff pending, remediation-2 R2.

## Backlog (unscheduled)

| Item | Area / notes |
|---|---|
| Chat export/share + chat lorebook copy/export (D-038/D-107/D-121) | Chat bundle kind, deterministic shared filenames, G1 chat book copy/export; UI Export action already gated on route. |
| Guided lorebook kind + chained character (D-158) | Registry kind/define/schema + stepper/merge target UI. |
| Retrieval/vector/websearch contributor (D-119/D-031) | Embedding/index owner, corpus source for score triggers, top-N/threshold, websearch adapter; large. |
| Image stage + textgen prefix reuse (D-153/D-134) | Declarative scene image stage in reply/prompt profiles; shared chat prefix for image textgen. |
| Lore/extension power | D-124 transient cooldown state; D-111 `/db ext` + prompt exposure; runnable definition-declared commands; D-116 same-group continuation; D-112 read-only view transform; D-052/D-056 scripting/expression seams. |
| Provider ecosystem | D-141 connection export/import (secret refs only); D-162 model metadata fallback chain (snapshot -> LiteLLM -> models.dev -> explicit surfaced default); optional tool-calling adapter; tool capability metadata. |
| Editor token counters (scheduled from Wave B) | Reuse `/prompting/tokens`; editor context decision. |
| Ranked FTS search (scheduled from Wave B) | `bm25()`/snippet server query + contract + UI display; profile-wide ordering. |
| Search/history browse | Empty-query browse paging (`q`+`limit` today only). |
| Favorites/tags/sorts (D-164/D-165) | Entity favorites model/routes, list query params/filter/sort, UI. |
| Gallery UX (D-088) | Bulk import, bulk tags/presets, reorder, history. |
| Static image host/links (D-113) | Public/static assets + stable shareable URL contract (private bytes routes exist). |
| Image regenerate-in-place (D-110 remaining) | True in-place overwrite preserving/rebuilding variant semantics; variant rows via `image.regenerate` remain the current path. |
| Image active-target guard | Deleting a source row targeted by a queued `image.regenerate` is not cancelled (job fails `not_found`); add active-target/cancel guard. |
| Entity CRUD affordances | Entity duplicate/reset; quick-reply bundle kind/import-export; connection duplicate; account display name/note; admin backup restore-cancel and SQLite summary (backup download stays dropped/not offered). |
| Party target-flow seams (`party.md` unverified) | Grouped-reaction ordered `parent_ids`, empty/suppressed-main reaction suppression, stage progress counts. |
| Lore compression writer | Lore entries have `Compressed` render field but no server writer (compressor scans chat rows only). |
| Outbox full-CRUD coverage (deferred decision) | Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split. |
| Staged restore apply endpoint | Restore applies on restart only. |
| Sidecar residency/eviction policy | Companion manager allowed models/max resident/LRU/preload/device (CLI preload/device + lazy cache only today). |
| Packaging options (D-087) | Embedded Python/venv zip/frozen exe; Docker + Windows zip CI coverage. |
| TTS execution (D-005) | Connection type/protocol, chat action, executor, `audio/<chatID>/...` media path, stream events; deferred. |
| Stored-request capture/replay (D-083) | Raw-body replay seam + bounded capture store; optional/deferred. |
| Universe/chat export/hosted features | Await explicit server support; UI hides until routes exist. |
| Release tag/publish | Deferred until user requests. |
| Remediation residual | Intentional allowlisted UI list migrations (2 hand-rolled listboxes: CollectionWorkspace/LorebookWorkspace); dev-mock simplifications (verification throttling, transparent access refresh; auth-signal drift/step-up gate implemented). |

## Dropped / retracted (not planned)

Shared-folder writes; PWA/mobile packaging; shared label-help copy system; live debug activity terminal; browser compression worker (retracted); loose prompt anchors/preset tables and legacy delimiter formatting; per-rule profile regex HTTP CRUD (client-side whole-set PUT); legacy multi-UI control plane, Mantine/Lit UIs, floating in-app window manager, custom CSS/theme designer (see `docs/dropped.md`).

## Ambiguous / cleaned IDs

- D-140: no definition or reference; dropped.
- D-162: reserved for model metadata fallback chain; context-size backfill is landed behavior, not a future hook.
- D-170: reserved for the compression ownership split (decision executed by retraction plan); sidecar residency/eviction is a separate open backlog item without D-170.
- D-161, D-144, D-117, D-168, D-084, D-163, D-015: landed; removed from Future hooks sections.
