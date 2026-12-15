# UI refactor integration lock (D-167 preflight)

**Status:** APPROVED FOR PLANNING WORK (reviewer authorized sign-off 2026-12-11). Phase 0 and Phase 1 are COMPLETE. This page authorizes plan/doc reconciliation only; no source, TSX, CSS, dependency, migration, packaging, or tag change is authorized until implementation is authorized separately.

**Session:** preflight between the final UI review and implementation. **Contract:** [ui-design-spec.md](ui-design-spec.md), [ui-refactor-roadmap.md](ui-refactor-roadmap.md), and the phase plans P1-P6. **Related:** [ui-refactor-react.md](ui-refactor-react.md), [chat-turn-flow-position.md](chat-turn-flow-position.md), [chat-turn-server.md](chat-turn-server.md), [settings-ia-reorg.md](settings-ia-reorg.md), [ui-layout-save-state.md](ui-layout-save-state.md).

**Owns:** back-propagating approved downstream decisions into the design spec and earlier plans; locking plan statuses; integrating the D-169 server plan; resolving the static-host, theme, timestamp, E2E, and cutover contradictions; producing the separate-session briefs that complete the plan edits.

**Does not own:** UI code, server code, schema changes, dependency installation, packaging, or the cutover itself. A defect found after Phase 1 returns to its owning plan; this page does not patch source.

---

## 1. Why this page exists

The phased planning produced good local decisions, but later sessions did not always push their decisions back into earlier documents. The result is a plan set that is logically coherent in most places but has a small number of direct contradictions that would cause rework or a broken gate if implementation started now.

The reviewer has decided:

- The overall design is accepted where it is logically coherent; a manual line-by-line review is not required.
- Later approved decisions are authoritative over earlier text. Plans are allowed to change; logic wins.
- The migration is a clean, one-way reset. The Lit UI is kept as source reference until the reviewer says it can be removed, but it is not a runtime/parity gate once the D-169 server refactor lands.
- The D-169 server plan is integrated into implementation, not left deferred.
- Timestamps are added only to the editors that need conditional writes; there is no project-wide verification-system unification.
- The server serves built UI folders generically under `/<ui-id>/`; it does not understand UI routes, does not serve source folders, and does not require per-UI registration.
- E2E tests target the React UI only; there are no Lit parity tests.
- No user decision is required for this page unless a specific item below is rejected.

---

## 2. Locked resolutions

### 2.1 Design contract

The design spec is back-propagated from the approved downstream plans, then marked LOCKED.

| ID | Resolution |
|---|---|
| I-01 | `ui-design-spec.md` is amended by the downstream decisions in section 3, then becomes the single design contract. No plan may silently diverge from it after lock. |
| I-02 | P2's verified corrections win where the spec is factually wrong: native `Menu.ContextMenu` is the default; `OverflowList` uses a required group, not a priority prop; Mantine overlay defaults are kept with only window/context-menu overrides; `Tabs` lazy mounting is explicit; rails are controlled 56px panes, not `Splitter.collapse`. |
| I-03 | The theme model is P2 + store + P4A: per-scheme palettes, `light|dark|contrast` (no `auto`), `fontBody`/`fontChat`, size presets, and a `theme/active` row containing `{activeId, themes:[...]}` with at most 12 named variants. |
| I-04 | P5's host/size/legacy table is authoritative: not every surface docks; `global-lorebook` maps to `/library/lorebook`; `debug` maps to the settings window; `starred` is a window; `chat-settings` is a window/popout only; `guided` is a transient window. |
| I-05 | D-169 wins over the old partial/Retry language: a stop is complete, not partial; there is no persisted partial/stop marker; job-level Retry is not added; `failed` is a presentation label over `error`; `paused` is a presentation state derived from retry/offline, not a stored job phase. |
| I-06 | Guided is a floating window with a stepper; media collapse is session-only; there is no notes feature. Compose modes are Chat and Image; Continue is a turn action, not a composer mode. |
| I-07 | `SurfaceHost`, `CrossWindowChannel`, and `PerUIState` are removed from the design-spec primitive list; the actual owners are P1 host/store, P2 shell/tab/window, P4A editor surface, and P5 surface registry. |

