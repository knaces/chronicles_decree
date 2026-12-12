# UI refactor multi-session planning arrangement (D-167)

**Status:** APPROVED (2026-12-11). Implementation is authorized phase by phase per [ui-integration-lock.md](ui-integration-lock.md) and the hard gate in [ui-cutover.md](ui-cutover.md) section 2. This page is the global index for the UI rebuild. It tells you which part of the design is planned in which session, what that session produces, what it must decide, and what it must not touch. The design contract is [ui-design-spec.md](ui-design-spec.md); the problem statements are D-166, D-169, and D-170.

**Rule:** one session plans one seam and produces one topic plan. A session stops for sign-off before code. Implementation phases are authorized separately; a planning session never edits source. Do not re-plan another session's seam, and do not ask a session to "finish the UI".

---

## 1. Why the work is split this way

- The rebuild crosses independent seams: host/routing/storage, design system/shell, chat flow, editors/settings, remaining surfaces, cutover. Each has its own contracts and failure modes.
- Planning all seams in one pass produces a long spec with unresolved cross-dependencies and no clear place to start. The previous pass did exactly that.
- Each session reads only its slice of the design spec, inspects the matching code, and returns a plan with exact file targets, invariants, phases, tests, and open questions.
- Chat is the highest-risk seam because it depends on the D-169 flow table. It is planned after the shell foundation but before the editor family.
- Editors/settings and chat can proceed in parallel after the shell foundation because they share primitives but not turn state.

## 2. Session map

| Session | Seam | Produces | Depends on | Can run in parallel with | Exit gate |
|---|---|---|---|---|---|
| P0 | Design contract lock | this arrangement + approved decisions | reviewer | none | reviewer says "lock" |
| P1 | UI host, routing, popout (store contract in [ui-state-store.md](ui-state-store.md)) | `ui-host.md` | P0 | none (P2 needs its storage/theme boot contract) | host/state contract approved |
| P2 | Design system + shell foundation | `ui-foundation.md` | P1 | none | shell/primitive inventory approved |
| P3A | Turn projection + stream + scroll | `ui-chat-stream.md` | P2, D-169 flow table | P4A | user message never in live tail; one scroll; state matrix |
| P3B | Composer + turn actions + jobs/notifications | `ui-composer-jobs.md` | P3A, P2 | P4B | no lost draft; no duplicate job state; T0 actions never overflow |
| P4A | Editor shell + dirty state + settings IA | `ui-editor-shell.md` | P2, D-166, D-170 | P3A | one action bar; dirty guard on every close path |
| P4B | Collections + guided split + libraries | `ui-collections-guided.md` | P4A, P2 | P3B | 500+ rows usable; input/output visible together |
| P5 | Remaining surfaces, windows, responsive, a11y | `ui-remaining-surfaces.md` | P2, P3/P4 surfaces | none | every surface and window kind covered |
| P6 | Parity, E2E, cutover, docs | `ui-cutover.md` | all plans | none | parity signed; cutover verified |

**Session size:** P1, P4A, P4B, P5, P6 are single-session plans. P2 is large but cohesive. P3A and P3B are split because the turn model and the composer/job surfaces have different failure modes and can be reviewed separately.

## 3. Rules for every planning session

1. Read only the listed design-spec sections and inspect only the listed files. Do not re-read the whole repo.
2. Produce exactly one `docs/plans/<name>.md` (or the named file in the brief). No TSX/CSS, no source edits, no migrations.
3. The plan must contain: goal, non-goals, reused primitives/libraries, base-layer changes, thin specializations, phases, exact target files/symbols, state coverage, verification commands, risks, open questions.
4. Stop at the gate. If a blocking ambiguity appears, present 2-3 options with a recommendation; do not guess.
5. Do not re-plan another session's seam. If a cross-seam dependency appears, record it as a dependency and stop.
6. Every phase must be independently verifiable. The shipped Lit UI stays working until the D-169 server changes land; after that Lit is a source reference only. The only Lit build is the optional local `build:classic` -> gitignored `classic-dev/` for visual/behavior comparison against a pre-cutover data copy. It is not served, tested, packaged, or promised runnable; CI never builds it (I-42).
7. Every visual/interaction decision must trace to a section of the design spec. If the spec is wrong, propose an amendment; do not silently diverge.
8. No new custom component unless it appears in the design spec's must-build list or the plan justifies it with a named gap.

