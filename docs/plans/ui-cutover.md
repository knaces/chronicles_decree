# Parity, E2E, cutover, docs (P6 / D-167)

**Status:** APPROVED CONDITIONAL (2026-12-11; [ui-integration-lock.md](ui-integration-lock.md) I-32..I-48). Conditional on implementation evidence: the P2 harness, parity sign table, visual baselines, and v23 cutover proof must exist before the tag. No source, TSX, CSS, migration, packaging, tag, or dependency change is authorized by this page until Phase 1 is authorized separately.

**Session:** P6 of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 5.7. **Produced file:** this page.

**Owns:** the parity gate and its per-surface checklist; the E2E, visual, performance, and accessibility harnesses and their pass criteria; the cutover sequence as one ordered unit (folder rename, profile v23 relabel, `/` redirect, packaging); the `user.config` retirement; docsgen coverage of `webui/app` (React); the doc update list; the packaging/version release steps.

**Does not own:** the store contract ([ui-state-store.md](ui-state-store.md) S-01..S-20), the surface/window-kind table ([ui-remaining-surfaces.md](ui-remaining-surfaces.md) 5-7), the turn model (D-169), the save model ([ui-editor-shell.md](ui-editor-shell.md)), static delivery semantics ([ui-host.md](ui-host.md) 6), or any UI feature. A defect found here returns to its owning plan; P6 does not patch a contract.

---

## 1. What "cutover" means, and what it is not

Cutover is a *routing and identity* change: `/default/` starts serving React instead of Lit, the Lit source is frozen as a non-shipped reference tree, and every per-profile `ui_state` row moves from the `react` id to the `default` id in one migration.

**Cutover ships the signed D-169 turn model, not a reskin of the current chat.** The new UI arrives *with* the underlying changes it needs; there is no supported combination of the new UI against the old turn contract. The earlier arrangement, where the React UI was a fallback beside the retuned Lit UI, is retired. The current UI is not a behavioural baseline: it is the set of defects the design spec's audit describes. Parity therefore means *the capability exists and the design contract is met* (section 6.1), never bug-for-bug equivalence. If the P3A/P3B implementation of the signed flow is not landed, cutover does not start.

**The Lit reference is a bounded source reference, never a fallback.** Lit is a source reference only. The only Lit build is the optional local `build:classic` -> gitignored `classic-dev/` for visual/behavior comparison against a pre-cutover data copy. It is not served, tested, packaged, or promised runnable; CI never builds it. It serves exactly three purposes: a feature inventory (did a capability get missed?), a record of design concepts that were partly superseded, and a behaviour reference when a suspected bug may come from a forgotten concept. It is deleted once the owner confirms the new UI is good (section 14.3).

**No rollback contract.** The project is unreleased with zero deployments, so there is no production data whose continuity a rollback would protect. Recovery is a rebuild (section 13). Adding a rollback path here would invent an obligation with no beneficiary and carry a compatibility shim the pre-1.0 policy forbids.

**Definition of done.** `/` 302s to `/default/`, which serves React; the package contains exactly one UI folder; every profile that opens on the new build reports `schema_version` 23 with `ui_state` rows under `default` only and no `user.config.ui`/`layout`; parity is signed per section 6; `scripts/check.ps1` and the blocking E2E job are green on the release commit; `docs/generated/*` is not stale.

---

## 2. Entry preconditions (hard gate)

P6 executes only after every upstream gate is signed. "Signed" means the plan's status line reads APPROVED and the evidence below is in that plan's review thread.