### 2.2 Status and authority

| ID | Resolution |
|---|---|
| I-08 | The design spec becomes LOCKED after the amendments. The roadmap becomes APPROVED. P1, P2, P3A, P3B, P4A, P4B, P5, and the store plan become APPROVED with the amendments in section 3. P6 remains conditionally approved until implementation evidence exists. |
| I-09 | P6 section 2 is the hard gate. The "Phase 1 may start" sentence in P6 section 22 is replaced with "Phase 1 starts only after the upstream plans are locked and the P1/store implementation gate is signed." |
| I-10 | `PLAN.md` moves D-167 to Active, links every phase plan plus this page, and records D-169 server implementation as part of the same program. D-172 stays Active. D-166/D-170 are referenced as locked design contracts, not open leads. |
| I-11 | `ui-refactor-react.md` is marked historical/superseded for decisions. Its remaining value is the original issue record and reporter notes. |

### 2.3 Static hosting

| ID | Resolution |
|---|---|
| I-12 | The server owns `/`: 302 to `/<ui-default>/`, preserving the query string. The root `webui/index.html` meta refresh and its build-script copy are removed in P1. P6 verifies, and does not re-own, the deletion. |
| I-13 | The server maps `/<ui-id>/<path>` to a file under a **build-only static root**. It never serves `webui/app*`, `node_modules`, `coverage`, or source files. The dev harness assembles a build-only root (for example `webui/.serve/` with `default/` and `react/`) instead of pointing the server at the repo `webui/`. |
| I-14 | `/<ui-id>/` serves `index.html`; an extensionless HTML navigation may fall back to that UI's `index.html`; unknown assets 404; directory listings are disabled; no per-UI route registration. Direct file access under the UI folder works. |
| I-15 | `themeid.Reserved` also rejects build/source directory names as defense in depth: `app`, `app-react`, `src`, `node_modules`, `coverage`, `scripts`, `classic-dev`. A clean build root is the primary fix; the reserved set prevents regression. |
| I-16 | P1 amends `docs/subsystems/ui.md` to "one bundle per UI folder; one entry document per folder; no per-window bundle." P1 also retires the shadow-DOM isolation claim in `ui-styling.md` for React. P2 finalizes layers and custom CSS; P6 deletes the Lit-side text. |

### 2.4 State, theme, and config

| ID | Resolution |
|---|---|
| I-17 | P2 `ui-foundation.md` rewrites its `theme/active` shape, boot, and migration sections to the store/P4A envelope. The single-`UiConfig` row shape is deleted from P2. |
| I-18 | The one-time client migration from `user.config.ui/layout` is preview-only. It runs while the React UI is at `/react/`; the cutover commit removes the migration code and the `prefs/migration` row. Profiles that never ran React start from defaults. |
| I-19 | `user.config.ui/layout` are deleted in the cutover migration. `ConfigDomains` and the `resetSpace` keep-list lose both keys. `configuration-owners.md` and `configuration.md` are added to the cutover docs list. |
| I-20 | Chat deletion cleanup is redesigned: there is no existing profile transaction around it. Add one profile write transaction (or an equivalent idempotent sequence) that deletes `scope='chat:<id>'` rows before the chat file is removed, and define the retry/ordering rule. Do not claim the existing `DeleteChat` path already does this. |
| I-21 | The v21 store migration proves JSON1 with `json_valid` and adds one write test for `json_patch` on the actual `modernc.org/sqlite v1.62.0` build. If JSON1 is unavailable, the migration fails at open and the patch path is redesigned before any phase starts. |

### 2.5 Chat and D-169