## 4. Session briefs

Each brief is self-contained. The "start prompt" can be pasted into a fresh session.

### P0 - Design contract lock

- **Purpose:** approve the design spec and note that remaining specifics are session-owned.
- **Read:** [ui-design-spec.md](ui-design-spec.md) sections 0, 1, 2, 3, 4, 5, 7; the wireframe; D-166, D-169, D-170.
- **Produce:** no new file; record the approved decisions in the design spec's section 7.
- **Must decide:** no pre-blocking decisions. Confirm the locked items and let P1/P2/P4A settle their own defaults.
- **Non-goals:** no host plan, no foundation plan, no chat plan.
- **Gate:** reviewer says "lock"; the design spec is the reference and no session is waiting on a bullet decision.

**Start prompt**

```text
Read docs/plans/ui-design-spec.md sections 0, 1, 2, 3, 4, 5, 7 and docs/plans/ui-refactor-roadmap.md.
This is P0: review-only. Do not write code or new plans.
Confirm the locked items and note that the remaining specifics are settled in P1/P2/P4A.
Stop when the spec is ready to lock.
```

### P1 - UI host, routing, popout (state store via ui-state-store.md)

- **Purpose:** define how a UI folder boots, routes, stores its own state, switches, and pops content into a browser window without the server knowing UI routes.
- **Read:** design spec 0.3, 0.5, 4.5, 5.6, 7; D-167; current static serving audit.
- **Inspect:** `server/src/httpapi/dispatch.go` static fallback, `server/src/httpapi/httpapi.go` route families, `server/src/main.go` static root, `webui/index.html`, `webui/vite.config.ts`, `webui/app/src/router.ts`, `state/windowing.ts`, `state/sync.ts`, `components/app-shell.ts` window-open path.
- **Produce:** `docs/plans/ui-host.md`.
- **Must decide/specify:**
  - Server delivery: generic static mapping from `/<theme>/<path>` to a file; no per-file or per-route registration. `/` redirects to the default/selected top folder; switch = full page load.
  - Theme routing: each theme owns its router. Current theme starts with query/hash; path/history routing is allowed if P1 chooses. For path-routing themes, allow one generic `index.html` fallback for HTML navigation; unknown assets 404.
  - Optional discovery only: a root list or directory listing for the switcher. Direct access must work without metadata; preserve `?chat=` across a switch and warn on dirty state.
  - **Per-profile, per-UI generic UX state store:** owned by [ui-state-store.md](ui-state-store.md) (row address, catalog, per-row revisions and merge patches, three caps, client stores, migration). P1 consumes that contract; it does not own or re-specify it.
  - **Position flexibility and popout:** in-app windows keep position/size per surface; "Pop out" opens a browser window with the same tab/content, independent screen position, single instance per tab/kind, focus return, dirty guard, BroadcastChannel sync; popout does not block the main view.
  - Folder naming/cutover: build folder `react/`, source folder `app-react/`; at cutover the React build takes the `default` ui id and the Lit bundle's ui id relabels `default -> classic` while its source folder stays `webui/app-classic`. Only the `default/` build ships.
  - Optional version handshake: if `ui.json` exists, compare `apiVersion` vs the server build; show a blocking banner on mismatch; skip otherwise.