| Plan | Artefact that must exist | Evidence to file before Phase 1 |
|---|---|---|
| P1 + store | `server/src/themeid`, `httpapi/static.go`, `/uis`, `/ui-version`, `ui_state` v21, client transport | store sec. 20 gate signed; `go test ./src/httpapi/... ./src/themeid/... ./src/uistate/...` green |
| P2 | shell, primitives, z-index map, DEV kitchen sink, second Vite project | P2 sec. 1 exit bullets all demonstrable; `z-index.test.ts`, `split-guard.test.ts` green (2026-12-14 gate: both files exist; the mount gap flagged in the Phase 3 landing note is closed by remediation R1/R2.3 and P5.2c's `AppShell.center`) |
| P3A | stream projection + scroll owner | **approved on review** (all aspects signed 2026-12-11); executable evidence = the sec. 9 Phase B exit list (`single-send-user-never-in-tail`, `optimistic-boundary-not-in-tail`, `delete-all-tail-broken`, ...) (2026-12-14 gate: B1/B2/C landing notes present; cases land under D-169 `F<n>_` names, e.g. `F2_single_send_user_never_in_tail`, `F19_optimistic_boundary_not_in_tail`, `F22_delete-all-tail-broken`) |
| P3B | composer, action tiers, job store | G-1..G-4 each with a named test (`draft-*`, `reply-job-single-source`, `composer-t0-*`, `stop-always-reachable`) (2026-12-14 gate: G-1 `draft-*`, G-2 `reply-job-single-source`, G-3 `composer-t0.test.tsx`/`turn-t0-320` present; G-4 has no literal `stop-always-reachable` test - covered by `send-disabled-while-queued`, `composer-t0.test.tsx`, `stop-replaces-disabled-action`, live-tail header Stop and live job-card Stop tests) |
| P4A | editor shell, one action region, save model | A-3..A-9 landed; sec. 10 18-row manual matrix recorded (2026-12-14 gate: matrix recorded at landing; rows blocked on then-unbuilt hosts - page router, P4B pages, P5 chat settings - all have their hosts now) |
| P4B | collections, libraries, guided split | sec. 15 accepted decisions; manual width matrix 1920..320 recorded |
| P5 | registry, 13 surfaces, legacy map, a11y | sec. 18 gate (registry + table + legacy map + amendments) approved; sec. 14 matrix recorded (2026-12-14 gate: P5.1-P5.7 landed, O-10 closed; browser-only sec. 14 rows are P6 parity inputs per P5.6 D-6-14; `settings` kind window/popout body still `loadPlaceholder` per D-5a-13 - sec. 6.5 amended to page-host parity) |

**D-169 status.** `docs/plans/PLAN.md` records D-169 sec. 6.4 as signed 2026-12-11 (M-1..M-21, R1-R6, TR-1..TR-16, F1-F25). P3A's model blocker is cleared, its aspects are approved, and its plan status reads APPROVED; the sec. 9 Phase B exit list is the executable gate.

**Flow dependency.** Cutover carries the D-169 flow, so the P3A/P3B implementations are prerequisites, not parallel work. A cutover that ships the new shell over the old turn handling is not a cutover. Because the release is a combined delivery, its migration set is the union of every migration P3A/P3B land plus v23; v23 is appended **last** (section 12.1). **Ledger:** v21 `ui_state` (P1/store), v22 editor `updated_at` columns (P4A), v23 cutover relabel plus `user.config.ui`/`layout` deletion (this plan); v23 is last.

---

## 3. Non-goals

- No new UI capability, surface, window kind, size, or key binding.
- No change to `ui_state` addressing, caps, revision semantics, or routes. A defect returns to [ui-state-store.md](ui-state-store.md).
- No Lit feature work. `webui/app-classic` is frozen: no fixes, no dependency bumps, no test upkeep. Lit is a source reference after D-169, never a test or parity target.
- No rollback machinery, no downgrade path, no operator upgrade procedure (section 13).
- No admin controls work (D-168), no Connect-Go (D-171), no TTS.
- No second static server, no SSR, no service worker.

---

## 4. Why cutover is not a folder rename

Five verified constraints make the rename a coupled change.

| # | Constraint | Anchor | Consequence |
|---|---|---|---|
| F-1 | `docsgen` fails when `webui/app/src/components/ui` is absent | `cmd/docsgen/uicatalog.go:19,57`; `uicatalog_test.go:50-55` | The rename commit must retarget docsgen at the React tree in the same commit or CI (`go run ./cmd/docsgen -root .. -check`) fails |
| F-2 | Curated doc checks walk `webui/app/src` | `cmd/docsgen/docscheck.go:282-285` | UI owner rows must move with the tree, or R3 reports missing owners |
| F-3 | The server owns the legacy config domains | `user/user.go:148-169` (`ConfigDomains`), `space/space.go:496` (`resetSpace` keep-list) | Retiring `user.config.ui`/`layout` is a server change plus test updates, not only a profile-migration delete; leaving the domains in place makes the strict patch merge accept writes to dead keys |
| F-4 | `/` is a client meta refresh copied by the build | `webui/index.html:7`; `scripts/build.ps1:166-167`, `build.sh:165-166` | A stray packaged `index.html` competes with P1's 302. P1 owns removing the file and its build-script copy; P6 verifies neither exists. |
| F-5 | `ui_state` rows are keyed by the folder id | store S-17/S-19 | Renaming a folder without the v23 relabel boots React with empty state and leaves the old rows unreachable |

F-1 is also why "record a permanent docsgen exclusion" is not an option: the exclusion would keep documenting a tree that no longer ships and would break `-check` on the first rename.

---

## 5. Decisions

| ID | Decision | Rejected alternative | Verification |
|---|---|---|---|
| C-1 | **Parity is a per-surface checklist signed in the review thread**, not a blanket statement. Gate = every surface in [ui-remaining-surfaces.md](ui-remaining-surfaces.md) 6 has a row in section 6 with its states, transfers, aliases, and specs green. | "Parity reviewed by inspection" (not falsifiable) | sec. 6 sign table + `npm run e2e -- parity` |
| C-2 | **E2E/visual/a11y run on Playwright** (`@playwright/test` + `@axe-core/playwright`), new specs under `webui/e2e/`, and target the React UI only. There is no Lit parity suite and no Lit CDP gate; Lit is a source reference after D-169 (I-32). P2 owns the base runner, `webServer`, per-worker fixtures, and `data-ui-*` hooks; P6 consumes them. | Extending `scripts/e2e/cdp.mjs` (no visual diff, no axe, no trace, no per-spec isolation) | `cmd /c npm run e2e -- --list` |
| C-3 | **Visual baselines are captured only on the pinned image**, with reduced motion on, fixed locale/timezone/DPR, `animations: "disabled"`, `caret: "hide"`, `maxDiffPixelRatio: 0.002`. Baselines are committed; `--update-snapshots` is allowed only in a dedicated commit naming the reviewed surfaces. | Baselines from a developer machine (unstable text rendering) | sec. 8.3 |
| C-4 | **Performance budgets are absolute numbers**, measured by committed specs, not adjectives. The Lit bundle figure is recorded once from the reference build as context, not as a ratio budget (the Lit build stops shipping, so a ratio would be unmeasurable after the release). | Ratio budgets against a folder that is not shipped | sec. 9.1 |
| C-5 | **Cutover is one commit and one tag.** Source rename, config split, script flip, docsgen retarget, v23, packaging, docs, and regenerated output land together; the tag follows only on a green run of that commit. | A chain of "temporary" commits (each breaks `-check`, the build, or a package) | sec. 11.1 + `scripts/check.ps1` |
| C-6 | **v23 order is fixed: `default -> classic` then `react -> default`.** Step 1 skips on conflict (preview-build rows), step 2 overwrites. No alias, no merge, no manual step. | A single relabel or a name alias (`react` kept as a synonym for `default`) | sec. 12.4 |
| C-7 | **`user.config.ui` / `user.config.layout` are deleted in v23**, together with their server owners (`ConfigDomains`, `resetSpace` keep-list) and the client-side legacy migration. No retention window, no compatibility shim. | One-release retention plus a browser migration (a shim with no beneficiary and no deployment to protect) | sec. 14 |
| C-8 | **There is no rollback.** Recovery is a rebuild: delete the data directory or the profile, relaunch, recreate fixtures. `dbtool` backup/restore stays available as a local convenience, never a gate. | A downgrade path, a shipped Lit fallback, or an operator restore procedure (all protect data that does not exist) | sec. 13 |
| C-9 | **docsgen reads `webui/app` (React) only.** `webui/app-classic` is a frozen reference tree, excluded from docs, typecheck, tests, and CI, and excluded from the default build; optional local `classic-dev` only. | Indexing the archive (`ui-components-classic.md`) -- documents a tree that never ships, at the cost of a second extractor | sec. 15.3 |
| C-10 | **The DEV kitchen sink does not ship.** `/<ui>/dev/kitchen-sink` is removed from the production router before the cutover commit; the DEV route stays available in `npm run dev` only. P2 U-7 hands this to P6. | Shipping it behind a flag (a live debug surface in a release build) | `Get-ChildItem webui/default/assets -Filter *kitchen* -ErrorAction SilentlyContinue` -> empty; `Select-String webui/default/assets/*.js -Pattern "kitchen-sink"` -> empty |
| C-11 | **Fixtures are committed `dbtool` backup directories**, copied into a temp `CHRONICLES_DATA` per run and guarded by a hash file. | API-seeded fixtures per run (slow, order-dependent) or committed raw `.db` files (no manifest/version guard) | sec. 7.2 |
| C-12 | **Every surface root and state block carries stable `data-ui-*` hooks** (`data-ui-surface`, `data-ui-state`, `data-ui-ready`). Tests never select on Mantine classes. | Class/CSS selectors (break on every Mantine upgrade) | sec. 21 A-1 (amendment to P2/P5) |
| C-13 | **`webui/app-classic/` is never built by CI, never packaged, never served.** `npm run build:classic` explicitly emits a gitignored `webui/classic-dev/` for local comparison against a pre-cutover data copy. The source stays in git until the owner confirms the new UI is good, then is deleted (section 14.3). | Keeping a Lit build in the release (doubles the package, the CI matrix, and the docs surface, and implies support) | `Select-String webui/package.json -Pattern "classic-dev"`; `Test-Path builds/<target>/webui/classic-dev` -> False |

---

## 6. Parity gate: the per-surface checklist

### 6.1 Sign-off rule

Parity signs per surface, never globally. A surface is signed when all four hold:

1. Its row in 6.3-6.6 is complete: hosts, size, instance rule, transfers, aliases.
2. Its five states (empty, loading, error+retry, stale/offline, locked) pass per [ui-remaining-surfaces.md](ui-remaining-surfaces.md) 12, with height parity between states.
3. Its E2E spec in section 7.3 is green against `/default/`.
4. Its visual baselines in section 8.2 exist and pass.

**Parity is not equivalence with the current UI.** A surface must expose the named capability and satisfy the design contract; where [ui-design-spec.md](ui-design-spec.md) 0.2 records current behaviour as a defect (nested scroll, duplicate save bars, always-dimmed action rows, hidden jobs), reproducing it is a parity failure, not a pass. The "Retired Lit" column is a source locator for capability, never a behavioural spec.

Structural parity invariants from the approved upstream gates are re-asserted once, not per surface (6.2).

### 6.2 Cross-surface invariants re-asserted at cutover

These are the upstream gates as executable tests. All must be green in the cutover run; none may be re-implemented or re-waived here.

| Invariant | Source gate | Test |
|---|---|---|
| One scroll owner in chat; tail never virtualized; hot region mounted | P3A sec. 6.1-6.4 | `stream-single-scroll-owner`, `stream-no-nested-scroll`, `stream-tail-never-virtualized`, `stream-hot-region-mounted` |
| User message never in the live tail | P3A sec. 2.1 #9 | `single-send-user-never-in-tail`, `optimistic-boundary-not-in-tail` |
| Token flood does not re-render the turn list | P3A sec. 9 A2 | `stream-token-flood-no-list-rerender` |
| T0 actions never overflow at 320/480/640 | P3B G-3 | `composer-t0-*`, `turn-t0-*` |
| One job source; no local job phase | P3B G-2 | `reply-job-single-source`, `grep-no-stored-job-phase-outside-store` |
| Stop always reachable | P3B G-4 | `stop-always-reachable` |
| Draft never lost on failure/switch/reload | P3B G-1 | `draft-*` |
| Exactly one action region per surface | P4A sec. 4.1 | `editor-shell.test.tsx` + runtime `[data-ui-action-region]` count |
| Every close path runs one guard | P4A sec. 4.7 | `leave-guard.test.ts` (15 paths), `settings-dirty-guard.spec.ts` |
| 500+ rows usable; no expanded per-entry forms | P4B sec. 1 | `collections-*`, `settings/collections/quick-replies` at 500 rows |
| Guided input/output visible together at >=760 | P4B sec. 1 | `guided-split.spec.ts`, `guided/compact.test.*` |
| One host per tab; open twice focuses | P2 sec. 8 | `tabs/registry.test.ts`, `window-move-resize-persist.spec.ts` |
| Windows 100-149, overlays above; Esc closes one layer | P2 sec. 6.7 | `z-index.test.ts`, `overlay-stack.test.ts` |
| Rails >=56, center >=560 until overlay | P2 sec. 7.4 | `split-guard.test.ts` |
| No color literal; one provider; one layer order | P2 F-01/F-04 | `theme-adapter.test.ts`, `custom-css.test.ts` |

### 6.3 Rail panels and job mount

| Surface | Retired Lit | Parity must-haves | States | Spec |
|---|---|---|---|---|
| `party` | `chat/party-manager.ts`, `party-manager-views.ts`, `party-trigger-modal.ts`, `party-settings-form.ts` | (1) pinned user row = persona selector, never removable; (2) roster from one Query; (3) add via Combobox; (4) member config writes immediately, no draft; (5) "Party settings" opens `chat-settings?tab=party`; (6) badge = member count only | five | `surface-party.spec.ts` |
| `lore` | `chat/chat-lorebook.ts` (rail mode only) | (1) attached books + entry counts; (2) attach/detach as full-array `PATCH {lorebook_refs}`; (3) no per-book enable flag; (4) no notes section (D-7); (5) "Open lorebook" opens the window | five | `surface-lore.spec.ts` |
| `queue` | `chat/generation-queue.ts`, `chat/activity-box.ts` | (1) projection of P3B `selectFeed` filtered to queued/paused; (2) card = `JobCard variant="compact"`; (3) stop/cancel dispatch P3B intents; (4) running work stays in dock + Notifications | five | `surface-queue.spec.ts` |
| `notifications` | `chat/activity-panel.ts` | (1) host only, body is P3B feed; (2) header badge = `selectCounts`; (3) grouped Active/Completed, filters, clear completed, 50 cap | five | `surface-notifications.spec.ts` |
| `media` | `chat/media-rail.ts`, `chat/chat-image-row.ts`, `chat/image-inspector.ts` | (1) `before`-cursor paging, turn-grouped; (2) variants grouped by `variant_of \|\| id`; (3) lightbox is the only fullscreen viewer; (4) inspector keeps prompt/seed/size + regenerate/delete; (5) panel never mutates turn media | five | `surface-media.spec.ts`, `media-lightbox.spec.ts` |

### 6.4 Chat readers

| Surface | Retired Lit | Parity must-haves | States | Spec |
|---|---|---|---|---|
| `history` | `chat/history-browser.ts`, `chat/chat-history-panel.ts` | (1) search-first, index visible below; (2) one ordinal rule shared with the stream; (3) live turn present with `Live` badge; (4) jump via P3A target (master) or `APP_INTENT` (popout); (5) virtualized >50; (6) no stream scroll from the window | five | `surface-history.spec.ts` |
| `turn-detail` | `chat/turn-detail.ts`, `chat/chat-turn-row.ts` (detail mode) | (1) read-only; (2) sections Overview/Prompt/Compressed/System/Raw; (3) per-turn instance key so two can coexist; (4) "Open in stream"; (5) `stale` badge | five | `surface-turn-detail.spec.ts` |
| `context` | `chat/context-inspector.ts`, `context-views.ts`, `settings/payload-viewer.ts` | (1) read-only payload inspector; (2) budget meter + lore activations; (3) refresh is explicit, no focus refetch; (4) no compression writer; (5) footer link to `chat-settings?tab=compression` | five | `surface-context.spec.ts` |
| `starred` | `chat/chat-starred-panel.ts`, `chat/chat-starred-window.ts` | (1) insert into composer draft; (2) reorder up/down only; (3) remove with confirm; (4) missing-favorite badge; (5) 24 cap = locked add | five | `surface-starred.spec.ts` |

### 6.5 Editors, collection hosts, and the settings kind

| Surface | Retired Lit | Parity must-haves | States | Spec |
|---|---|---|---|---|
| `chat-settings` | `chat/chat-settings.ts`, `chat-settings-views.ts`, `chat/chat-options-editor.ts`, `chat/chat-regex-panel.ts`, `chat/chat-images-panel.ts` | (1) six tabs incl. compression; (2) one draft + one Save over six channels; (3) no immediate `PATCH`; (4) dirty guard on every close path; (5) popout blocked while dirty | P4A 3.8 set | `settings-dirty-guard.spec.ts` |
| `lorebook` | `chat/chat-lorebook.ts` (window mode) | (1) 1100x760 host over P4B book workspace; (2) three panes visible above 760; (3) `chat` book type included; (4) one footer | P4B set | `surface-lorebook.spec.ts` |
| `settings` | `settings/*` (19 pages), `settings/settings-tabs.ts`, `settings/settings-about.ts`, `settings/settings-debug.ts` | (1) one 19-row tab map (17 visible after P4B, 2 gated: `compression-server`, `companion`); (2) one action region per page; (3) `debug`/`about` reachable as tabs; (4) admin-only backup/system capability remains reachable (page ownership is P4A's tab map) | P4A 3.8 set | `settings-pages.spec.ts` (amended 2026-12-14, P6 Phase 1 gate, P5 D-5a-13: parity is signed on the page host `/settings/<tab>` only; the `settings` kind's `window`/`popout` body remains `loadPlaceholder` and is a P5 follow-up, not cutover parity) |
| `guided` | `library/guided-wizard.ts`, `guided-*-step.ts`, `guided-card-form.ts`, `guided-scenario-form.ts` | (1) transient window, no route/popout; (2) inputs left, request log right, no overlap 760-1100; (3) Finish is the only filled button and does not write the server; (4) survives close/reopen via host draft | P4B set | `guided-split.spec.ts` |

### 6.6 Legacy `?window=` retirement and non-surface mapping

13 values exist in `webui/app/src/router.ts:7-21`. Every one must resolve once and never reach a dead screen.

| Legacy value | Destination | Verification |
|---|---|---|
| `chat-history` | `/window/history?chat=<id>` | `legacy-alias.spec.ts` row |
| `party-manager` | `/window/party?chat=<id>` | row |
| `media-rail` | `/window/media?chat=<id>` | row |
| `activity` | `/window/notifications?chat=<id>` | row |
| `settings` | `/window/settings?tab=<mapped>` (`appearance`/`history` -> `chat-config`, `generation` -> `connections`, `defaults` -> `connection-roles`, valid P4A ids pass through, else `chat-config`) | row (2026-12-14 gate: resolves to the window route; body is the 6.5-amended placeholder until the P5 follow-up lands) |
| `chat-settings` | `/window/chat-settings?chat=<id>&tab=<tab>`; bad tab -> `general` | row |
| `chat-starred` | `/window/starred?chat=<id>` | row |
| `debug` | `/window/settings?tab=debug` (sub-tabs dropped) | row (2026-12-14 gate: resolves to the window route; body is the 6.5-amended placeholder until the P5 follow-up lands) |
| `context` | `/window/context?chat=<id>` | row |
| `turn-detail` | `/window/turn-detail?chat=<id>&turn=<n>`; missing `turn` -> "No turn selected" | row |
| `chat-lorebook` | `/window/lorebook?chat=<id>` | row |
| `global-lorebook` | `/library/lorebook` | row |
| `ui-kit` | `null` in production (C-10); dev path in `npm run dev` | row + bundle string check (C-10 verify) |
| any unknown | `null`, `chat` preserved, no error screen | `legacy-alias.spec.ts` negative case |

### 6.7 Parity is not met if any of these is observed

| Negative | Detection |
|---|---|
| Two action regions on one mounted surface | `[data-ui-action-region]` count assert in `editor-shell.test.tsx` and `settings-pages.spec.ts` |
| A second vertical scroll in the centre | `stream-no-nested-scroll` |
| A T0 action inside an overflow menu at 320/480/640 | `composer-t0-*`, `turn-t0-*` |
| A window offering `Dock` without a rail host, or `Expand` without a page route | registry contract test (P5 sec. 5.1) |
| A duplicated job card/toast path | `job-no-duplicate-card` |
| A legacy `?window=` value reaching a blank screen | `legacy-alias.spec.ts` (14 cases) |
| A surface with no size or a size outside `sizes.ts` | `surfaces/sizes.test.ts` |
| Colour-only state signalling | axe run + `BadgeSet` contract test |
| A defect from design spec 0.2 reproduced as "parity" | per-surface review line in 6.1 |

---

## 7. E2E gate

### 7.1 Runner and pinning (satisfies D-010)

- Add `@playwright/test` and `@axe-core/playwright` as `webui` devDependencies; config `webui/playwright.config.ts`; specs `webui/e2e/**/*.spec.ts`. P2 owns this base harness; P6 consumes it (I-33).
- Pin the container/browser image to the Playwright version in `package.json`; record the exact tag **and digest** in `webui/e2e/IMAGE`. CI reads that file; a version bump without an image bump fails.
- Projects: `chromium` only for gating; `chromium + firefox` for the legacy-alias and color-scheme specs only (nightly, non-blocking).
- Workers: 1 for visual and perf specs, 4 otherwise; a spec that mutates fixture state declares `test.describe.configure({ mode: "serial" })`. Each worker gets its own fixture data directory and server (I-34).
- **One UI base switch.** Every spec imports `UI_BASE` from `webui/e2e/lib/ui-base.ts`: `process.env.UI_BASE ?? "/react/"`. `UI_BASE` always carries a trailing slash (`/react/`, `/default/`); Phase 3 sets `UI_BASE=/default/` in the CI job and in `.env.e2e`. No spec hardcodes a folder name, so S3-S6 do not touch a single spec file.
- D-010 closure: the `webui-e2e` job is **blocking** on `pull_request` and on tags. E2E is React-only; the Lit CDP smoke never gates and no Lit parity suite is built (C-2).

**Verify:**

```powershell
cd webui
cmd /c npx playwright --version
Select-String -Path e2e/IMAGE -Pattern "mcr.microsoft.com/playwright:v"
cmd /c npm run e2e -- --list
```

### 7.2 Fixture contract

Fixtures are committed `dbtool` backup directories (`BackupFormat = "chronicles-decree-backup"`, `BackupVersion = 1`), because a backup *is* a restorable data directory and carries a version-stamped manifest.

| Fixture | Contents | Used by |
|---|---|---|
| `base` | 3 universes, 3 characters, 2 chats, 20 turns, 1 connection (mock provider), 1 party member, 8 images | every surface spec |
| `bulk` | one 1000-turn chat, 500 quick replies, 120 regex rules, 60 images, 100 lorebook entries | history/media/collections/perf |
| `states` | persistent states only (`failed`, `broken`, `greeting`, `stale`, every job presentation label, every editor state) | visual + state specs |
| `cutover` | `ui_state` rows under **both** `react` and `default`, plus archival `classic` rows, and `user.config.ui`/`layout` present | section 12.4 |

Rules: fixtures are produced by `webui/e2e/fixtures/build.ts` (API-driven, run once, results committed); `FIXTURE_SHA256` guards accidental edits; `globalSetup` copies `fixtures/<name>` to a **per-worker** data directory and sets `CHRONICLES_DATA` and `CHRONICLES_LISTEN` (I-34). No mutable fixture is shared across workers. Auth uses a `storageState` produced once per fixture, not a login per spec. Fixture timestamps, ids, and model names are pinned so baselines are byte-stable.

Transient states (`streaming`, `pending`, `running`, `saving`) are never baked into a fixture. The specs drive the existing mock provider (`scripts/e2e/mock-provider.mjs`) with a scripted chunk schedule and a pause gate, then assert at a marked chunk index; under `reducedMotion: "reduce"` the live ring renders as the static 2px accent fallback (spec 3.3), so the screenshot is deterministic.

A synthetic theme folder (`webui/e2e/fixtures/theme-b/index.html`, no `ui.json`) is mounted into `StaticRoot` by the harness. It proves direct access without metadata and gives the switch spec a second target, which no longer exists in a release package.

**Verify:**

```powershell
cd webui
cmd /c npm run e2e:fixtures -- --check
Get-Content e2e/fixtures/FIXTURE_SHA256
go run ../server/cmd/dbtool -data e2e/.fixtures/base -check
```

### 7.3 Flows

Spec 5.7 flows, plus the cutover-specific ones that only exist because of the switch.

| # | Flow | Spec | Pass criterion |
|---|---|---|---|
| 1 | send -> stream -> stop | `chat-send-stream-stop.spec.ts` | boundary card appears once; tail streams; Stop leaves the completed prefix with no stopped/partial label; no user row in tail |
| 2 | regenerate last reply | `chat-regenerate.spec.ts` | `regenerate-last-reply` is destructive: same reserved position, **new id**, variants reset `1/1`; `regenerate-party-block` keeps member positions with new ids; cascade copy names the scope; one request |
| 3 | swipe variants | `chat-variants.spec.ts` | `swipe-keeps-row-id`: same row id and position; `n/m` updates; variant menu below 520 container |
| 4 | edit boundary | `chat-edit-boundary.spec.ts` | inline edit commits; scroll anchor preserved |
| 5 | edit assistant | `chat-edit-assistant.spec.ts` | edit badge; no tail duplication |
| 6 | delete boundary | `chat-delete-boundary.spec.ts` | reflow + toast; no silent regeneration |
| 7 | broken pipeline | `chat-broken-pipeline.spec.ts` | "No reply yet" state label + "This chat ends with your message" copy + explicit Generate reply (copy reconciled to design 3.10) |
| 8 | reconnect | `chat-reconnect.spec.ts` | banner, resume from last event id, draft intact |
| 9 | job failure repair | `jobs-failure.spec.ts` | one card, one focused toast; text repair is a new command (Open + regenerate), image repair is Regenerate; no Retry button |
| 10 | settings dirty guard | `settings-dirty-guard.spec.ts` | Save/Discard/Stay on close, Esc, route, reload, UI switch |
| 11 | guided split | `guided-split.spec.ts` | inputs and log both visible at 760/900/1100; stack at 759 |
| 12 | multi-UI switch | `multi-ui-switch.spec.ts` | full load to the synthetic theme; `?chat=` preserved; `window`/`tab` dropped; dirty sheet first |
| 13 | window move/resize/persist | `window-move-resize-persist.spec.ts` | geometry survives reload; clamped on shrink |
| 14 | popout and reopen | `popout-reopen.spec.ts` | single instance, focus return, dirty close blocked |
| 15 | context menu mouse + Shift+F10 | `context-menu-mouse-keyboard.spec.ts` | same action set as the kebab |
| 16 | color scheme switch | `color-scheme-switch.spec.ts` | light/dark/contrast; no flash; persisted per UI |
| 17 | legacy alias sweep | `legacy-alias.spec.ts` | 14 cases from 6.6 |
| 18 | root redirect | `root-redirect.spec.ts` | `/` -> 302 `/default/`, query preserved |
| 19 | served-theme listing | `uis-list.spec.ts` | `default` present and first; the synthetic theme listed with `hasMetadata: false`; direct URL works for both |
| 20 | version handshake | `version-handshake.spec.ts` | mismatch renders the blocking gate with Reload + Open default UI |
| 21 | v23 cutover | `v23-cutover.spec.ts` | `cutover` fixture: rows relabelled to `default`; archival `classic` rows untouched and unread; `user.config.ui`/`layout` gone |
| 22 | keyboard map | `keyboard-map.spec.ts` | spec 4.8 combos fire in scope; help sheet matches the registry |
| 23 | axe sweep | `a11y.spec.ts` | zero critical/serious on 10 targets x 3 schemes |

### 7.4 CI wiring

```powershell
cd webui
cmd /c npm run build                       # emits webui/react pre-cutover, webui/default post-cutover (React only)
cmd /c npm run e2e                         # blocking
cmd /c npm run e2e -- --grep "@perf"       # perf gate
cmd /c npm run e2e -- --grep "@visual"     # visual gate
```

`webui-e2e` job: `CI=1`, `retries=1`, `forbidOnly`, traces on first retry, screenshots only on failure, `workers=1` for `@visual`/`@perf`. Artefacts: `webui/e2e/.artifacts/` (gitignored) + the diff images on failure.

---

## 8. Visual gate

### 8.1 Method

- Screenshot the surface root (`[data-ui-surface]`), not the viewport, except shell baselines which use the full viewport at a fixed size.
- Fixed context: viewport per matrix, DPR 1, `locale: "en-US"`, `timezoneId: "UTC"`, `reducedMotion: "reduce"` (this disables the live border animation so baselines are deterministic; motion is covered separately by 3 non-diff screenshots in `@motion`).
- Comparator: `maxDiffPixelRatio: 0.002`, `threshold: 0.2`, `animations: "disabled"`, `caret: "hide"`, `scale: "css"`.
- Baselines live in `webui/e2e/__screenshots__/<scheme>/<surface>/<state>.png` and are committed.
- Governance: `--update-snapshots` only on the pinned image, in a commit whose message lists the reviewed surface ids; a diff over threshold fails CI with the diff artefact attached.

### 8.2 Matrix (derived, not sampled)

| Set | Source | Count |
|---|---|---|
| Shell | 5 shell classes ([ui-foundation.md](ui-foundation.md) sec. 7) x dark/light | 10 |
| Turn states | [ui-design-spec.md](ui-design-spec.md) 3.3 (13 rows after `partial` is removed) x dark/light | 26 |
| Panel states | 3.6 (header, rows, empty, loading, error, locked, stale, lazy-error = 8) x dark/light | 16 |
| Job states | 3.7 presentation labels (queued, running, streaming, done, failed, cancelled, paused = 7) x dark/light | 14 |
| Editor states | 3.8 (clean, dirty, saving, saved, save-error, validation, conflict, delete-confirm, deleting, empty/new, locked, loading = 12) x dark/light | 24 |
| Contrast | one canonical state per family x contrast | 4 |
| Size presets | Compact / Comfortable / Spacious shell | 3 |
| **Total** | 10 + 26 + 16 + 14 + 24 + 4 + 3 | **97** |

Job visuals are presentation labels: `failed` maps from `error`, `paused` is derived from retry/offline, and neither is a stored phase. The 97 total is re-derived from 13 turn states after `partial` was removed, not the old 14. Rows that are visually identical may be merged only by an explicit amendment recorded in the review thread; silent pruning fails the gate.

### 8.3 Commands

```powershell
cd webui
cmd /c npm run e2e -- --grep "@visual" --project=chromium
cmd /c npm run e2e -- --grep "@visual" --update-snapshots   # review-thread approval required
```

---

## 9. Performance gate

### 9.1 Budgets and measurement

| ID | Budget | How measured | Spec |
|---|---|---|---|
| P-1 | `app-ready` <= 2000 ms and `chat-ready` <= 2500 ms, median of 3 cold runs | `app-ready` is emitted by `bootstrapHost` after theme applied + router mounted; `chat-ready` is emitted by P3A's chat surface or a named host hook after the first stream row paints, not guessed by `bootstrapHost`. Read via `page.evaluate("performance.getEntriesByName")`. CPU 4x throttle, no network throttle, fresh context per run, pinned image. Locally served build; no dev server. | `perf-first-paint.spec.ts` |
| P-2 | Sealed turn components re-render **0 times** during a 60-chunk stream | DEV-only `webui/app-react/src/dev/stream-profiler.ts` (pre-cutover path) wrapping `TurnCard` in `React.Profiler`; counters on `window.__uiPerf.turnCommits`. Assert sealed = 0 and live tail >= 1. Runs in a dedicated dev-server job (`npm run dev`), not the production-build E2E job; the profiler is tree-shaken from production (absence asserted below). | `perf-stream-rerender.spec.ts` |
| P-3 | No long task > 50 ms during a 1000-turn scroll sweep | `PerformanceObserver({entryTypes:["longtask"]})` + `requestAnimationFrame` deltas while scrolling to top and back to bottom; fail on any >50 ms task. | `perf-scroll.spec.ts` |
| P-4 | Surface open p95 <= 250 ms for `lorebook`, `media`, `settings` | `performance.mark` at open click, measure at `data-ui-ready="surface"`; 5 iterations, p95. | `perf-surface-open.spec.ts` |
| P-5 | Entry <= 380 KB gzip; each lazy chunk <= 250 KB gzip; all JS <= 900 KB gzip; packaged `webui/` <= 45 MB | `webui/scripts/check-bundle.mjs` gzips each emitted `.js`, prints a table, fails on budget. | `check-bundle.mjs` |

**Ownership of P-5.** The design spec says the bundle budget is "set in P2", and P2 repeated the promise without a number. A budget is a measurement threshold, and no React bundle exists until the planes are built, so P2 could not have set it; P6 is the first point where the number and the gate coexist. This is not a duplicate owner: no later plan supplies a figure (verified across all `docs/plans/*.md`), so A-2 asks P2 to adopt these numbers retroactively rather than leaving the promise open.

**Comparison figure, not a budget.** The Lit reference build was measured once and recorded for context: entry 262.7 KB gzip / 1098.4 KB raw, `transformers.web` 169.5 KB gzip, `webui/default` 27.28 MB (measured 2026-12-11). It is not a ratio target, because the Lit build stops shipping.

### 9.2 Instrumentation requirements

- `app-ready` and `chat-ready` marks are emitted unconditionally (cheap `performance.mark`), not behind a flag.
- The stream profiler is DEV-only and must be tree-shaken in production: `Select-String webui/default/assets/*.js -Pattern "__uiPerf"` must be empty.
- `check-bundle.mjs` runs in CI as part of the `webui` build job and locally via `npm run check:bundle`.

### 9.3 Commands

```powershell
cd webui
cmd /c npm run build
cmd /c npm run check:bundle
cmd /c npm run e2e -- --grep "@perf"
Select-String webui/default/assets/*.js -Pattern "__uiPerf" -ErrorAction SilentlyContinue
```

---

## 10. Accessibility gate

| Check | Criteria | Command |
|---|---|---|
| axe | zero `critical` + `serious` on 10 targets (shell, chat stream, party, media+lightbox, history, turn details, context, starred, chat settings, drawer mode) x 3 schemes | `cmd /c npm run e2e -- --grep "@a11y"` |
| Keyboard script | send, stop, swipe, edit, settings save, tab move, window dock, Esc layering, skip links | `keyboard-map.spec.ts` |
| Focus return | every surface close path returns focus to the trigger/tab | `focus-return.spec.ts` |
| Zoom | 200% and 320 CSS px: no primary action hidden, composer/footer never clip | `zoom-reflow.spec.ts` |
| Reduced motion | no transitions, no caret blink, `scroll-behavior: auto` | `reduced-motion.spec.ts` |
| Live regions | one announcer; `aria-busy` on the live tail; job status announced | attribute assertions in `a11y.spec.ts` |

---

## 11. Cutover sequence: one ordered unit

### 11.1 The unit

One commit, then one tag. The commit contains S3-S11; the tag follows only after S12 is green on that commit. No intermediate state is committable: after S3 the build is wrong, after S4 docsgen is wrong, after S7 the build is wrong again. Splitting them produces commits that fail `scripts/check.ps1`, which is the gate CI runs.

### 11.2 Ordered steps

| Step | Action | Files | Verify |
|---|---|---|---|
| S1 | Freeze features; branch `cutover/d167` | -- | `git status --porcelain` empty; `git switch -c cutover/d167` |
| S2 | Confirm the P2 harness and the P6 fixture/tooling layer are merged (Playwright base runner, `webServer`, per-worker fixtures, `data-ui-*` hooks, bundle checker, `dbtool` modes) | `webui/e2e/**`, `webui/playwright.config.ts`, `server/cmd/dbtool/main.go` | `cmd /c npm run e2e -- --list`; `go run ./cmd/dbtool -verify-ui-state -data <tmp>` |
| S3 | Rename source trees | `git mv webui/app webui/app-classic`; `git mv webui/app-react webui/app` | `Test-Path webui/app/src/chat,webui/app-classic/src`; `Test-Path webui/app-react` -> False |
| S4 | Swap build targets: React takes the default output; classic becomes a local-only build | `webui/vite.config.ts` (root `app`, `base: "/default/"`, `outDir: "../default"`, `emptyOutDir`); `webui/vite.config.classic.ts` (root `app-classic`, `base: "/classic-dev/"`, `outDir: "../classic-dev"`), invoked only by `build:classic` | `cmd /c npm run build` writes `webui/default`; `cmd /c npm run build:classic` writes `webui/classic-dev`; `git status --porcelain webui/classic-dev` empty (gitignored) |
| S5 | Retarget scripts and projects | `webui/package.json`: `build` -> React, delete `build:react`, add `build:classic` (local), `test` -> React, delete `test:react`; `tsconfig.json` includes `app/src` + `e2e` only; `tsconfig.app-classic.json` excluded from the default build; `vitest.config.ts` single React project with declared thresholds | `cmd /c npx tsc --noEmit`; `cmd /c npm test`; `Select-String webui/package.json -Pattern '"build:react"'` -> empty |
| S6 | Verify the root redirect document and its build copy are gone (P1 owns the deletion) | `webui/index.html`; `scripts/build.ps1:166`, `build.sh:165` | `Test-Path webui/index.html` -> False; `Select-String scripts/build.ps1,scripts/build.sh -Pattern 'index\.html'` -> empty |
| S7 | Retarget docsgen at React | `cmd/docsgen/main.go` (route/test/temporary roots), `frontend.go`, `uicatalog.go`, `docscheck.go` | `go run ./cmd/docsgen -root .. -check` |
| S8 | Append profile v23: relabel + retire the legacy config domains | `server/src/storage/migrations.go`, `storage/migrations_test.go` (pin 22 -> 23), new `storage/uistate_cutover_test.go`, `user/user.go:148-169`, `space/space.go:496`, `user/user_test.go`, `space/space_test.go` | `go test ./src/storage/... -run TestUICutover -v`; `go test ./src/user/... ./src/space/...` |
| S9 | Build and package one UI folder | `scripts/build.ps1:136,166-167,192-201`; `build.sh:150,165-166,171-180`: build React only, copy `webui/default/` only, verify the `index.html` copy is absent (P1 removed it), remove any stale non-`default` UI folder from the target | `scripts/build.ps1 -Target windows-amd64 -SkipTests` then `(Get-ChildItem builds/windows-amd64/webui -Directory).Name` -> `default` |
| S10 | Confirm the installer replaces the UI tree wholesale, and that the `templates/` drift is fixed or Linux packaging is explicitly excluded before S13 | `packaging/install.sh:53-63` (copies `$pkg/webui` after deleting the old one; verify, do not restructure) | unpack the tarball into a temp prefix; `ls <prefix>/webui` -> `default` only |
| S11 | Docs + regenerate | section 16 | `go run ./cmd/docsgen -root .. -check`; `scripts/docs.ps1` no-op |
| S12 | Green slate on the commit | -- | `scripts/check.ps1`; `cmd /c npm run e2e`; `cmd /c npm run check:bundle` |
| S13 | Tag and package (only after the installer fix lands or Linux packaging is explicitly excluded) | -- | `git tag -a v<next> -m "D-167 cutover"`; `./scripts/build.sh --target linux-amd64 --skip-tests --tar`; `builds/linux-amd64/chronicles-server -version` equals `Get-Content builds/linux-amd64/VERSION` equals `git describe --tags --exact-match` |
| S14 | Release note: what changed and what to expect on an existing dev profile | -- | note states: theme/layout reset to new defaults; a v23 profile will not open on an older build; rebuild to start clean; how to inspect the reference tree locally (unsupported) |
| S15 | Post-cutover verification on a dev profile copy | -- | `curl.exe -sI http://127.0.0.1:8080/` -> `302` `Location: /default/`; `curl.exe -s http://127.0.0.1:8080/uis` lists `default`; server log shows profile `schema_version 23` |
| S16 | Open the reference-tree retirement item in `PLAN.md`, gated on owner confirmation (section 14.3) | `docs/plans/PLAN.md` | `Select-String docs/plans/PLAN.md -Pattern "reference tree"` |

### 11.3 Why this order

- S3 before S4: the configs point at directories; renaming first makes the config diff readable and prevents a window where two configs claim one `outDir`.
- S4/S5 before S6: the build must be able to emit `default/` before the redirect document is removed, or `/` has nothing to serve locally.
- S6 before S9: the package must not carry a root `index.html` that shadows the 302.
- S7 in the same commit as S3: docsgen fails on a missing `components/ui` (F-1) and R3 walks the old root (F-2).
- S8 with S7: the release that ships the renamed folders owns v23 and the domain retirement.
- S9/S10 after S4: packaging copies what the build emits.

### 11.4 What ships, and what does not

| Item | This release | Later |
|---|---|---|
| `webui/default/` (React) | ships | ships |
| `webui/app-classic/` source | in git, frozen, excluded from CI, not tested or served | removed after owner confirmation that the new UI is good (S16, 14.3) |
| `webui/classic-dev/` local build | local only, gitignored | removed with the source |
| `webui/index.html` | no | no |
| `user.config.ui` / `user.config.layout` | deleted by v23 | -- |
| `ui_state` rows for `classic` | archived, unread | optional reset |

---

## 12. Profile v23: relabel and retirement

### 12.1 Migration

```go
{version: 23, name: "ui cutover", apply: profileUICutoverMigration}
```

Appended **last** in `profileMigrations`, after every migration this release ships. The ledger is v21 `ui_state` (P1/store), v22 editor `updated_at` columns (P4A), and v23 cutover (this plan). The release is a combined delivery, so if P3A/P3B land a profile migration after v23 is written, renumber v23 to sit last and re-run the cutover tests before tagging; a v23 that is not last cannot assume the relabel runs on a settled `ui_state` table.

Body requirements (the implementation is Phase 3's; these are the contract):

1. Call `relabelUIStateTx(ctx, tx, "default", "classic", false)`.
2. If it returns `ErrRelabelConflict`, **skip** step 1 and continue. A conflict means both ids hold rows (an operator preview build wrote `default` before the rename); the `classic` rows are the deliberate ones and are not merged.
3. Call `relabelUIStateTx(ctx, tx, "react", "default", true)`.
4. Delete `ui` and `layout` from the profile `user.config`.
5. Touch no chat DB and no system DB.

Companion code change in the same commit (F-3): remove `"ui"` and `"layout"` from `ConfigDomains` (`user/user.go:148-169`) and from the `resetSpace` keep-list (`space/space.go:496`), and update the tests that assert they survive.

### 12.2 Invariants

- A conflict in step 1 leaves the transaction usable; steps 2-4 still apply (the primitive must raise the conflict before any mutation).
- Order is fixed: reversing steps 1 and 3 lets the preview rows overwrite React's live state.
- Row counts and bytes move with the rows, so a relabel can never exceed `bytesPerUI`.
- Empty `ui_state` table (fresh profile) -> steps 1-3 no-op, keys deleted if present, version recorded.
- v23 never runs twice for one profile (append-only migration chain).
- Neither relabel is exposed over HTTP (store sec. 9: no relabel route).
- **`classic` becomes an archival id with no serving folder.** Step 1 exists to preserve preview-build rows from step 3's overwrite, not to keep a UI alive. `ui_state` rows are allowed to outlive their folder (store sec. 11), so these rows are intentionally retained and never read.
- The legacy keys are deleted here, not deferred: there is no second owner to protect them and no deployment whose data would need them (C-7).
- v23 is the final migration in the release; a later append renumbers it (12.1).

### 12.3 Tests

`server/src/storage/uistate_cutover_test.go`:

| Test | Asserts |
|---|---|
| `TestUICutoverRelabelOrder` | rows under `default` + `react` end under `classic` + `default` |
| `TestUICutoverPreviewConflictSkips` | rows under `default`, `classic`, `react` -> `classic` keeps its own rows; `default` ends with React's rows; step 3 applied |
| `TestUICutoverEmptyTable` | no error, version 23, zero rows |
| `TestUICutoverBytesAndCapsMoved` | `SUM(bytes)` and `COUNT(*)` unchanged by step 1; step 3's deletions accounted |
| `TestUICutoverConflictLeavesTxUsable` | step 1 conflict -> step 3 write succeeds in the same tx |
| `TestUICutoverRetiresLegacyConfig` | `user.config.ui`/`layout` absent after v23; other domains untouched |

Plus: `user_test.go` `Patch` rejects `ui`/`layout` after the domain removal; `space_test.go` reset no longer preserves them; `migrations_test.go` pinned at 23.

### 12.4 Verification

```powershell
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
cd server
go test ./src/storage/... -run TestUICutover -v
go test ./src/user/... ./src/space/...
go run ./cmd/dbtool -data <fixture-copy> -verify-ui-state -expect-ui-ids "default,classic"
go run ./cmd/dbtool -data <fixture-copy> -relabel-ui-state -from default -to react -overwrite
go run ./cmd/dbtool -data <fixture-copy> -relabel-ui-state -from classic -to default
go run ./cmd/dbtool -data <fixture-copy> -verify-ui-state -expect-ui-ids "react,default"
```

`-verify-ui-state` prints `ui_id -> rows/bytes` and exits non-zero when a listed id is absent or an unlisted id is present. The reverse pair proves v23 is symmetric and exercises the same primitive any future folder rename needs; it is a test/CI affordance, not a downgrade path (section 13).

---

## 13. Recovery: there is no rollback

### 13.1 The rule

The project is unreleased with zero deployments. There is no production dataset, no installed base, and no compatibility window, so **no rollback contract exists and none is built.** Inventing one would add a shipped second UI, a downgrade procedure, and a retention shim -- all protecting data that does not exist, against a policy that explicitly permits pre-1.0 rebuilds.

Recovery is a rebuild:

```powershell
# whole data tree
Remove-Item -Recurse -Force data
# or one profile
Remove-Item -Recurse -Force data/users/<id>
```

Relaunch; the server recreates the tiers, and fixtures are re-copied for tests (`sec. 7.2`).

### 13.2 What remains, and why

| Item | Status | Reason |
|---|---|---|
| v23 applies to an existing dev profile on first open | verified by `TestUICutover*` and `v23-cutover.spec.ts` | the relabel is cheaper than rebuilding a hand-made dev profile, and it proves the primitive |
| A v23 profile refuses to open on an older build | expected, loud, by design (`backup.go:312-315`, version policy) | "stale data fails loudly" is the intended behaviour, not a failure mode to engineer around |
| `dbtool` backup/restore (`-data -out`, `-check`) | available as a local convenience | the developer may snapshot their own dev data before experimenting; never a gate |
| `dbtool -relabel-ui-state` / `-verify-ui-state` | verification primitive | proves v23 both directions and serves any future folder rename (store S-17) |
| `-ui-default` | a supported flag, pointed at a served folder | with one folder shipped, it has no fallback target |

### 13.3 Why Lit is not a recovery path

A recovery build must be known-good against the data it reads. The Lit UI has confirmed breaking changes against current contracts, so presenting it as a fallback would turn one failure into two and imply support that will not be given. It is kept for comparison only (C-13), and any local reference comparison must use a pre-cutover data copy, since v23 deletes the `user.config` values it reads.

### 13.4 What a release note must say

One paragraph, no procedure: theme and layout reset to the new defaults; an existing dev profile is relabelled on open; a v23 profile will not open on an older build; rebuild to start clean; inspect the reference tree locally (unsupported) if you need to compare.

**Verify (the only cutover drill):**

```powershell
Copy-Item -Recurse data data-copy
# boot the new build against data-copy, open / and one chat
cd server; go run ./cmd/dbtool -data ..\data-copy -verify-ui-state -expect-ui-ids "default,classic"
```

---

## 14. `user.config` retirement

### 14.1 Decision

`user.config.ui` and `user.config.layout` are deleted by v23, together with their server owners and the client-side legacy migration. No retention release, no compatibility shim (C-7).

Why this is sound here: the values existed for one consumer (the Lit UI), that consumer is not shipped, and the project is undeployed -- so the only party that could lose a stored theme is the developer, whose profile holds defaults rather than use. Retention would preserve a second owner for values nothing reads, which the pre-1.0 policy forbids.

The rejected alternative (retain one release plus a browser migration) was defensible while Lit shipped as a fallback: the browser migration runs after the server migration, so deleting early would have destroyed its source. With Lit demoted to a source reference, that ordering problem disappears and the migration has no remaining user.

### 14.2 States

| Release | `ui` / `layout` keys | Reader | Writer |
|---|---|---|---|
| Now (v21) | present | `webui/app-classic` reference build (pre-cutover data copy) | Lit |
| Cutover release (v23) | deleted | none | none |
| Later | absent from `ConfigDomains`; `PATCH /user` rejects them | -- | -- |

The reference tree still needs them: any local comparison must use a pre-cutover data copy (13.3).

**Verify:**

```powershell
Get-ChildItem webui/app/src -Recurse -Include *.ts,*.tsx | Select-String -Pattern 'user\.config|config\.layout'
```

Expected: no hits (the migration is retired, so even the source mapping is gone).

### 14.3 Reference-tree retirement (trigger: owner confirmation)

`webui/app-classic/` stays until the owner confirms the new UI works well. Its three roles are a feature inventory, a record of superseded design concepts, and a behaviour reference for diagnosing a suspected forgotten concept -- so it is consulted during acceptance, not maintained afterwards.

Delete in one change, once confirmation is recorded:

1. `webui/app-classic/`, `webui/vite.config.classic.ts`, the `build:classic` script, `webui/classic-dev/`.
2. Optionally `DELETE` the archival `classic` rows (store sec. 11 keeps them otherwise; both are defensible).

**Verify (when retired):**

```powershell
Test-Path webui/app-classic                          # expected: False
Select-String webui/package.json -Pattern "classic-dev"   # expected: empty
go run ./cmd/dbtool -data <copy> -verify-ui-state -expect-ui-ids "default"
```

---

## 15. docsgen and `webui/app`

### 15.1 Current state

| Builder | Root today | Anchor |
|---|---|---|
| UI catalog | `webui/app/src/components/ui` only, `.ts`, `ui-*` names, `customElements.define` for the tag | `uicatalog.go:19,26-35,42,57` |
| Tests | `webui/app/src` | `main.go:733` |
| Temporary markers | `webui/app/src` | `main.go:785` |
| Routes (frontend) | `webui/app/src/router.ts`, `state/windowing.ts`, `components/app-shell-windows.ts`, `components/settings-tabs.ts`, `components/chat-settings.ts` | `main.go:415-416`, `frontend.go:48,85` |
| Curated checks | `webui/app/src` | `docscheck.go:282-285` |

`-check` fails on a missing file, a stale byte, or an unexpected extra file in `docs/generated` (`main.go:121-162`). It does not fail when a tree is silently unindexed, which is why the omission is invisible today and fatal at the rename (F-1).

### 15.2 Target: React only

`webui/app-classic` is excluded because it never ships; indexing it would document a tree users cannot open.

| Concern | Target |
|---|---|
| UI catalog | read `webui/app/src/**/*.tsx` with an explicit include set (design primitives, shell, panels, surfaces, chat, editor, settings, library, guided); pair each module with its `*.test.tsx`; emit `Component | Source | Test | Consumers`, consumers from the P5 registry and shell imports |
| Required root | fail loudly when `webui/app/src` is absent, preserving today's hard-fail behaviour (`uicatalog_test.go:50-55`); ignore `webui/app-classic` even if present |
| Tests doc | `webui/app/src` only |
| Temporary markers | `webui/app/src` + `server/` + `scripts/`; no archive root |
| Routes doc (frontend) | read `webui/app/src/surfaces/registry.ts` + `src/router.ts`; the `?window=` list becomes the alias table (13 rows from 6.6) instead of `WINDOW_KINDS` |
| Curated checks | walk `webui/app/src` only |

### 15.3 Rules

- No hand-edited `docs/generated/*`. Regeneration is `go run ./cmd/docsgen -root ..`.
- `ui-components.md` must name every React component the shell mounts; an unlisted module is a gate failure, asserted by a test comparing the registry's surface ids to the doc's rows.
- No `ui-components-classic.md` is generated: the archive is out of the docs contract.
- `cmd/docsgen/uicatalog.go` carries a temporary `TODO(D-167/P6)` marker for the React retarget; it appears in `docs/generated/temporary-code.md` until S7 replaces the reader and removes the marker.

**Verify:**

```powershell
cd server
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go run ./cmd/docsgen -root ..
go run ./cmd/docsgen -root .. -check
Select-String -Path ../docs/generated/routes.md -Pattern "chat-history" | Measure-Object   # 1 hit, legacy column
Test-Path ../docs/generated/ui-components-classic.md                                       # False
```

---

## 16. Docs list

| File | Required change | Verify |
|---|---|---|
| `docs/ARCHITECTURE.md` | profile-tier line gains `ui_state`; the `:10` boundary diagram names the React UI; UI line states React is the default and one UI folder ships; stays <=80 lines | `scripts/check.ps1` (line-cap + docs checks) |
| `docs/subsystems/data.md` | ownership row for `ui_state` rows in the profile tier; note that v23 retires the `ui`/`layout` config domains | `go run ./cmd/docsgen -root .. -check` |
| `docs/subsystems/ui.md` | owners: `webui/app` (React, shipped); `webui/app-classic` (frozen source reference; optional local `classic-dev` build only; not shipped, not documented); boot precedence; `ui_state` rows; popout; surface registry | same |
| `docs/subsystems/ui-styling.md` | custom CSS now lives in the `theme/active` row; shadow-DOM isolation retired for React; layer order; size presets (P2 and P4A both deferred this to P6) | same |
| `docs/subsystems/configuration-owners.md` | remove the dead `user.config.ui`/`.layout` owner row; record that v23 deletes both keys | same |
| `docs/subsystems/configuration.md` | drop `ui`/`layout` from the profile-reset keep-list invariant; no retained config domain | same |
| `docs/subsystems/http.md` | static contract: 302 root, `themeid`, one index fallback, cache policy, `/uis`, `/ui-version`, `/ui-state` family | same |
| `docs/generated/database.md` | regenerate | `go run ./cmd/docsgen -root .. -check` |
| `docs/generated/routes.md` | regenerate (surface table replaces `WINDOW_KINDS`) | same |
| `docs/generated/api-requests.md` | regenerate | same |
| `docs/generated/ui-components.md` | regenerate from React | same |
| `docs/generated/tests.md` | regenerate (React root) | same |
| `docs/generated/temporary-code.md` | regenerate | same |
| `docs/plans/PLAN.md` | retire D-167 on release; add the reference-tree retirement item (S16) | `Select-String docs/plans/PLAN.md -Pattern "reference tree"` |
| `docs/plans/ui-*.md` | archive the topic plans to `docs/archive/plans/` after the release | `Test-Path docs/plans/ui-cutover.md` -> False |

**Umbrella verify:** `scripts/check.ps1` (runs `docsgen -check` at `:90`) and `scripts/docs.ps1` writes nothing.

---

## 17. Packaging and version

### 17.1 Build script changes

| Script | Change |
|---|---|
| `scripts/build.ps1:136` / `build.sh:150` | `npm run build` (React -> `webui/default/` only) |
| `scripts/build.ps1:166-167` / `build.sh:165-166` | copy `webui/default/` only; verify the `webui/index.html` copy is absent (P1 removed it); remove any stale non-`default` UI folder from the target |
| `scripts/build.ps1:192` / `build.sh:171` | `VERSION` unchanged (`git describe`), now must equal the tag |
| `scripts/build.ps1:197-201` / `build.sh:177-180` | archive unchanged; it packs `builds/<target>/` |

### 17.2 Package contents assertion

`builds/<target>/webui/` must contain exactly `default/`, with `index.html` inside it and nothing at `webui/index.html`, and no other UI folder.

```powershell
./scripts/build.ps1 -Target windows-amd64 -SkipTests
(Get-ChildItem builds/windows-amd64/webui -Directory).Name          # default
Test-Path builds/windows-amd64/webui/index.html                     # False
Test-Path builds/windows-amd64/webui/classic-dev                    # False
Test-Path builds/windows-amd64/webui/default/index.html             # True
```

### 17.3 Version and tag

- Version = `git describe --tags --always --dirty`; the bump is required so stale data fails loudly and the cutover build is identifiable.
- Packaged `VERSION` must equal the tag and the binary's `-version` output.

```powershell
git tag -a v<next> -m "D-167 cutover: React default, profile v23"
./scripts/build.sh --target linux-amd64 --skip-tests --tar
./builds/linux-amd64/chronicles-server -version
Get-Content ./builds/linux-amd64/VERSION
git describe --tags --exact-match
```

All three must print the same string. CI's `package` job already runs `-version` (`ci.yml:114`); P6 adds the equality assertion to the release checklist rather than to the job.

### 17.4 Dev snapshot (optional, not a gate)

```powershell
scripts/backup.ps1 -Data data -Out backups\pre-cutover
```

Useful before experimenting with a profile worth keeping; the settings UI exposes the same operation (`Settings -> Backup`, `SettingsBackup` in the retired tree, `POST /system/backups`). It is convenience, not a release prerequisite, because there is no installed data to protect (13.1).

**Verify:**

```powershell
Get-ChildItem backups\pre-cutover | Select-Object Name
cd server; go run ./cmd/dbtool -data ..\backups\pre-cutover -check
```

### 17.5 Post-cutover verification

```powershell
curl.exe -sI http://127.0.0.1:8080/                 # 302, Location: /default/
curl.exe -s  http://127.0.0.1:8080/uis              # default only
curl.exe -s  http://127.0.0.1:8080/healthz          # version equals VERSION
curl.exe -sI http://127.0.0.1:8080/classic-dev/     # 404 by design (C-13)
```

Plus: open one chat, confirm history renders, theme and rail widths are the new defaults, and the server log shows the profile at `schema_version 23`.

**Installer gate before S13:** `packaging/install.sh:58` copies `$pkg/templates`, which shipped packages no longer contain (renamed to `defaults/`, `scripts/build.ps1:150-167`), so the Linux installer fails under `set -euo pipefail`. This is a separate packaging fix that must land before S13; alternatively the tag explicitly marks Linux packaging unsupported. Do not silently ship a broken installer. S10 verifies the `webui/` replacement only and does not restructure `install.sh`.

---

## 18. Phases

### Phase 1 -- Base: fixtures, specs, tooling on the P2 harness

**Files:** `webui/e2e/{IMAGE,lib/ui-base.ts,fixtures/**,global-setup.ts}`, `webui/scripts/check-bundle.mjs`, `webui/app-react/src/dev/stream-profiler.ts`, `server/cmd/dbtool/main.go` (two modes), `server/src/storage/uistate.go` (CLI-facing wrappers), `package.json` scripts. P2 owns `webui/playwright.config.ts`, `webServer`, per-worker fixture data/server, and `data-ui-*` hooks; P6 consumes them.

**Invariants:** harness runs against `/react/` with Lit still default and source-only; no production bundle contains `__uiPerf`; `dbtool` modes never appear as HTTP routes; fixtures are version-stamped backups, one copy per worker; `app-classic` is absent from every CI step and every test target.

**Exit:** `npm run e2e -- --list` lists every spec in 7.3; `npm run e2e -- --grep "@smoke"` green against `/react/`; `dbtool -verify-ui-state` passes on `fixtures/cutover`; `check-bundle.mjs` green on `react/`.

**Phase 1 status: LANDED (2026-12-14).** Verification: `npm run e2e -- --list` 41 tests / 24 files (all 23 7.3 specs plus smoke; 35 Phase 2 placeholders); `npm run e2e -- --grep "@smoke"` 6 passed against `/react/` for `E2E_FIXTURE=base` and `cutover`; `npm run e2e:fixtures -- --check` 108 files; `dbtool -check` on a `base` copy green; `dbtool -verify-ui-state -expect-ui-ids "react,default,classic"` on `fixtures/cutover` prints 6/6/6 rows and exits 0; `check-bundle.mjs react` entry 289.13 KB gzip, max lazy 97.94 KB, all JS 700.10 KB, folder 2.40 MB; `tsc` clean; full React suite 274 files / 2368 tests; `docsgen -check` clean. Landed: `e2e/{IMAGE,lib/ui-base.ts,fixtures/**,global-setup.ts}`, deterministic API-built `dbtool` backups (`base` 470 KB, `bulk` 741 KB, `states` 751 KB, `cutover` 373 KB; `build.ts` rebuild 82 s with the same hash twice), per-worker fixture copies + mock-provider native images + synthetic `theme-b`, `fixtures/index.ts` `fixtureMeta`/`chatId`, 23 flow specs, `scripts/check-bundle.mjs`, `dev/stream-profiler.ts` (`window.__uiPerf.turnCommits`), and `dbtool -verify-ui-state`/`-relabel-ui-state` + `storage.OpenProfileReadOnly`/`ListUIStateUsage`. Gate-driven entry split: `host/router.tsx` lazy-loads `chat-page`, `settings-page`, `settings-collection-page`, `library-page`; entry 576.34 -> 289.13 KB gzip (P-5 caps 380/250/900 pass). Recorded deviations: the fixture copy runs in `serve.mjs` because Playwright starts the webServer before `globalSetup`, which owns the hash check and the one-per-fixture auth `storageState`; `-verify-ui-state` required an absolute-path fix in the read-only DSN; fixtures are profile v22 (v23 is Phase 3); G-4's test naming and the deferred `settings` window body are recorded in sec. 2 and 6.5.

### Phase 2 -- Parity: specs, baselines, budgets, a11y

**Files:** `webui/e2e/**/*.spec.ts`, `webui/e2e/__screenshots__/**`, `webui/e2e/perf/**`.

**Invariants:** every row in 6.3-6.6 has a spec; every baseline in 8.2 exists; each perf budget has a spec; axe zero critical/serious; no design-spec 0.2 defect is reproduced as parity; specs are React-only.

**Exit:** parity sign table complete (6.1); `npm run e2e` green against `/react/` (`UI_BASE=/react/`); `@perf` and `@visual` green; `@a11y` green.

**Phase 2 status: SPECS/BASELINES LANDED; PARITY NOT SIGNED (2026-12-14).** All 35 Phase 2 placeholders replaced, all 13 sec. 6.3-6.6 rows have real specs, all 97 sec. 8.2 baselines exist, each P-1..P-5 budget has a spec, and the 10x3 axe sweep exists. Specs that hit a genuine app defect keep the contract assertion and carry `test.fail(true, "DEFECT: ...")` plus a `// DEFECT:` comment (expected failures count as passed; once fixed the test reports "passed unexpectedly" and must be un-annotated). Do not treat an expected-fail annotation as parity sign-off.

**Phase 2 slice 1 status (2026-12-14): LANDED; PARITY NOT SIGNED.** P2/P1 shell + window-layer reconciliation landed: `shell/app-shell.tsx` fills the AppShell root/main as a bounded column (root `flex:1`/column, `main` `flex:1`, centre wrapper flex) so `[data-ui-surface="shell"]` spans the viewport and `data-shell-class` resolves xl/wide/laptop/compact/overlay; `shell/tabs/rebind.ts` `useRailChatRebind` reconciles persisted rail keys on the first route and on registry snapshots (hard load `/chat/1` rewrites `party@chat:2` to `party@chat:1`) and `shell/tabs/seed.ts`/`host/host-boot.ts` exclude keys already open as in-app windows from the once-ever rail seed; `settings/surface-nav.tsx` measures the settings/editor host (`[data-ui-editor-root]`/surface) so grouped `data-ui-nav-item`/`data-ui-nav-group` render at the overlay width; `host/router.tsx` `WindowHostPage` builds the route instance through `surfaces/instances.ts` `surfaceInstanceKeyFromRoute` (`?chat`/`?turn`) and seeds the chat-settings tab, with `WindowLayer onlyKey` rendering the direct route; `windows/window-host.tsx` renders master keys only when `host[key] === "window"` and popout routes only their own key; `windows/window-manager.ts` resolves `POPOUT_CLOSED` popout keys to instance keys, clears `focusedKey` on removal/reopen, moves a rail-hosted restored key to the window host, runs `assertCanLeave` for restored-before-boot keys, and addresses geometry through grammar-legal `geometryAddressFor` rows (`windows/<kind>` at `scope=chat:<id>`/`ui`, turns `.turn.<n>`); `shell/menu-keyboard.ts` anchors Shift+F10 to the focused element when the anchor has no box; `shell/shortcut-help.tsx` disables Modal Escape so `overlay-stack` closes one layer; `shell/key-scope.ts` marks `shell.spotlight` `allowInEditable`; `design/z-index.ts` adds `Z.librarySurface=90` below windows while settings keeps `Z.routeSurface=160`. 36 slice-1 `test.fail` annotations were removed; `perf-scroll.spec.ts` keeps an expected-fail annotation for remaining long tasks (scroll range is fixed). 13 shell/size-preset baselines were re-captured on host Chromium after the fix (C-3 pinned-image capture still pending). E2E helpers `seedWindows` (`readers.ts`/`visual.ts`) restore `tabs/rails` with `windows/registry`; specs whose unscoped `job-card`/rail-toggle/overlay-drawer assumptions broke under the real wide shell were scoped to the owning surface.

**Phase 2 slice 2 status (2026-12-14): LANDED; PARITY NOT SIGNED.** P5/P3B/P4A entry points + states reconciliation landed: `host/ui-switch.ts` `switchUi` keeps non-UI query params + hash (drops `window`/`tab`/`turn`/`landing`; `opts.chatId` overrides or falls back to query `chat`); `shell/global-menu.tsx` `GlobalMenu` is the header brand trigger (`aria-label="Global menu"`, styled as the old brand label, elevated above `Z.routeSurface` on settings/library overlay routes), lazily reads `GET /uis` on open, exposes the `Switch UI` submenu per served UI, calls `switchUi(target, { chatId, guard: () => assertCanLeaveAll() })`, and disables the submenu with a warning on a failed read; `shell/context-bar.tsx` `ContextBar` renders chat-scoped History/Context buttons through `openSurface({kind, chatId}, "window")` (no second layer); `chat/host/chat-page.tsx` passes `onOpenStarred` -> `openSurface({kind:"starred", chatId}, "window")`; `surfaces/party/user-persona-picker.tsx` + shared `character-list.tsx` wire the pinned user row's persona picker (`PUT /chats/{id}/party/0` preserving raw config via `usePartyWrites.put`, invalidate party, missing-persona state; `member-picker.tsx` reuses the shared character list); `surfaces/lore/lore-panel.tsx` distinguishes initial failure (full `ErrorBlock`) from failed refresh with cached data (stale `The lore list is out of date` `ErrorBlock` over retained rows, retrying both keys); `surfaces/media/media-tile.tsx` adds the missing/404 branch (empty URL, status `missing`, or image load error -> tile error box with Retry via nonce/cache-bust + gallery refetch and Remove via confirm -> `DELETE` -> invalidate `chatKeys.images`; offline-disabled actions via `useTransportUp`), wired through `media-panel.tsx`/`media-turn-group.tsx`; `jobs/job-store.ts` carries optional ephemeral `transport` (`online`/`error`/`loading`) preserved across every `commit` and never reducer-authored, `jobs/job-polling.ts` updates it, tracks `navigator.onLine`, and exports `refreshActiveJobs()` as the one Retry seam, `jobs/job-state.tsx` renders shared loading/error/offline cells (offline notice uses `data-ui-offline`, C-17 state enum unchanged) wired into `JobFeed` and `queue-panel.tsx`, `JobCard.cancelDisabledReason` disables Stop with the offline reason, and `chat/data/use-job-feed.ts` clears transport error on a fresh sync snapshot; `settings/pages/defaults.tsx` adds `data-ui-page="defaults"`; `settings/collections/settings-collection-page.tsx` renders a non-admin registered admin-scoped collection tab (`users`) as an in-place locked surface via shared `SettingsCollectionFrame` + `UsersLocked` (URL kept, no draft, no admin read, no action region) while other unknown/gated/unregistered ids still redirect; `settings-pages.spec.ts` asserts the defaults marker, `visual-editor.spec.ts` locked test updated and un-annotated; E2E harness keys worker ports/data dirs by stable `workerInfo.parallelIndex` (`e2e/fixtures/index.ts`), ignores webServer stdout/stderr unless `E2E_SERVER_LOG=1`, and uses the concise `dot` reporter outside CI. Eight expected-fail annotations removed (`multi-ui-switch` x2, `settings-dirty-guard` UI switch, `surface-history` History opener, `surface-starred` composer Starred, `surface-party` persona picker, `surface-lore` stale marker, `visual-editor` locked); all later-slice annotations remain (chat flows, jobs Regenerate, perf P-1..P-4, a11y axe rows, `v23-cutover` PHASE 3, states visual). Eight host visual baselines refreshed (`dark/light/contrast panel rows`, `dark/light panel stale`, `dark/light editor locked`, `dark panel error`); shell/size-preset baselines matched unchanged (brand trigger renders as the old label). Remaining follow-ups recorded in the ledger: logout/popout leave-guard paths, party/lore offline disable.

**Phase 2 slice 3 status (2026-12-14): LANDED; PARITY NOT SIGNED (flow 3 accepted signed-model gap).** P3A/P3B chat-flow + image-cancel reconciliation landed: `chat/data/use-chat-sync.ts` invalidates turns on non-boundary `turn_committed` (50 ms burst coalescing; boundary commits invalidate sync only; `slot_complete` overlay-only; a later commit invalidation supersedes an in-flight refetch), and `chat/composer/{composer.tsx,stop-and-send.ts}` invalidate turns+sync after a successful composer Stop / Stop & Send (`afterCancel` hook keeps `stop-and-send.ts` pure); server `chat/turnoverlay.go` removes the derived pending `main` slot so a boundary-only turn derives only its identity slot and reaches `broken`; `chat/stream/stream-turn.tsx` renders the `No reply yet` state label with the canonical design-3.10 copy + Generate reply; `storage.TurnMeta.Edited` + `chat.Manager.EditTurn` persist `meta.edited` (greeting rewrites never set it) and `TailGroup` passes it to `MessageCard` (provisional rows suppressed); `chat/host/actions.ts` adds a success-only boundary-delete toast via `ChatToast` wired to Mantine notifications in `use-chat-stream.ts`; `chat.JobView.ImageID`/`JobView.image_id` carries the image row id, `jobs/job-regenerate.ts` is the one image Regenerate adapter wired through `JobFeed`/dock/`NotificationsPanel`/`QueuePanel` (card gate requires chatId+imageId), and `jobs/job-reducer.ts` ignores late `error`/`image_error` against cancelled/done; server `chat/image_job.go` suppresses `image_error` on cancellation so running-image cancel emits `cancelled` then `job_done` with row `cancelled`/empty error. Flow 3 remains the signed R1 reachability consequence (`chat-turn-server.md` S5 signed: no production path mints a second reply-slot candidate); `chat-variants` `[contract: unreachable]` stays expected-fail and is not a slice-3 code defect. Eight expected-fail annotations cleared (`chat-send-stream-stop` composer Stop, `chat-regenerate` completion refetch, `chat-edit-assistant` Edited badge, `chat-delete-boundary` toast, `chat-broken-pipeline` empty tail + design title, `jobs-failure` image Regenerate, `visual-turns` broken-pipeline); 8 host visual baselines refreshed (`dark/light job done/failed/cancelled`, `dark/light turn broken-pipeline`); later-slice annotations remain (perf P-1..P-4, a11y `AXE_DEFECTS` 12 rows, `v23-cutover` PHASE 3, states visual); parity remains NOT SIGNED and slices 4-5 stay.

Verification (2026-12-14, `webui/`, `/react/`):
- `cmd /c npx tsc -p app-react --noEmit` clean; `cmd /c npm run build:react` exit 0; `node scripts/check-bundle.mjs react` PASS (entry 289.13 KB gzip, max lazy 97.94 KB, all JS 700.10 KB / 61 chunks, folder 2.40 MB).
- `cmd /c npm run e2e -- --list`: 342 tests / 46 files.
- `cmd /c npm run e2e` (base): 277 passed, 65 skipped (fixture-gated), 0 failed (6.0 min; includes expected-fail annotations).
- `--grep "@smoke"` (base): 6 passed.
- `--grep "@perf"` (base): 8 passed, 1 skipped (P-3 requires `bulk`); `E2E_FIXTURE=bulk e2e/perf --grep "@perf"`: 2 passed, 7 skipped. P-1 medians: app-ready 1129.8 ms (<=2000), chat-ready 2195.6 ms (<=2500). P-5 `check-bundle.mjs react` exit 0. P-2/P-3/P-4 failures are recorded defects below.
- `--grep "@visual"`: base 55 passed / 52 skipped; `E2E_FIXTURE=states` 52 passed / 55 skipped. 97 PNGs under `webui/e2e/__screenshots__/{dark,light,contrast}/...`: shell 10, size-preset 3, turn 26, panel 16, job 14, editor 24, contrast 4.
- `--grep "@a11y"` (base): 36 passed (30 axe scans + 6 attribute/contract tests; 13 expected-fail defect annotations below), stable across consecutive runs.
- Fixture matrix: `E2E_FIXTURE=states` `chat-variants` + `chat-broken-pipeline` 7 passed; `E2E_FIXTURE=states --grep "states fixture"` 7 passed; `E2E_FIXTURE=bulk --grep "bulk scale"` 1 passed; `E2E_FIXTURE=cutover e2e/v23-cutover.spec.ts` 4 expected-fail (PHASE 3 gate). `cmd /c npm run e2e -- --grep "@smoke"` for `cutover` also unchanged.
- `go run ./cmd/docsgen -root .. -check`: `docs: up to date` + curated checks passed.
- Slice 1 verification (2026-12-14, `webui/`, `/react/`): `cmd /c npx tsc -p app-react --noEmit` clean; `cmd /c npm run test:react` 274 files / 2403 tests passed; `cmd /c npm run build:react` exit 0; `cmd /c npm run e2e` (base) 277 passed / 65 fixture-gated skipped / 0 failed; `--grep "@smoke"` 6 passed; targeted slice specs (`visual-shell`, `legacy-alias`, `window-move-resize-persist`, `popout-reopen`, `context-menu-mouse-keyboard`, `keyboard-map`, `guided-split`, `settings-dirty-guard`, `settings-pages`, `chat-edit-boundary`, `surface-party`, `surface-lorebook`, `a11y`) green; `a11y.spec.ts` 36 passed (12 axe expected-fail annotations kept); `E2E_FIXTURE=bulk e2e/perf/perf-scroll.spec.ts` remains expected-fail (scroll range 14579 px; 20 long tasks 53-74 ms, 13 rAF gaps > 50 ms); `visual-shell.spec.ts --update-snapshots` re-captured the 10 shell + 3 size-preset baselines; `go run ./cmd/docsgen -root .. -check` clean.
- Slice 2 verification (2026-12-14, `webui/`, `/react/`): `cmd /c npx tsc -p app-react --noEmit` clean; `cmd /c npm run test:react` 277 files / 2454 tests passed; `cmd /c npm run build:react` exit 0; targeted slice-2 E2E (`multi-ui-switch`, `surface-party`, `surface-lore`, `surface-starred`, `surface-history`, `surface-media`, `surface-queue`, `surface-notifications`, `surface-context`, `settings-pages`, `settings-dirty-guard`) 85 passed / 2 skipped / 0 failed; `--grep "@smoke"` 6 passed; visual recapture/re-verify: `visual-shell` 23 passed (no PNG change), `visual-panels` `rows|stale` 5 passed, `visual-editor` `locked` under `E2E_FIXTURE=states` 2 passed, `visual-panels` error dark/light 2 passed; 8 PNGs refreshed (list above); `cmd /c npm run e2e` (base) 277 passed / 65 fixture-gated skipped / 0 failed (a first full run hit one deterministic host subpixel text-AA diff on `dark/panel/error.png`, refreshed and confirmed, plus one isolated-passing `visual-jobs` done-card phase-label race on a later run; rerun green); `go run ./cmd/docsgen -root .. -check` clean.
- Slice 3 verification (2026-12-14, `webui/`, `/react/`): `cmd /c npx tsc -p app-react --noEmit` clean; `cmd /c npm run test:react` 278 files / 2478 tests passed; `cmd /c npm run build:react` exit 0; server `go build ./...`/`go vet ./src/chat/... ./src/storage/...`/`go test ./src/chat/... ./src/storage/...` pass; targeted base E2E (`chat-send-stream-stop`, `chat-regenerate`, `chat-edit-assistant`, `chat-delete-boundary`, `jobs-failure`, `chat-reconnect`) 15 passed / 0 skipped / 0 failed; `E2E_FIXTURE=states` (`chat-variants`, `chat-broken-pipeline`) 7 passed / 0 failed after isolating the Generate-reply click on a scratch chat (fixture chat 2 stays pristine; `chat-variants` expected-fail reply-slot stays annotated); visual recapture/re-verify: `visual-turns` broken-pipeline dark/light 2 passed, `visual-jobs` done/failed/cancelled dark/light 6 passed; 8 host PNGs refreshed (`dark/light job done/failed/cancelled`, `dark/light turn broken-pipeline`); full base E2E and `@smoke` were intentionally not rerun per the E2E-cost direction (slice 2 base 277/65/0 remains the base reference); `go run ./cmd/docsgen -root .. -check` clean.

Landed:
- New parity specs for sec. 6.3-6.5: `surface-party`, `surface-lore`, `surface-queue`, `surface-notifications`, `surface-media`, `media-lightbox`, `surface-history`, `surface-turn-detail`, `surface-context`, `surface-starred`, `surface-lorebook`, `settings-pages`; converted `guided-split` and `settings-dirty-guard` (incl. the 6.5 `chat-settings` row).
- Converted 7.3 flows: rows 1-9 (`chat-send-stream-stop`, `chat-regenerate`, `chat-variants`, `chat-edit-boundary`, `chat-edit-assistant`, `chat-delete-boundary`, `chat-broken-pipeline`, `chat-reconnect`, `jobs-failure`), rows 10-23 (`settings-dirty-guard`, `guided-split`, `multi-ui-switch`, `window-move-resize-persist`, `popout-reopen`, `context-menu-mouse-keyboard`, `color-scheme-switch`, `legacy-alias` 14 cases, `root-redirect`/`uis-list`/`version-handshake`, `v23-cutover`, `keyboard-map`, `a11y`).
- Perf specs `webui/e2e/perf/{perf-first-paint,perf-stream-rerender,perf-scroll,perf-surface-open,perf-bundle}.spec.ts` + `vite.dev.config.ts` (P-2 dedicated dev-server profile).
- Helpers `webui/e2e/lib/{harness,visual,panels,readers,chat-flows,app-flows,visual-turns,visual-panels,visual-jobs,visual-editor,a11y}.ts` (one snapshot/restore path per data seam; `chat-flows.createScratchChat/deleteScratchChat` restore `tabs/rails` to prevent scratch-chat key leaks).
- `webui/playwright.config.ts`: `snapshotPathTemplate: "{testDir}/__screenshots__/{arg}{ext}"` (visual baselines at the sec. 8.1 path); no other runner change.

Parity sign table status (6.1): **NOT SIGNED** while any row keeps an expected-fail defect annotation or the flow-3 signed-model gap is unresolved.

| Surface / row | Spec status | Recorded defects / gaps |
|---|---|---|
| `party` | pass | user-row persona picker wired in slice 2 (`PUT /chats/{id}/party/0` preserves raw config); hard-load rail-key reconciliation fixed in slice 1; offline add/remove disable remains a recorded gap (O-2 follow-up) |
| `lore` | pass | failed-refresh stale marker over retained rows fixed in slice 2 (`The lore list is out of date`; initial error unchanged); offline attach disable remains a recorded gap (O-2 follow-up) |
| `queue` | pass | job-store transport signal (`online`/`error`/`loading`) + loading/error/offline cells + offline Stop reason fixed in slice 2; retry uses the one poller (`refreshActiveJobs`) |
| `notifications` | pass | loading/error/offline cells now rendered by P3B `JobFeed` from the same job transport signal (no second poller); 50-cap/groups/filters/clear pass; terminal image cards expose Regenerate through `jobs/job-regenerate.ts` (slice 3) |
| `media` | pass | missing/404 tile retry+remove (+ offline-disabled actions) fixed in slice 2 in `media-tile.tsx`; ready-tile open and inspector mutation boundaries preserved |
| `media-lightbox` | pass | lightbox has no `data-ui-*` hooks; asserted via ARIA role/image |
| `history` | pass | context-bar History opener fixed in slice 2; bulk virtualization pass (bulk fixture); states empty pass |
| `turn-detail` | pass | 6.4 "System" section wording superseded by P5.4a D-4a-8 (System rows/counts live in `context`); stale fixture pass |
| `context` | pass | context-bar Context opener added in slice 2; link to `chat-settings?tab=compression` passes |
| `starred` | pass | composer Starred control wired in slice 2 (`ChatPage` `onOpenStarred` -> `openSurface`); cap locked state via route data |
| `lorebook` | pass | restored-window dirty Escape fixed in slice 1; 1100x760 clamp/3 panes/chat type/one footer pass |
| `settings` (page host) | pass + accepted placeholder | `SurfaceNav` host-aware width fixed in slice 1; `defaults.tsx` `data-ui-page="defaults"` and non-admin `/settings/users` locked surface in place fixed in slice 2 (URL kept, no admin read); `settings` window/popout body stays accepted placeholder (6.5) |
| `chat-settings` (in `settings-dirty-guard`) | pass | UI-switch guard reachable via the shell global menu (`assertCanLeaveAll`) fixed in slice 2; 6 tabs/one action region/no immediate PATCH/guarded Escape/Pop out disabled reason pass; Save writes one PATCH per dirty channel (matches P5.5 D-5a-5) |
| `guided` (`guided-split`) | pass | fixed in slice 1: library page at `Z.librarySurface` below windows so the guided window receives pointer events; stale `focusedKey` cleared/notified on close/reopen; 1100/900/760 split + 759 stack pass (DOM-event path retained) |
| Legacy `?window=` (6.6) | pass (all 13 values + unknown) | fixed in slice 1: direct `/window/<kind>?chat=&turn=&tab=` derives the instance key and renders the surface without a pre-seeded row; URL normalization, `/library/lorebook`, ui-kit and unknown pass; direct-nav frame Close/Esc for an unregistered key remains a follow-up (ledger) |

Flow/spec defect ledger (owning-plan inputs; owning plan in parentheses):
- **Fixed in slice 1 (2026-12-14):** shell layout shrink-wrap/flex chain and shell class; hard-load rail-key reconciliation; `/window/<kind>` direct route seeding; popout single-instance host filtering and popout-document `onlyKey`; `POPOUT_CLOSED` popout-key -> instance-key restore; grammar-legal `windows/<kind>` geometry addressing (`scope=chat:<id>`/`ui`, turns `.turn.<n>`); window SurfaceMenu Shift+F10 focused-element anchor fallback; single-layer Esc (`ShortcutHelp` Modal `closeOnEscape={false}`, `overlay-stack` sole owner); `Ctrl/Cmd+K` editable allowlist; host-aware `SurfaceNav` width; guided library layering `Z.librarySurface=90` + stale `focusedKey` clear/notify; restored-window `assertCanLeave`/`TabRegistry.close`; rail seed excludes keys open as in-app windows; 36 expected-fail annotations un-annotated; 13 shell/size-preset baselines re-captured.
- **Fixed in slice 2 (2026-12-14):** global brand `GlobalMenu` + lazy `/uis` + `switchUi` non-UI query/hash retention and `assertCanLeaveAll` guard; shell context-bar History/Context openers; `ChatPage` `onOpenStarred`; party pinned user-row persona picker (shared `character-list.tsx`; config-preserving `PUT .../party/0`); lore failed-refresh stale marker retaining cached rows; media missing/404 tile retry/remove (offline-disabled); job-store ephemeral `transport` signal + shared `jobs/job-state.tsx` cells in `JobFeed`/`queue-panel` + `JobCard.cancelDisabledReason` + `refreshActiveJobs` retry seam + snapshot error clear; `defaults` `data-ui-page`; non-admin `/settings/users` in-place locked surface via `SettingsCollectionFrame`/`UsersLocked`; 8 expected-fail annotations un-annotated; 8 host visual baselines refreshed.
- **Fixed in slice 3 (2026-12-14):** `use-chat-sync.ts` non-boundary `turn_committed` turns invalidation (50 ms burst coalescing; `slot_complete` overlay-only; boundary sync-only) + composer Stop / Stop & Send invalidate turns+sync after cancel (`afterCancel` hook); server `turnoverlay.go` removes derived pending `main` slot for empty tails; `stream-turn.tsx` empty-tail `No reply yet` label with canonical 3.10 copy; `storage.TurnMeta.Edited`/`EditTurn` + `TailGroup` `MessageCard.edited`; success-only boundary-delete toast via `ChatToast`; `JobView.ImageID`/`JobView.image_id` + `jobs/job-regenerate.ts` threaded through job surfaces with chatId+imageId gate; server image runner suppresses `image_error` on cancel and reducer ignores late error/image frames against cancelled/done; 8 expected-fail annotations removed; 8 host visual baselines refreshed.
- Direct `/window/<kind>` route renders its surface through `onlyKey` without a `windows/registry` record, so frame Close/Esc for such an unregistered direct-nav key is a no-op (`manager.close` early-returns) (P1/P2 window route follow-up).
- Logout (close path 13) bypasses the leave guard: `settings/pages/profile.tsx` `signOut` posts `/auth/logout` then `location.assign("/")` without `assertCanLeaveAll`/`requestLeaveAll`; popout transport paths 9/10 (`handlePopoutUserClose`/`handlePopoutCloseRequest`) remain unthreaded into the popout registry (P4A/P1 leave-guard follow-ups).
- Party offline add/remove disable and lore offline attach disable are not wired yet (P5 O-2 follow-up; the job-store transport signal and `useTransportUp` now exist).
- Chat flow 3: no production path mints a second swipe candidate for reply slots (test-only `SeedSwipeCandidatesForTest`); signed R1 reachability consequence (`chat-turn-server.md` S5: destructive-only regeneration + memory-only candidates; only kept predecessors or seeded buffer), not a slice-3 code defect; `chat-variants` (`~L77`) stays expected-fail until an explicit model amendment adds non-destructive candidate creation (P3A/P3B).
- A11y: shell/drawer composer `#composer` role combobox `aria-allowed-attr` critical; token-meter `span[aria-label]` and skeleton `div[aria-label]` prohibited labels; Mantine Drawer close button unnamed critical; party avatar/presence/Add member contrast; history Live badge contrast (P2/P5/P3B styling & a11y).
- P-1/9.2: native `app-ready`/`chat-ready` `performance.mark` absent (O-7); spec injects an observer marking the existing DOM ready boundaries (`#root[data-ui-ready]`, chat-stream ready + first row) and keeps an expected-fail native-mark contract test (P1/P3A).
- P-2: DEV stream profiler shows sealed turn components commit 137-289 times during a 60-chunk stream (expected 0); live key records >=1; production `__uiPerf` absence passes (P3A stream memoization).
- P-3: slice 1 restored `#chat-stream` scroll range (clientHeight 528 / scrollHeight 26955 / range 14579 px), but the 1000-turn scroll sweep still emits 20 long tasks of 53-74 ms and 13 rAF gaps > 50 ms on the host runner; `perf-scroll.spec.ts` keeps an expected-fail annotation with the updated reason (P3A scroll render cost).
- P-4: lorebook p95 350.1 ms, media p95 333.2 ms exceed 250 ms (lazy surface body Suspense/fallback paints ~290-300 ms after click); settings p95 27.6 ms passes but has no `data-ui-ready` boundary/opener (P2 lazy loading / P4A/P5).
- Visual capture deviation: Docker/pinned `e2e/IMAGE` unavailable in this environment; 97 baselines captured on host Chromium 1.66 / Windows `Segoe UI`; slice 2 re-captured 8 host baselines (`dark/light/contrast panel rows`, `dark/light panel stale`, `dark/light editor locked`, `dark panel error`; shell/size-preset matched unchanged); slice 3 re-captured 8 host baselines (`dark/light job done/failed/cancelled`, `dark/light turn broken-pipeline`) after the job card Regenerate action and empty-tail rendering changes; CI must re-capture on the pinned image before visual gating (`C-3` capture rule remains unmet until then).

Recorded test/harness deviations: fixture-scoped specs gate with `skipUnlessFixture(...)` (CI needs explicit fixture runs: `base`, `states` for `@visual`/state specs, `bulk` for P-3/history scale, `cutover` for v23); surfaces without a production opener are mounted through the persisted `windows/registry` row (restored per test); mock provider has no text `[fail]`/pause gate, so flows use connection path queries / unreachable paths on scratch chats; `v23-cutover.spec.ts` is annotated `PHASE 3 GATE` under the `cutover` fixture. Playwright restarts a failed worker with a new unique `workerIndex`; `e2e/fixtures/index.ts` now keys its port/data dir by the stable `workerInfo.parallelIndex` slot so a failure cannot cascade into fixture setup failures (harness fix after slice 1); `playwright.config.ts` keeps `webServer.stdout` ignored unless `E2E_SERVER_LOG=1` and uses a concise local reporter, per the `AGENTS.md` Verification & E2E hard rules.

**Reconciliation order before Phase 3 (next sessions).** Do not start Phase 3 while the defect ledger above stands; clear it and sign the 6.1 parity table first.
1. **P2/P1 shell + window layer** (`ui-foundation.md`, `ui-host.md`, `ui-remaining-surfaces.md`): fix the AppShell root width/flex so the shell fills the viewport and resolves its real class; reconcile `tabs/rails` keys on hard load; seed `/window/<kind>` from the route; fix popout single-instance and `POPOUT_CLOSED` key alignment; make `windows/<surfaceKey>` keys legal in the ui-state grammar; fix the SurfaceMenu anchor, double-layer Esc, `Ctrl+K` editable allowlist, guided z-order + stale `focusedKey`, and restored-window dirty guard; fix `SurfaceNav` width/host. Rebuild `webui/react`, un-annotate matching `test.fail` assertions, and re-capture the 13 shell/size-preset baselines. **Status (2026-12-14): LANDED** -- see the slice 1 status above; only the direct-nav frame-close follow-up remains in the ledger.
2. **P5/P3B/P4A entry points + states** (`ui-remaining-surfaces.md`, `ui-composer-jobs.md`, `ui-editor-shell.md`): global UI switch menu + `switchUi` query/hash retention; shell context-bar History opener; composer Starred opener; context-inspector opener; party persona picker; lore stale marker; media 404 retry/remove; job-store offline/error signal (queue/notifications/party/lore states); `settings/pages/defaults.tsx` `data-ui-page`; non-admin users locked surface; chat-settings guard wiring. **Status (2026-12-14): LANDED** -- see the slice 2 status above; remaining follow-ups: logout/popout leave-guard wiring and party/lore offline disable.
3. **P3A/P3B chat flows** (`ui-chat-stream.md`, `ui-composer-jobs.md`): composer Stop invalidation; regenerate completion invalidation; reply-slot swipe candidates; `Edited` badge; boundary-delete toast; broken-pipeline projection + copy; live job `Regenerate` wiring; image-cancel `image_error` ordering. **Status (2026-12-14): LANDED except flow 3** -- see the slice 3 status above; reply-slot second candidate remains the signed R1 reachability consequence (no production path without a model amendment; `chat-variants` stays expected-fail).
4. **Perf + a11y** (`ui-foundation.md`, `ui-chat-stream.md`, `ui-styling.md`, `ui-remaining-surfaces.md`): P-2 sealed-turn re-render isolation; P-4 lazy surface Suspense/fallback latency <=250 ms; native `app-ready`/`chat-ready` marks + settings ready boundary; fix the axe ARIA/contrast findings (composer textarea/token meter/skeleton, Drawer close name, party/history badges, 320px reflow follows the shell fix).
5. **Baseline + sign-off**: on the pinned `e2e/IMAGE` image (Docker/CI) re-capture all 97 baselines (slice 1 refreshed 13 shell/preset, slice 2 refreshed 8 state baselines, slice 3 refreshed 8 job/turn baselines on host Chromium), remove each `test.fail` annotation only when its defect is fixed (flow 3 remains pending an explicit model decision), run full `base` + fixture matrix (`states`, `bulk`, `cutover`), complete the 6.1 parity sign table, then start Phase 3 (`sec. 11.2` S3-S10 + v23).

### Phase 3 -- Cutover unit

**Files:** S3-S10 of 11.2, plus `server/src/storage/uistate_cutover_test.go`.

**Invariants:** one commit; `scripts/check.ps1` green on it; v23 conflict path skips without poisoning the tx; legacy config domains removed in the same change; no shipped non-`default` UI folder.

**Exit:** `npm run e2e` green against `/default/` (`UI_BASE=/default/`); `legacy-alias.spec.ts` and `v23-cutover.spec.ts` green; the 13.4 drill recorded on a data copy.

### Phase 4 -- Docs, version, release, reference handoff

**Files:** section 16, `docs/plans/PLAN.md`, release note.

**Exit:** `go run ./cmd/docsgen -root .. -check` green; `scripts/check.ps1` green; tag created; S15 recorded; S16 open with the 14.3 instruction set.

---

## 19. Cutover state matrix

| State | Expected | Detection |
|---|---|---|
| New build, profile at v22 or earlier | v23 runs after v21/v22 on first open: rows relabelled, legacy keys deleted, version 23 | `TestUICutoverRetiresLegacyConfig`; `v23-cutover.spec.ts` |
| New build, profile already at v23 | no migration; rows untouched | log shows no migration line |
| Old build, profile at v23 | refuses to open (schema newer) -- expected loud failure | startup error naming the version |
| Older build, profile at v22 or earlier | opens normally; Lit is a source reference only | local `classic-dev` comparison against a pre-cutover copy |
| `/classic-dev/` requested | 404 by design; no folder ships | `curl.exe -sI /classic-dev/`; `Test-Path builds/<t>/webui/classic-dev` |
| `PATCH /user` with `ui` after v23 | rejected (domain removed) | `user_test.go` |
| docsgen without the React root | `-check` fails on the UI catalog | CI |
| Fixture with `default` + `classic` + `react` populated | step 1 skips, step 3 applies | `TestUICutoverPreviewConflictSkips` |
| Kitchen sink in production bundle | `kitchen-sink` string present | C-10 check |

---

## 20. Risks

| Risk | Mitigation |
|---|---|
| Someone assumes a rollback exists | Section 13 and the release note state it plainly: recovery is a rebuild |
| A dev profile's theme/layout disappears at v23 | Expected and stated; the defaults are the new UI's own, and no use history exists to preserve |
| `app-classic` rots and is excluded from CI | Intentional: a source reference, excluded from the default build; C-9/C-13 record the optional local `classic-dev` comparison and the exclusion, and 14.3 deletes it on confirmation, so the rot window is bounded by acceptance rather than neglect |
| A combined release (new UI + turn model + store) cannot be bisected by layer when something breaks | failures localize by test family, not by build: the P3A/P3B/P4/P5 suites and the parity sign table name the owning seam for each red test |
| Parity signs per surface but a cross-surface regression slips through | 6.2 re-asserts the upstream gate tests in the cutover run; 6.7 lists the negative detections |
| "Parity" is used to defend a defect from the current UI | 6.1 rule: the audit in design spec 0.2 defines what must not be reproduced |
| Visual baselines churn on every image update | one pinned image + digest file; reduced motion; diff ratio 0.002; updates only in a dedicated reviewed commit |
| Playwright adds a heavy CI cost | chromium-only for gating, 4 workers elsewhere, `@visual`/`@perf` serial |
| v23 destroys a preview-build profile's `default` rows | step 1 skips on conflict; step 3 overwrites only `react -> default`; `TestUICutoverPreviewConflictSkips` |
| docsgen silently unindexes React | `ui-components.md` row count asserted against the P5 registry; `-check` plus a content test |
| Rename commit lands with a broken `-check` | S3/S7 are inseparable; S12 runs the full slate before the tag |
| `install.sh` `templates/` drift masks a packaging failure | separate packaging fix before S13, or the tag explicitly excludes Linux packaging; never silently ship a broken installer |
| Fixture drift makes baselines meaningless | fixtures are version-stamped backups + `FIXTURE_SHA256`; `e2e:fixtures --check` in CI |

---

## 21. Amendment requests

| ID | To | Issue | Request |
|---|---|---|---|
| A-1 | P2, P3A, P3B, P4A, P4B, P5 | Tests need stable selectors; Mantine class names change between minor versions | Every surface root carries `data-ui-surface="<id>"`, every state block `data-ui-state="<state>"`, every ready boundary `data-ui-ready="surface"`; add to each plan's invariant list |
| A-2 | P2 | sec. 5.1 promises a "per-UI bundle budget set in P2"; no number exists, and no later plan supplies one (verified across `docs/plans/*.md`) | Adopt P6's P-5 caps (380/250/900 KB gzip; 45 MB package) as the budget of record, recorded in P2 rather than only here |
| A-3 | P2 (U-7) | Kitchen sink is "P6 deletes it before cutover" | Confirmed: C-10 removes it from the production router in S4; the DEV route remains in `npm run dev` |
| A-4 | P1 | `/uis` and `-ui-default` must be testable without a second shipped folder | `/uis` lists served folders only (`default` in a release); the harness mounts a synthetic metadata-less theme to prove direct access; `-ui-default` remains but has no fallback target |
| A-5 | P1 / store | v23 and any future rename need a CI/verification path to `Relabel` without an HTTP route | `dbtool` gains `-relabel-ui-state -from -to [-overwrite]` and `-verify-ui-state -expect-ui-ids`; store sec. 9's "no relabel route" is unchanged |
| A-6 | P3A | **RESOLVED:** `ui-chat-stream.md` reads APPROVED, and the sec. 9 Phase B exit list is the executable gate; no re-review | Applied in the plan set; no status change remains |
| A-7 | P5 | sec. 6 `settings` row says P4A owns content, but the debug/about mapping is P5's | Confirm `settings` kind renders `?tab=debug` and `?tab=about` from the P4A tab map; P6's 6.6 tests both |
| A-8 | store | v23 must be able to skip a step-1 conflict inside one transaction | State in sec. 16.3 that `ErrRelabelConflict` is raised before mutation so the tx stays usable |
| A-9 | docsgen owner | The React tree replaces the Lit tree as the only documented frontend | Retarget all five frontend readers in `cmd/docsgen` (catalog, tests, markers, routes, curated) at `webui/app/src`; keep the hard-fail when the root is missing; ignore `webui/app-classic` |
| A-10 | store | sec. 15 defines a one-time client migration from `user.config.ui`/`layout`, and sec. 16.3 defers that deletion to P6 | Retire the migration and the `prefs/migration` row: P6 deletes the keys server-side in v23 (C-7), so no browser-side copy exists to read them |

---

## 22. Review gate

Approved in review with the pre-1.0 recovery correction. The following hold:

- **Parity:** per-surface sign table for all 13 surfaces + 4 mapped non-surfaces; the 15 cross-surface invariants are asserted in the cutover run; the negative list in 6.7 is a gate; parity is not bug-for-bug equivalence with the current UI.
- **Cutover content:** the signed D-169 flow ships with the new UI; there is no new-UI-on-old-contract combination, and no UI-only reskin qualifies. Lit is a bounded source reference deleted on owner confirmation (14.3).
- **E2E:** React-only Playwright, digest-pinned image, committed backup fixtures, per-worker data/server, one `UI_BASE` switch with trailing slashes, blocking CI job (D-010); no Lit parity suite and no Lit CDP gate.
- **Visual:** bounded 97-baseline matrix (13 turn states), one image, reduced motion, reviewed-update rule.
- **Performance:** P-1..P-5 have absolute numbers and a named measurement; P-2 runs in the dedicated dev-server job; P2's unset budget is adopted here (A-2).
- **Sequence:** one commit, one tag; S1-S16 ordered; v23 relabels and retires the legacy domains in the same change; v23 is the last migration.
- **Recovery:** no rollback contract; a v23 profile refuses an older build (expected); rebuild is the documented path; Lit is a source reference, not a fallback.
- **`user.config`:** deleted in v23 with `ConfigDomains` and the `resetSpace` keep-list (C-7, F-3, A-10).
- **docsgen:** React-only, hard-fail preserved, archive ignored, route/test/marker/curated roots retargeted; the `TODO(D-167/P6)` marker is removed in S7.
- **Docs:** the 15-file list with one umbrella verify.
- **Packaging:** one UI folder, no root `index.html`, one Linux installer that succeeds or an explicit Linux exclusion, `VERSION` equals tag and `-version`.

**Next session:** Phase 1 starts only after the upstream plans are locked and the P1/store implementation gate is signed. The reference-tree retirement item (14.3) is opened by S16 and closes on owner confirmation that the new UI is good, not on a date.