| ID | Resolution |
|---|---|
| I-22 | `chat-turn-server.md` S1-S5 are integrated into the program. D-169 server implementation is authorized with the UI phases: S1 with P3A B1; S2/S3 with P3A B2 and P3B; remaining phases before cutover. There is no "UI cutover without the server refactor" path. |
| I-23 | P3A adopts `chat-turn-server.md` AMD-6/7: B1 prerequisites include TR-15; `regenerate-last-reply` is an R1 swipe case or moves to B2; `regenerate-party-block` asserts positions kept and ids new. The old same-id/increment assertions are deleted. |
| I-24 | D-169 AMD-1 (withdraw M-8 inline mode) and AMD-2 (no stop marker) are applied to the model and flow table. The model remains the authority after the amendments. |
| I-25 | P3A/P3B statuses flip to APPROVED. P3A's stale "blocked by D-169 sign-off" line is removed; the server implementation gate replaces it. |

### 2.6 Editors, timestamps, and settings

| ID | Resolution |
|---|---|
| I-26 | A-12b (content-digest tokens) is withdrawn. One narrow `updatedAt` contract is used where a conditional write is needed. |
| I-27 | Timestamp scope: profile `user` row; `api`; `connection`; `quick_reply`; `lorebook_book`; `lorebook_entry`; and the persisted universe/character/promptbook JSON envelope. Secrets are excluded (write-only); users/account are excluded (last-write-wins); other entities are excluded. |
| I-28 | DB-backed entities gain a precise `updated_at` (RFC3339Nano or an integer revision) in one profile migration. File-backed entities gain an additive `updated_at` field; a missing value is a null token and the first save writes it unconditionally. This is not a project-wide verification system. |
| I-29 | P4A's 19-row settings tab map is canonical. P6 updates its count from 13 to 19 (17 visible after P4B, 2 gated). D-170 is amended to match the same map and admin group. |
| I-30 | `compression-server` and `companion` remain gated. At cutover, the profile Compression page keeps the legacy server fields **admin-only** until the D-170 server split lands; non-admins never see them. The D-170 server split is a post-cutover admin item, not a cutover blocker. P6 parity excludes gated pages and records the deferred capability. |
| I-31 | P4A/P4B statuses flip to APPROVED. P4A 4.10 no longer claims entity timestamps exist; P4B X-3/A-12b is replaced by I-26/I-27. |

### 2.7 E2E, visual, and performance

| ID | Resolution |
|---|---|
| I-32 | E2E targets the React UI only. Lit CDP smoke tests are removed from the gate; they may be kept locally until cutover but never gate. No Lit parity suite is built. |
| I-33 | The Playwright harness moves earlier: P2 owns the base runner, `webServer`, per-worker fixture data/server, and `data-ui-*` hooks. P6 consumes the harness; it does not invent it at cutover. |
| I-34 | `webServer` starts the Go server against a build-only static root and a per-worker data directory. Global fixtures are templates; each worker gets a fresh copy. No mutable fixture is shared across workers. |
| I-35 | `states` fixture contains persistent states only. Transient states (`pending`, `streaming`, `running`, `saving`) are driven live through the mock provider. |
| I-36 | Performance P-2 runs in a dedicated dev-server job (`npm run dev`), not the production-build E2E job. `chat-ready` is emitted by the chat surface or a named host hook, not guessed by `bootstrapHost`. |
| I-37 | The visual matrix uses 13 turn states after `partial` is removed (D-169). Job visuals use presentation states: `failed` maps from `error`, `paused` maps from retry/offline. The 97-baseline total is re-derived after the count change. |
| I-38 | `data-ui-surface`, `data-ui-state`, and `data-ui-ready` are added to P2/P3A/P3B/P4A/P4B/P5 invariants. E2E never selects on Mantine classes. |
| I-39 | P6 Phase 1 no longer contains `webui/app/src/dev/stream-profiler.ts`; the pre-cutover path is `webui/app-react/src/dev/stream-profiler.ts`. |
| I-40 | `UI_BASE` is normalized with a trailing slash (`/react/`, `/default/`) in the harness. |

### 2.8 Cutover and reference