- **Non-goals:** no component/theme implementation, no chat behavior, no settings IA.
- **Gate:** host/state/routing/popout contract approved; no open question about where per-UI state lives.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P1 and docs/plans/ui-design-spec.md sections 0.3, 0.5, 4.5, 5.6, 7.
Inspect server static serving, webui/index.html, webui/vite.config.ts, router.ts, windowing.ts, sync.ts, and the app-shell window-open path.
Produce docs/plans/ui-host.md only. No code.
Specify generic server delivery, the theme's router choice, optional theme discovery, per-profile per-UI UX state storage, popout browser windows, optional version handshake, and cutover naming.
Stop for review.
```

### P2 - Design system and shell foundation

- **Purpose:** define the shared primitives every screen uses: theme/color scheme, shell, splitter rails, tabs, overflow, windows, context menus, live border, state kit, dialogs, command palette, job dock shell.
- **Read:** design spec 0.1, 0.4, 0.5, 0.6, 1, 2.1-2.2, 5.1, 5.2; P1 host plan.
- **Inspect:** `webui/app/src/components/ui/styles.ts`, `state/ui.ts`, `components/chat/chat-workspace.ts`, the Mantine 9.9.1 docs for AppShell, Splitter, Tabs, OverflowList, Menu/ContextMenu, EmptyState, Toolbar, Notifications; the extension docs for `@gfazioli/mantine-window`, `mantine-contextmenu`, `@gfazioli/mantine-border-animate`, `@mantine/lightbox`.
- **Produce:** `docs/plans/ui-foundation.md`.
- **Must decide/specify:**
  - `ThemeAdapter`: `theme/active` config -> Mantine theme + `cssVariablesResolver` + `--ui-*` aliases; CSS layer order; custom CSS storage/allowlist/safe mode; `useMantineColorScheme`; light/dark/contrast with per-scheme palettes and named variants.
  - Theme size presets: Compact/Comfortable/Spacious are theme-level presets using Mantine component `size` + the existing scale; do not add a separate `ui.density` field.
  - Shell: main bar, context bar, Splitter rails with px bounds and 56px icon collapse, center 560 guard, responsive ladder, persisted layout via P1 state.
  - Tab registry: single instance, lazy mount, keep-alive, move left/right, open window/page, dirty guard.
  - `OverflowToolbar` required group + overflow in array order; native `Menu.ContextMenu` provider and item registry (`mantine-contextmenu` only for shared imperative menus).
  - Window manager: `@gfazioli/mantine-window` as primary (title bar, 8 handles, vw/vh/%, responsive, drag bounds, keepInBounds, persistence, `Window.Group`); core `FloatingWindow` as zero-dependency fallback; tab identity, dock/undock, host transfer, popout, per-window geometry to UI state.
  - `BorderAnimate` for live/pending tail only; `variant="draw"` progress by pipeline step or `beam`/`pulse`; `respectReducedMotion`; stop on finalize; never on historical turns.
  - State kit (`EmptyStateBlock`, `ErrorBlock`, `SkeletonBlock`), dialog family, `Spotlight`, `JobDock` shell, kitchen sink.
- **Non-goals:** no chat turn logic, no editor IA, no guided split.
- **Gate:** a reviewer can build the shell and primitives from the plan without inventing a component, token, or z-index.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P2 and docs/plans/ui-design-spec.md sections 0.1, 0.4, 0.5, 0.6, 1, 2.1-2.2, 5.1, 5.2, plus docs/plans/ui-host.md.
Inspect webui/app/src/components/ui/styles.ts, state/ui.ts, chat-workspace.ts, and the Mantine 9.9.1 docs for AppShell, Splitter, Tabs, OverflowList, Menu, EmptyState, Toolbar, Notifications.
Also verify @gfazioli/mantine-window, mantine-contextmenu, @gfazioli/mantine-border-animate, and @mantine/lightbox.
Produce docs/plans/ui-foundation.md only. No code.
Specify theme/color scheme, shell, rails, tabs, overflow, context menus, windows, live border, state kit, dialogs, job dock shell, and the kitchen sink.
Stop for review.
```

### P3A - Turn projection, stream, and scroll

- **Purpose:** make the chat stream match the locked turn lifecycle and read as one document.
- **Read:** design spec 3.1-3.5, 4.1, 5.6; D-169; the reporter's Turn Lifecycle, Tail Overlay & Finalization Architecture; P2 foundation.
- **Inspect:** `webui/app/src/components/chat/chat-history.ts`, `current-turn-panel.ts`, `current-turn-slot.ts`, `turn-view.ts`, `chat-history-rows.ts`, `state/chat-sync.ts`, `state/reply-runtime.ts`, `components/ui/ui-virtual-scroller.ts`.
- **Produce:** `docs/plans/ui-chat-stream.md`.
- **Must decide/specify:**
  - UI projection of `history` boundary, sealed tail group, `current_turn` live tail, slots 2a/2b/2c, swipes/variants, greeting, failed/broken pipeline, and stop-is-complete (D-169 M-18).
  - One scroll container; pin threshold; auto-scroll only when pinned; jump-to-latest; send always pins; no nested turn/media/reasoning scroll.
  - Virtualization boundary: sealed history above 60, live tail unvirtualized; scroll-to-turn; anchor preservation.
  - Turn card anatomy, badges, action tiers, group regeneration cascade copy.
  - State matrix and exact tests named after D-169 flows.
- **Non-goals:** no composer, no job dock, no editor shell.
- **Gate:** the user message is never rendered inside the live tail; one scroll; every state in the matrix is reachable and testable; D-169 flow table signed.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P3A, docs/plans/ui-design-spec.md sections 3.1-3.5 and 4.1, docs/plans/chat-turn-flow-position.md, the reporter's Turn Lifecycle/Tail Overlay/Finalization architecture, and docs/plans/ui-foundation.md.
Inspect chat-history.ts, current-turn-panel.ts, current-turn-slot.ts, turn-view.ts, chat-history-rows.ts, chat-sync.ts, reply-runtime.ts, ui-virtual-scroller.ts.
Do not write code until the D-169 per-flow step table is signed off.
Produce docs/plans/ui-chat-stream.md only.
Specify the boundary/tail/live-tail projection, slots, variants, failed/broken states, stop-is-complete, one-scroll controller, virtualization, jump-to-latest, and tests named after flows.
Stop for review.
```

### P3B - Composer, turn actions, jobs, notifications

- **Purpose:** make the composer and long-running job surfaces usable without losing input or hiding T0 actions.
- **Read:** design spec 2.5-2.6, 3.7, 4.2, 4.8; P3A plan.
- **Inspect:** `webui/app/src/components/chat/prompt-bar.ts`, `generation-queue.ts`, `activity-panel.ts`, `last-reply-views.ts`, `state/composer.ts`, `state/jobs.ts`, `state/reply-runtime.ts`, `state/generation-control.ts`.
- **Produce:** `docs/plans/ui-composer-jobs.md`.
- **Must decide/specify:**
  - Composer grouping; draft per chat; token meter; connection picker; quick actions/slash; send/stop states; IME; error recovery.
  - Turn action tiers and cascade menus; party member regenerate; current-turn actions.
  - One job store; right-rail feed; bottom-right dock; focused-window terminal toasts; thumbnails; badges; filters; stop/open/regenerate (image)/dismiss; presentation-only `failed`/`paused`.
  - Draft persistence, failure preservation, offline behavior.
- **Non-goals:** no turn projection changes (consume P3A), no notification storage redesign.
- **Gate:** no lost draft; no duplicate job state; T0 actions never overflow at 320/480/640.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P3B, docs/plans/ui-design-spec.md sections 2.5, 2.6, 3.7, 4.2, 4.8, and docs/plans/ui-chat-stream.md.
Inspect prompt-bar.ts, generation-queue.ts, activity-panel.ts, last-reply-views.ts, composer.ts, jobs.ts, reply-runtime.ts, generation-control.ts.
Produce docs/plans/ui-composer-jobs.md only. No code.
Specify composer grouping, draft/token/connection/quick actions, send/stop, action tiers, job store, rail feed, dock, toasts, thumbnails, and error recovery.
Stop for review.
```

### P4A - Editor shell, dirty state, settings IA