| ID | Resolution |
|---|---|
| I-41 | Cutover is one-way. No rollback contract, no downgrade path, no Lit fallback. Recovery is a rebuild. The roadmap's "rollback tested" language is removed. |
| I-42 | Lit is a source reference only after D-169 server changes. The only Lit build is the optional local `build:classic` -> gitignored `classic-dev/` for visual/behavior comparison against a pre-cutover data copy; that local comparison build is allowed but unsupported. It is not served, tested, packaged, or promised runnable; CI never builds it. `webui/app-classic` and `classic-dev/` remain until the reviewer confirms removal. |
| I-43 | Migration ledger is fixed: v21 `ui_state`; v22 editor `updated_at` columns; v23 cutover relabel plus `user.config.ui/layout` deletion. v23 is appended last. If another migration lands, renumber v23 and re-run the cutover tests. |
| I-44 | P6 S6 no longer deletes `webui/index.html`; P1 owns that. P6 verifies the root 302 and the package has no root `index.html`. |
| I-45 | `webui/classic` is removed from plan text; use `webui/app-classic` (source) and `webui/classic-dev` (local, gitignored). Build scripts are explicit-only; neither folder ships. |
| I-46 | The Linux installer `templates/` drift is a separate pre-cutover packaging fix. Do not tag a release with a known-broken `install.sh`; either fix it in a packaging commit before S13 or mark Linux packaging unsupported for that tag. |
| I-47 | Cutover docs add `configuration-owners.md`, `configuration.md`, and the `ARCHITECTURE.md:10` diagram. `docsgen` React inventory gets a temporary `TODO(D-167/P6)` marker until the cutover retarget. |
| I-48 | Reference-tree removal remains gated on explicit reviewer confirmation after personal testing. No date-based removal. |

---

## 3. Design-spec amendments to apply

Apply these in `ui-design-spec.md` before locking it. Each item references the authoritative downstream text.

| # | Section | Change |
|---|---|---|
| A-01 | 0.1, 0.5, 1.9, 4.6 | Replace the z-index ladder with P2 F-05/6.7: Mantine defaults; only windows 100-149 and the secondary context menu at 300. Remove "always pass `zIndex`." Fix the modal/menu ordering to "menus opened inside a modal paint above the modal." |
| A-02 | 0.1, 2.5 | Make native `Menu.ContextMenu` the default; `mantine-contextmenu` is the shared-imperative exception. Remove the Shift+F10 claim for the package. |
| A-03 | 0.1, 2.10 | Replace "priority metadata" with P2 F-09 required group + `OverflowList`. |
| A-04 | 0.1, 0.3, 5.6 | Replace the meta-refresh root and `webui/index.html` with P1 H-01: server 302; `/uis` lists all served folders including metadata-less; build-only static root. |
| A-05 | 0.3, 7.1 | Make path routing the current React router; keep query/hash as the fallback. |
| A-06 | 0.5, 8.1 | Replace `auto` and the single palette with P2 F-02/A-1/A-2 and the store `theme/active` envelope. |
| A-07 | 3.3, 3.5 | Remove `Current partial` and the `Partial/Stopped` state; stop is complete (D-169 M-18). Keep `Failed` as a presentation label over the job error. |
| A-08 | 3.7, 4.10 | Remove job-level `Retry`; map `error` to `failed`; add `paused` as a derived retry/offline presentation. Remove unfocused-window toasts; use focused-only (P3B A-8). |
| A-09 | 2.6 | Compose modes are Chat and Image; Continue is a turn action; Impersonate is not offered. |
| A-10 | 3.9, 3.10 | Media collapse is session-only; remove the notes empty-state row. |
| A-11 | 4.5, 5.6 | Adopt P5 host/transfer table: not every window docks; `global-lorebook` page; `debug` settings window; `starred` window; `chat-settings` window/popout; `guided` transient window. |
| A-12 | 5.1, 5.2 | Remove `SurfaceHost`, `CrossWindowChannel`, and `PerUIState`; point to P1/P2/P4A/P5/store. Change the Guided recipe to a floating window. |
| A-13 | 5.6 | Remove "final sizes in P1"; sizes are P5's table. |
| A-14 | 5.7 | Replace "per-UI bundle budget set in P2" with P6 P-5 (380/250/900 KB gzip; 45 MB package), recorded in P2. |
| A-15 | 5.7, 7.3 | Make the E2E plan React-only; remove Lit parity. |
| A-16 | 1.10, 8.3 | Use P2's shell-class defaults (xl 300/340, wide 260/300, laptop right 56, compact 56/56, overlay drawers). Remove the 280/320 default line. |
| A-17 | 7.1 | Keep O-01, O-04, O-07, O-10; mark them LOCKED. Move O-02/O-03/O-09 to resolved by P1/P2/P4A. |
| A-18 | 8.1 | Update the UiConfig map to `fontBody`, `fontChat`, per-scheme palettes, and the named-theme envelope. |