- **Purpose:** replace the bespoke settings/editor pages with one shell, one action region, one save model, and a real dirty guard.
- **Read:** design spec 1.8, 2.8, 2.9, 3.8, 4.7, 5.2; D-166; D-170; P2 foundation.
- **Inspect:** `webui/app/src/components/settings/*`, `components/library/*`, `connection-editor-views.ts`, `settings-profile.ts`, `settings-appearance.ts`, `guided-wizard.ts`.
- **Produce:** `docs/plans/ui-editor-shell.md`.
- **Must decide/specify:**
  - Editor shell anatomy (header/tabs/body/footer), page/window/dialog surface transfer, one action region, destructive separation.
  - Dirty baseline with `@mantine/form` or `DraftController`; Save/Discard/Stay; `beforeunload`; route/tab/window/UI-switch guards.
  - Explicit save everywhere; live layout autosave only, theme preview commits on Save; conflict handling.
  - D-170 settings tab map; merged tabs have one model; per-tab content bounds.
  - Collection shell (icon rail/list/detail) and compact list->detail.
- **Non-goals:** no collection-specific editors (P4B), no chat settings behavior.
- **Gate:** no duplicate action bars; every close path guarded; one save model per family; settings IA matches D-170.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P4A, docs/plans/ui-design-spec.md sections 1.8, 2.8, 2.9, 3.8, 4.7, 5.2, docs/plans/ui-layout-save-state.md, docs/plans/settings-ia-reorg.md, and docs/plans/ui-foundation.md.
Inspect the settings, library, connection editor, profile, appearance, and guided wizard files.
Produce docs/plans/ui-editor-shell.md only. No code.
Specify the one-shell anatomy, dirty baseline/guard, save model, conflict handling, settings IA, and collection shell.
Stop for review.
```

### P4B - Collections, libraries, and guided split

- **Purpose:** apply the editor shell to every collection and rebuild guided creation as a true split view.
- **Read:** design spec 2.9, 3.8, 5.2; P4A plan; guided audit.
- **Inspect:** `settings-connections.ts`, `connection-editor-views.ts`, `chat-lorebook.ts`, `lorebook-entry-editor.ts`, `settings-quick-replies.ts`, `regex-rules-editor.ts`, `guided-wizard.ts`, `guided-step-base.ts`, `guided-drafts.ts`, `universe-library.ts`, `character-library.ts`.
- **Produce:** `docs/plans/ui-collections-guided.md`.
- **Must decide/specify:**
  - Connections: grouped list, search/filter, cache groups, detail editor, footer.
  - Lorebook: 3-pane, library/entry editor, no always-expanded entry.
  - Quick replies and regex: virtualized list + one detail editor; 500+ rows.
  - Promptbook/universe/character libraries use the same shell.
  - Guided: inputs left, output right, always visible; per-request status; accept; no overlap; compact stack switch.
- **Non-goals:** no shell redesign (consume P4A), no new wizard engine.
- **Gate:** 500+ rows usable; guided input/output visible together; no always-expanded per-entry forms.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P4B, docs/plans/ui-design-spec.md sections 2.9, 3.8, 5.2, and docs/plans/ui-editor-shell.md.
Inspect connections, lorebook, quick replies, regex, guided wizard/step/drafts, universe library, and character library.
Produce docs/plans/ui-collections-guided.md only. No code.
Specify the collection workspaces, scalable editors, library consistency, and the guided split view.
Stop for review.
```

### P5 - Remaining surfaces, windows, responsive, accessibility