---

## 4. File-by-file amendment list

| File | Required change |
|---|---|
| `ui-design-spec.md` | Apply A-01..A-18; status LOCKED. |
| `ui-refactor-roadmap.md` | Status APPROVED. Replace P6 rollback/classic/docsgen/backup language with I-41..I-48. P1 consumes `ui-state-store.md`; D-169 server S1-S5 is explicit; E2E is React-only. |
| `ui-refactor-react.md` | Status HISTORICAL/SUPERSEDED for decisions; link this page and the design spec. |
| `ui-host.md` | Status APPROVED. I-12..I-16, I-20/I-21. Static root is build-only; P1 owns root index deletion; delete the `webui/classic` packaging line; add build-only dev root. |
| `ui-state-store.md` | Status APPROVED. I-17..I-21. `theme/active` envelope; user.config preview-only then removed; cutover v23; DeleteScope transaction redesign; JSON1 probe. |
| `ui-foundation.md` | Status APPROVED. I-17, I-31, I-33, I-38. Rewrite 6.1/7.2/14; progress contract from P3A stages; data-ui hooks; A-2 budget. |
| `ui-chat-stream.md` | Status APPROVED. I-22..I-25. Add TR-15 to B1; fix regenerate tests; remove partial; D-169 server gate. |
| `ui-composer-jobs.md` | Status APPROVED. I-05, I-36, I-38. `failed`/`paused` mapping; focused-only toasts; draft persistence scope; old cap text. |
| `ui-editor-shell.md` | Status APPROVED. I-26..I-31. 19-row tab map canonical; timestamps not digest; compression gate. |
| `ui-collections-guided.md` | Status APPROVED. I-26..I-28, I-31. Replace A-12b with timestamps; keep guided floating window. |
| `ui-remaining-surfaces.md` | Status APPROVED. I-38, I-33. Add data-ui hooks; remove Lit E2E assumptions. |
| `ui-cutover.md` | Status APPROVED CONDITIONAL. I-32..I-48. React-only E2E; no Lit parity; settings 19; 13 turn states; migration v23; P1 owns root index; docs list; installer. |
| `settings-ia-reorg.md` | Status LOCKED. I-29/I-30. P4A map; admin group; compression gate. |
| `ui-layout-save-state.md` | Status LOCKED. P4A decisions are the contract. |
| `chat-turn-flow-position.md` | Apply AMD-1/AMD-2; status MODEL LOCKED. |
| `chat-turn-server.md` | Status APPROVED FOR IMPLEMENTATION; S1-S5 integrated with P3A/P3B; AMD-6/7 cross-references. |
| `PLAN.md` | D-167 Active; link this page and every phase plan; D-169 server implementation; D-172. |

---

## 5. Phases

### Phase 0 - Plan-only integration lock

**Status:** COMPLETE (2026-12-11).

**Goal.** Apply section 4. No code.

**Files.** The plan/docs in section 4 only.

**Invariants.**
- Downstream approved decisions are authoritative; do not re-litigate them.
- Every status line matches this page.
- Every cross-reference points to the new owner.
- No source, TSX, CSS, migration, dependency, or packaging change.

**Exit.**
- Design spec LOCKED; roadmap APPROVED; P1-P5/store APPROVED; P6 CONDITIONAL.
- All contradiction rows in section 3 are either applied or explicitly deferred with an owner.
- `PLAN.md` links every plan.

### Phase 1 - Cross-plan verification (no code)

**Status:** COMPLETE (2026-12-11; verification green after the Lit retention wording fix).

**Goal.** A fresh session re-reads the changed plan set and proves no contradiction remains.

**Checks.**
- Every `PLANNING`/`DRAFT` status is intentional.
- No `rollback`, `partial`, `13 pages`, `A-12b`, `webui/classic`, `user.config keeps its keys`, `existing chat transaction`, `webui/index.html` copy, or `webui/app/src/dev/stream-profiler` remains in the wrong place.
- P1/P2/P3/P4/P5/P6 cross-references resolve.
- D-169 server S1-S5 appear in the implementation sequence.
- The migration ledger is v21/v22/v23.
- The E2E harness names `webServer`, per-worker fixtures, React-only, and data-ui hooks.

**Exit.** A short verification dossier is recorded in this page's review thread. Phase 1 is green; implementation is authorized separately, starting at P1.

### Phase 2 - Implementation sequence (summary, not authorized here)

1. P1 host/store: static 302, build-only root, v21 `ui_state`, `/uis`, `/ui-version`, root index removal.
2. P2 shell/primitives + Playwright harness + data-ui hooks.
3. D-169 S1 + P3A B1.
4. D-169 S2/S3 + P3A B2 + P3B.
5. P4A/P4B + v22 timestamps + D-170 UI (compression server gated).
6. Post-P4B correction [ui-integration-remediation.md](ui-integration-remediation.md) R0-R4: R1 `src/surfaces` kind registry + window internals, R2 app-root `WindowLayer` + route-grammar closure, R3 P4B closure (`ActionRegion` secondary slot, Phase 5 bed), R4 dependency disposition. P5 does not start until R1, R2, and R4 are green.
7. P5 surfaces (seeded kind registry, not a new one).
8. P6 cutover v23; reference source retained.

---

## 6. Separate session briefs

These are copy-paste prompts. Each session is plan-only unless its own plan authorizes code.

### Session A - Design spec and status lock

```text
Read docs/plans/ui-integration-lock.md sections 1-5, docs/plans/ui-design-spec.md, docs/plans/ui-refactor-roadmap.md, and docs/plans/PLAN.md.

This is a plan-only session. Apply section 3 (A-01..A-18) to the design spec. Mark it LOCKED. Mark the roadmap APPROVED. Update PLAN.md so D-167 is Active and links every phase plan plus ui-integration-lock.md. Mark ui-refactor-react.md historical.

Do not re-litigate design decisions. Downstream approved decisions are authoritative. Do not write code. Stop when the status lines and cross-links are consistent.
```

### Session B - P1/store/P2 host and state lock

```text
Read docs/plans/ui-integration-lock.md I-12..I-21 and I-33, plus docs/plans/ui-host.md, docs/plans/ui-state-store.md, and docs/plans/ui-foundation.md.

Do not edit settings-ia-reorg.md or ui-layout-save-state.md in this session; Session D owns D-166/D-170.

This is a plan-only session. Apply the static build-root, root 302, one-bundle, theme envelope, user.config preview-only, DeleteScope transaction, JSON1 probe, and data-ui hook changes. Update status lines to APPROVED.

Do not write code. Do not preserve stale "webui/classic" or "existing transaction" text. Stop when the three plans agree.
```

### Session C - D-169 and P3 chat integration

```text
Read docs/plans/ui-integration-lock.md I-05, I-22..I-25, I-36, and I-38, plus docs/plans/chat-turn-flow-position.md, docs/plans/chat-turn-server.md, docs/plans/ui-chat-stream.md, docs/plans/ui-composer-jobs.md, and docs/plans/ui-refactor-roadmap.md.

This is a plan-only session. Apply AMD-1/2 to the model; apply AMD-6/7 to P3A; add S1-S5 to the implementation sequence; fix P3A/P3B statuses; map failed/paused to presentation states; add data-ui hooks.

Do not write code. Do not keep the removed same-id regeneration assertions. Stop when the chat plans and server plan agree.
```

### Session D - P4/D-170/timestamps/settings