- **Purpose:** cover every surface not handled by chat, editors, collections, or guided, and close the responsive/a11y gaps.
- **Read:** design spec 1, 3.6, 4.5, 4.9, 5.6, 5.7; P2 shell; P3/P4 surfaces.
- **Inspect:** `router.ts` window kinds, `app-shell-windows.ts`, `party-manager.ts`, `media-rail.ts`, `chat-history.ts` browser mode, `turn-detail.ts`, `context` panel, `chat-starred`, `debug-screen.ts`, `settings-about.ts`.
- **Produce:** `docs/plans/ui-remaining-surfaces.md`.
- **Must decide/specify:** party, lore/notes, media, history browser, turn details, context, starred, debug, all `?window=` kinds; default sizes; empty/loading/error; responsive compact mode; a11y pass; no missing surface.
- **Non-goals:** no re-planning chat/editor behavior.
- **Gate:** every surface and window kind has a host, size, state coverage, and single-instance rule; viewport matrix passes.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P5, docs/plans/ui-design-spec.md sections 1, 3.6, 4.5, 4.9, 5.6, 5.7, and the P2/P3/P4 plans.
Inspect the remaining window kinds, party, media, history browser, turn detail, context, starred, debug, and about surfaces.
Produce docs/plans/ui-remaining-surfaces.md only. No code.
Cover every surface, window size, state, responsive behavior, and accessibility check.
Stop for review.
```

### P6 - Parity, E2E, cutover, docs

- **Purpose:** prove parity, switch the default UI, and retire Lit from the runtime. The cutover is one-way.
- **Read:** all UI plans, design spec 5.7, D-010, packaging/static serving docs, and [ui-integration-lock.md](ui-integration-lock.md) I-32..I-48.
- **Produce:** `docs/plans/ui-cutover.md`.
- **Must decide/specify:**
  - **Gate authority:** P6 section 2 of [ui-cutover.md](ui-cutover.md) is the hard gate. Phase 1 implementation starts only after the upstream plans are locked and the P1/store implementation gate is signed.
  - **D-169 server prerequisites (hard):** S1 ships with P3A B1; S2/S3 ship with P3A B2 and P3B; S4 and S5 land before cutover. There is no UI cutover without the server refactor.
  - **Parity** checklist per surface: P5 6 (table), 7 (legacy `?window=` retirement), 10 (viewport matrix), 12 (state matrix), 14, 16; P3A/P3B/P4A/P4B gates already signed.
  - **E2E** is React-only on the P2 Playwright harness (`webServer`, per-worker fixture data/server, `data-ui-*` hooks); **visual baseline** capture/compare; **performance budgets** P-5 (380 KB shell / 250 KB per lazy surface / 900 KB initial gzip; 45 MB package) with P-2 in the dev-server job, not the production-build job. Lit CDP smoke never gates; no Lit parity suite.
  - **Cutover sequence and its atomic unit:** the React build is copied to `default/`; the Lit bundle's **ui id** relabels `default -> classic` (its source folder stays `webui/app-classic`, retained as reference); profile **v23** applies that relabel plus `user.config.ui`/`user.config.layout` deletion; `/` 302 verification; packaging contents; which of these ship in one commit. Order is fixed by [ui-state-store.md](ui-state-store.md) 16.3: relabel ui id `default -> classic` first, then `react -> default` together with the build copy; v23 only runs after the renamed build ships. P1 owns the root `index.html` deletion; P6 verifies it.
  - **Store acceptance at cutover:** a profile fixture with rows under both `react` and `default` (an operator preview build) proves the collision rule.
  - **One-way:** no rollback contract, no downgrade path, no Lit fallback; recovery is a rebuild. `webui/app-classic` and the optional local `classic-dev` build remain as reference until the reviewer confirms removal.
  - **Docsgen:** `docs/generated/ui-components.md` and `tests.md` get a temporary `TODO(D-167/P6)` marker until the cutover retarget; P6 retargets docsgen at the React tree in S7 and removes the marker.
  - **Docs:** `ARCHITECTURE.md` profile-tier line gains `ui_state` and the `:10` diagram; `subsystems/data.md` ownership row; `subsystems/ui.md` owners/boot precedence/one-bundle-per-folder; `ui-styling.md` custom-CSS location and no shadow DOM; `http.md` route family; `configuration-owners.md` + `configuration.md` for the deleted `user.config` keys; regenerate `database.md`, `routes.md`, `api-requests.md`.
  - **Packaging/version:** only `default/` ships; `VERSION`/`-version` matches the tag; the Linux `install.sh` `templates/` drift is fixed before the tag or Linux packaging is explicitly excluded for that tag.
- **Non-goals:** no new UI features, no store contract change (a defect found here returns to [ui-state-store.md](ui-state-store.md), it is not patched in cutover).
- **Gate:** parity signed; React-only E2E green; v23 migration proven; docs updated; generated docs not stale; no Lit build in the package; no rollback path exists.

**Start prompt**

```text
Read docs/plans/ui-refactor-roadmap.md P6, docs/plans/ui-integration-lock.md I-32..I-48, docs/plans/ui-design-spec.md section 5.7, docs/plans/ui-state-store.md 16.3/19/20, docs/plans/ui-host.md 6.3/10/11, docs/plans/ui-remaining-surfaces.md 6/7/10/12/14/16, the P2-P5 gates, and D-010.
Produce docs/plans/ui-cutover.md only. No code.
Specify: the per-surface parity checklist; React-only E2E on the P2 harness (webServer, per-worker fixtures, data-ui hooks), visual baseline, and P-5 performance budgets; the cutover sequence as one ordered unit (build copy to `default/`, v23 ui-id relabel `default -> classic` then `react -> default`, user.config deletion, / 302 verification, packaging); the one-way rule (no rollback contract, no Lit fallback); the docsgen TODO marker; the docs list; the packaging/version/installer steps.
Stop for review. Every item needs a named verification command or a manual script line.
```

## 5. Phase template for every subplan

Each topic plan should use the same four phases. Merge phases only when the seam is genuinely tiny.

| Phase | Scope | Exit criteria |
|---|---|---|
| 1 - Base/manager | Shared contract, state, lifecycle, registry, dispatch, error handling | The base is usable by more than one specialization; no duplicated state |
| 2 - Thin specializations | Screens/variants on top of the base | No branch in the base for a single screen; all variants share one contract |
| 3 - States and edges | Empty/loading/error/streaming/stopped/resize/reconnect/dirty | Every state in the design spec is reachable; no layout shift; no lost input |
| 4 - Verification and docs | Scoped tests, full suite, a11y, visual, docs | Commands named; pass/fail recorded; docs updated in the same change |

Phase rules:
- Do not start phase 2 before phase 1 is reviewed.
- Do not implement a second surface family before the shell/state kit is stable.
- Keep Lit as a source reference only after D-169: the only build is the optional local `build:classic` -> `classic-dev/` for comparison; not served, tested, packaged, or promised runnable; CI never builds it (I-42).
- Each phase lists exact files/symbols, reused primitives, invariants, and verification commands.
- If a phase needs a design decision not in the spec, stop and amend the spec first.

## 6. Sequencing, parallelism, and handoff

- P0 -> P1 -> P2 is sequential. P2 needs P1's per-UI state and theme boot contract.
- After P2, P3A and P4A can run in parallel: they share primitives but not turn state.
- P3B depends on P3A (turn projection) and P2 (job dock shell). Do not plan them as one session.
- P4B depends on P4A (editor shell) and P2 (collection primitives).
- P5 depends on P2 plus the completed P3/P4 surfaces.
- P6 is last.
- Never run two sessions that edit the same turn/state contract. If overlap appears, serialize.
- Handoff: each plan ends with a "next session" line naming the next plan and the exact sections to read.

## 7. What is deliberately not planned yet

- Connect-Go and RPC transport.
- Drag-to-dock and drag-reorder (click "Dock"/"Move" first).
- TTS playback UI.
- A third-party UI authoring template.
- A separate mobile app.
- Advanced retrieval/websearch UI.
- Any feature that changes the turn contract before D-169 is signed.

## 8. Definition of done for the planning phase

- Every session P1-P6 has an approved topic plan linked from this page.
- Each plan has phases with file targets, invariants, states, and verification.
- No plan redefines the turn model, the theme contract, or the save model.
- The design spec's decision list has no blocking item.
- The first implementation session can start without re-discovering any seam.

---

**Next action:** run the Session A-E reconciliation in [ui-integration-lock.md](ui-integration-lock.md) section 6, then the Phase 1 cross-plan verification. Implementation starts at P1 only after that verification is green and the P1/store implementation gate is signed; P2 follows; P3A/P4A can then run in parallel with D-169 server S1-S5.