```text
Read docs/plans/ui-integration-lock.md I-26..I-31, plus docs/plans/ui-editor-shell.md, docs/plans/ui-collections-guided.md, docs/plans/settings-ia-reorg.md, docs/plans/ui-layout-save-state.md, and docs/plans/ui-cutover.md section 12.

This is a plan-only session. Replace A-12b with the narrow updatedAt contract (profile user, api, connection, quick_reply, lorebook book/entry, file-backed universe/character/promptbook; secrets/users excluded). Make the P4A 19-row tab map canonical; update P6 to 19; keep compression-server/companion gated; make profile server compression fields admin-only until the server split.

Do not write code. Stop when the editor plans, D-170, and the migration ledger agree.
```

### Session E - E2E, docs, and cutover

```text
Read docs/plans/ui-integration-lock.md I-32..I-48, plus docs/plans/ui-cutover.md, docs/plans/ui-refactor-roadmap.md, docs/plans/ui-foundation.md, docs/plans/ui-chat-stream.md, docs/plans/ui-composer-jobs.md, docs/plans/ui-editor-shell.md, docs/plans/ui-collections-guided.md, docs/plans/ui-remaining-surfaces.md, docs/subsystems/ui.md, docs/subsystems/ui-styling.md, docs/subsystems/configuration-owners.md, docs/subsystems/configuration.md, and docs/ARCHITECTURE.md.

This is a plan-only session. Make E2E React-only; move the harness to P2; add webServer/per-worker fixtures/data-ui; fix the profiler path; remove Lit parity and rollback; set the v21/v22/v23 migration ledger; add the missing docs; fix the install.sh note and classic-dev naming; re-derive the 97-baseline count after removing partial.

Do not write code. Stop when the cutover plan and docs list are internally consistent.
```

---

## 7. Sign-off matrix

| Plan | Status after Phase 0 | Notes |
|---|---|---|
| `ui-design-spec.md` | LOCKED | Back-propagated |
| `ui-refactor-roadmap.md` | APPROVED | P6 conditional; D-169 integrated |
| `ui-host.md` | APPROVED | P1 |
| `ui-state-store.md` | APPROVED | D-172 |
| `ui-foundation.md` | APPROVED | P2 |
| `ui-chat-stream.md` | APPROVED | P3A |
| `ui-composer-jobs.md` | APPROVED | P3B |
| `ui-editor-shell.md` | APPROVED | P4A |
| `ui-collections-guided.md` | APPROVED | P4B |
| `ui-remaining-surfaces.md` | APPROVED | P5 |
| `ui-cutover.md` | APPROVED CONDITIONAL | P6; implementation evidence still required |
| `settings-ia-reorg.md` | LOCKED | D-170 |
| `ui-layout-save-state.md` | LOCKED | D-166 |
| `chat-turn-flow-position.md` | MODEL LOCKED | AMD-1/2 applied |
| `chat-turn-server.md` | APPROVED FOR IMPLEMENTATION | S1-S5 integrated |
| `ui-refactor-react.md` | HISTORICAL | Decisions superseded |

---

## 8. Acceptance

- No user decision is required to start Phase 0.
- Phase 0 is plan-only; no source changes.
- Phase 1 is a fresh-session verification; if green, implementation starts at P1.
- The Lit reference tree remains until explicit reviewer confirmation.
- The cutover is one-way; no Lit parity suite and no rollback contract.

## 9. Risks

| Risk | Mitigation |
|---|---|
| A downstream decision is misread as authoritative when it was only tentative | Section 2 records only decisions the reviewer explicitly accepted in the final review; Session A stops on a contradiction rather than guessing. |
| Timestamp scope grows into a project-wide verification system | I-27 lists the exact tables/entities; anything else is out of scope. |
| Build-only static root is bypassed in dev | P1 adds the dev root assembly and a test that source folders are absent. |
| D-169 server phases slip | P3A/P3B and cutover are explicitly gated on S1-S5; no UI-only shortcut. |
| E2E fixtures still interfere across workers | Per-worker data/server is mandatory; a shared global fixture is rejected. |
| `install.sh` remains broken | Separate packaging fix before tag, or the tag explicitly excludes Linux packaging. |

## 10. Next

Execute Session A, then Sessions B-D in parallel, then Session E, then Phase 1 verification. Do not authorize implementation before Phase 1 is green.
