# UI integration remediation (D-167 R0-R4)

**Status:** R0, R1, and R2 LANDED (2026-12-13); R2.3/R2.4 landed with R1. R3 (P4B closure) and R4 (dependency disposition) are **planning only** here; no React, shell, router, window, or test file is authorized until each of those sessions is locked and dispatched.

**Session:** post-P4B correction. **Parents:** [ui-refactor-roadmap.md](ui-refactor-roadmap.md), [ui-host.md](ui-host.md), [ui-foundation.md](ui-foundation.md), [ui-editor-shell.md](ui-editor-shell.md), [ui-collections-guided.md](ui-collections-guided.md), [ui-remaining-surfaces.md](ui-remaining-surfaces.md), [ui-integration-lock.md](ui-integration-lock.md).

**Owns:** correction of the seams P4B emulated (the document-global window layer, the window-kind vocabulary, the route kind authority), the P4B Phase 5 verification bed, and the dependency dispositions. **Does not own:** P5 surface content, P6 parity/cutover, the D-169 server phases, or the P4B collection contracts (those landed and are green).

---

## 1. Why this page exists

P4B is landed and its nine testable exit criteria pass. It also recorded two deviations that substitute a local implementation for a missing upstream seam:

| Recorded as | Actual shape |
|---|---|
| D-P4B-2: `LibraryKind` and the `/library/<kind>` host live in `src/library/{kinds,surface,registry}.ts` | The route **grammar** kind authority moved out of P1's `host/url.ts` into a feature folder |
| D-P4B-4: the guided window mounts a P2 `WindowLayer` inside the library page host | A **second document-global service** (window manager + layer) is instantiated by a page |

Both were written as accepted deviations with no type, no owner, and no session. That is the defect this page corrects; the underlying rule hole is recorded in section 3.

---

## 2. Verified ledger

Every row below was read from the working tree, not from a plan claim.

### 2.1 Structural defects

| # | Defect | Evidence | Blocks |
|---|---|---|---|
| G-1 | `AppShell` renders no `window-layer`. Its center slot is `<div style={{height:"100%"}}/>`. The P2 contract says the layer is "a sibling of the shell regions" (`ui-foundation.md:343`) and "never inside a scrolling region" (`:551`). | `shell/app-shell.tsx:279-287`; `ui-foundation.md:343,551` | P5 window kinds; guided outside library routes |
| G-2 | P2 was signed `COMPLETE` while recording its own mount as absent and deferring it to "Phase 5 (routes)" -- a phase that does not exist in P2's phase list. | `ui-foundation.md:695` ("Not mounted in `main.ts` yet -- Phase 3 ... and Phase 5 (routes) mount it"), `:809` | the rule failure in 3.1 |
| G-3 | Three independent `WindowManager` instances exist by construction: the popout route, the library page (`GuidedWindowLayer`), and the dev kitchen sink. `useWindowManager` creates a manager per mount unless one is injected. | `host/router.tsx:161-168`; `library/pages/library-page.tsx:80-88`; `windows/window-host.tsx:79-103`; `dev/kitchen-sink.tsx:768` | window continuity; P5 |
| G-4 | No window-kind registry. Kinds are inline per call site; `TabDef.defaultSize` is never read; the manager keys are opaque strings with no kind concept. | `guided/window.tsx:339-348`; `shell/tabs/registry.ts:39-40`; `windows/window-manager.ts:45-50,76-87` | R1; P5 Phase 1 (`src/surfaces/**` absent) |
| G-5 | Four workarounds in `guided/window.tsx` exist only because the manager cannot express transient windows, per-key transfer capability, or a default size: `INERT_TABS`, `closeDetachedWindows`, `inertGuidedChrome`, manual `GUIDED_WINDOW_SIZE`. | `guided/window.tsx:10-13,86-98,354-375,429-436` | guided reuse; P5 chrome |
| G-6 | `restore()` has no production caller, and a restored key renders an empty shell after remount because `tabs.def(key)` is undefined. | `windows/window-manager.ts:320-346`; `windows/window-host.tsx:256-265,162-163` | reload restore (G-1 makes it academic today) |
| G-7 | `MAX_WINDOWS` overflow returns `"limit"` with no prompt. | `windows/window-manager.ts:371`; `ui-foundation.md:553` | R1.3 |
| G-8 | Unknown `/library/<kind>` redirects to `/` unconditionally, losing chat context; P5 requires `chatPath(chat)` when a chat exists. | `host/router.tsx:229-238`; `library/pages/library-page.tsx:68-70`; `ui-remaining-surfaces.md:284` | deep-link parity |
| G-9 | Legacy `?window=` values are stripped with no mapping table; `ui-host.md:178` says the table lands before P5. | `host/url.ts:100-101,119-122`; `ui-host.md:178` | P5 section 7 parity |
| G-10 | `publishPopoutClosed` is not wired into `host-boot.ts`; the master never restores the pre-popout host. | `docs/subsystems/ui.md:61` (self-recorded, no owner) | popout lifecycle |
| G-11 | `windows/popouts` is declared in the state catalog but has no reader or writer; popout geometry is in-memory. | `ui-state-catalog.ts:60`; `host/popouts.ts:138-158` (verify in R1.4) | D-172 one-store-per-row |
| G-12 | `ActionRegion` exposes no secondary-command slot, so Test/Duplicate/Export/Reset moved to `CollectionDetail.rowActions`, contradicting `ui-collections-guided.md` 6.1's "extend the left cluster". | `editor/action-region.tsx`; `ui-collections-guided.md:236,887` | one action region contract |

### 2.2 P4B Phase 5 incompleteness

| # | Missing | Evidence |
|---|---|---|
| G-13 | Kitchen-sink collection fixtures (0/1/50/500), lorebook 3-pane, guided 759/760/1100 | `dev/kitchen-sink.tsx` has no collection/guided/lorebook fixture |
| G-14 | `library/search.test.tsx` (the one named test with zero coverage) | absent; search asserted incidentally |
| G-15 | Consolidated edge matrix from section 12 Phase 5 | edges embedded across surface tests, no matrix |
| G-16 | `docs/subsystems/ui.md` names neither guided nor the window layer; P4B ownership lives only in `ui-editor.md` | `ui.md:45` |

### 2.3 Dependency dispositions (installs exist; wiring does not)

| # | Item | Evidence | Disposition |
|---|---|---|---|
| G-17 | `mantine-contextmenu`: CSS layer imported, provider never mounted anywhere. F-10a remains unimplemented; right-click is core `Menu.ContextMenu`. | `main.ts:8`; `design/layers.test.ts:53`; `shell/menu.tsx:165` | R4 decision: retire F-10a + drop dep/layer, or mount the provider at root |
| G-18 | `mantine-datatable`: zero consumers; the audit assigns it to "P4B tabular surfaces" and P4B shipped `CollectionWorkspace` instead. | `ui-dependency-audit.md:35,161` | R4 decision: drop, or assign a real P5 consumer |
| G-19 | `@mantine/{charts,dates,dropzone,emoji,lightbox}`: zero imports. Four are forward-declared; `lightbox` is a P5-owned placeholder (`media-block.tsx:4-5`). | `webui/package.json:24-36` | R4 manifest gate; no expiry-less deferral |

### 2.4 Doc drift that caused the confusion

| # | Claim | Reality |
|---|---|---|
| G-20 | `PLAN.md` D-167: "P4B and P5 are unbuilt, so next is P4B" and "`library/` does not exist" | P4B landed; `library/` exists |
| G-21 | `ui-editor-shell.md:693`: "Still open: `expectedUpdatedAt` on the write routes (no route is conditional yet)" | A-12 route half landed; `server/src/httpapi/editor_tokens_routes_test.go` exercises every entity plus stale 409 |
| G-22 | `ui-dependency-audit.md:162` lists the contextmenu first owner as satisfied per-screen | No screen mounts it |
| G-23 | `ui-collections-guided.md` 17.2 has no `Type` or `Remediation`; 17.3 says components are "listed in 12 as they land" | Unfalsifiable status; G-1..G-12 invisible |

---

## 3. Root causes

### 3.1 Rule-level (the reason this recurs)

1. **A phase can be signed complete with an unmet exit criterion, deferring an owned seam to a phase that is not required to receive it.** G-2 is the proof: P2 deferred its mount to "P5", P5 had not started, P4B needed a window host, and the deviation table recorded the substitute instead of reopening P2.
2. **Deviations are untyped.** A naming choice and a substituted document-global service occupy the same table with the same word, "accepted".
3. **Nothing authorizes reopening a landed phase.** The active-plan gate cannot express "amend P2 and schedule it before R3".
4. **Signoff is test-based.** Tests written against the workaround are green; exit criteria 1 ("never overlap at 760-1100") and 9 ("the shipped Lit UI is untouched") are not test-assertable from inside a page host, so they were never checked.
5. **Receipts are not a ledger.** G-10 was known and recorded in a subsystem doc with no owner and no plan item.

The corrected rule text is owned by the operator (`prompts/planner-orchestrator.md`, `prompts/implementor.md`) and is not duplicated here.

### 3.2 Design-level

The window layer, its kind vocabulary, and the route grammar are **document-global** concerns. They were allocated to P1/P2, deferred, and then consumed by a feature phase that had no path to fix them. The correct correction is therefore upstream-first: R1 and R2 land before R3 and before any P5 work.

---

## 4. Decisions

| ID | Decision | Rationale / rejected alternative |
|---|---|---|
| RM-1 | The window layer mounts **once per document**, at the shell layout, as a sibling of the route outlet with `pointer-events:none; inset:0`. No route, page, or surface mounts a layer. The popout route is a **separate document** and keeps its own layer. | G-3; a page cannot own a document-global service. Rejected: keeping `GuidedWindowLayer` and adding a second app layer (two managers, two overlay stacks). |
| RM-2 | Window kinds live in `src/surfaces/registry.ts` (the P5 path), seeded by R1 with `guided` and `dev` only. P5 adds the rest without changing the manager. | G-4; one vocabulary, and P5's own plan already names this path (`ui-remaining-surfaces.md:532`). |
| RM-3 | A surface def declares `transient`, `defaultSize`, `minSize`, and `transfers`. `transient` keys are never persisted and never restored; `transfers` gates the dock/expand/popout menu entries. | G-5; deletes all four guided workarounds instead of extending them. Tokens are `left \| right \| page \| popout`, where `page` is expand (R1-D1). |
| RM-4 | The route grammar owns route kinds: `host/url.ts` exports the library/settings validators and the legacy `?window=` map; `router.tsx` consumes them. A feature folder never owns a URL vocabulary. | G-8/G-9; P1's grammar authority (`ui-host.md:164`). |
| RM-5 | `ActionRegion` gains a `secondary` slot rendered inside the left cluster, left of the divider. Header row actions are removed for surfaces that have a region. | G-12; 6.1 already promised it; D-P4B-1 was a workaround for a missing prop. |
| RM-6 | **Withdrawn 2026-12-13 (R4-D).** Every declared dependency is either imported or carries an explicit `ownerPhase` in a manifest whitelist. The gate test fails when a whitelisted package's owning phase is closed. | Rejected: an unimported package is zero bytes under Vite, so the gate detects no waste, and a whitelist entry is the G-2 defect (a claim no phase must receive) with a test around it. Replaced by: wire a dependency when a surface needs it; inert packages are not debt |
| RM-7 | Popout geometry moves into the declared `windows/popouts` row; in-memory geometry is deleted. | G-11; D-172 "one store per row". |

---

## 5. Ownership map

| Concern | Owner after R1/R2 | Never |
|---|---|---|
| Window layer mount | `host/router.tsx` `ShellLayout` (one per document) | a page, a surface, or `AppShell`'s center slot |
| Window kinds | `src/surfaces/registry.ts` | inline `kind` literals at call sites |
| Window manager | `windows/window-manager.ts` (consumes surface defs) | a feature constructing its own manager |
| Route grammar | `host/url.ts` | `library/kinds.ts` or `settings/tab-map.ts` |
| Guided generation | `guided/store.ts` + `guided/window.tsx` (body only) | a guided-owned layer or manager |
| Secondary commands | `editor/action-region.tsx` `secondary` | detail-header row actions |
| Dependency truth | `design/dependency-manifest.test.ts` | a plan table alone |

---

## 6. Sessions

R0 executes in this session. R1-R4 are locked and dispatched individually.

### R0 - Record correction (docs only, no code)

**Files.** `docs/plans/PLAN.md`; `docs/plans/ui-collections-guided.md` 17.2/17.3; `docs/plans/ui-foundation.md` 695/809; `docs/plans/ui-editor-shell.md` 693; `docs/plans/ui-dependency-audit.md` 161-162 plus a section 7 note; this page.

**Edits.**

1. 17.2 gains `Type` and `Remediation` columns: D-P4B-1 `contract-widening` -> `R3.2`; D-P4B-2 `prerequisite-substitution` -> `R1.1 + R2.1/R2.2`; D-P4B-3 `contract-preserving` -> `None`; D-P4B-4 `prerequisite-substitution` -> `R2.3/R2.4 + R3.1`; D-P4B-5 `contract-preserving` -> `None`.
2. 17.3 states that component presence is not a signoff and names G-1.
3. `ui-foundation.md:695` and `:809` are annotated in place: the mount is still absent; the "P5 mount" deferral is superseded by RM-1.
4. `ui-editor-shell.md:693` records the A-12 route half as landed, with the test file as evidence.
5. `ui-dependency-audit.md` 161-162 rows point at the R4 decision instead of a satisfied owner.
6. `PLAN.md` D-167 preflight is rewritten to the verified state and links this page.

**Invariants.** No code, no test, no migration. No line is deleted; superseded lines are annotated.

**Exit.** No known-false claim survives: the five strings above are replaced or annotated. Every deviation row carries a type and a remediation owner.

**Verification.** `grep` for "P4B and P5 are unbuilt", "no route is conditional yet", "P4B tabular surfaces" returns only the corrected or annotated text; `cd server; go run ./cmd/docsgen -root .. -check` passes.

---

### R1 - Window foundation: app-root layer, kind registry, transient windows

**Depends on:** R0. **Blocks:** R2, P5. **Touches:** `windows/**`, `src/surfaces/**` (new), `host/popouts.ts`. **Does not touch:** `host/router.tsx` (R2 owns it).

#### R1.1 - `src/surfaces/{types,registry,sizes}.ts`

```ts
export type SurfaceKind =
  | "guided" | "dev"
  | "chat-settings" | "lorebook" | "history" | "turn-detail"
  | "context" | "starred" | "party" | "media" | "notifications";

export interface SurfaceDef {
  kind: SurfaceKind;
  title: string | ((key: string) => string);
  defaultSize: { width: number; height: number };
  minSize?: { width: number; height: number };
  transient?: boolean;                     // never persisted, never restored
  transfers?: Array<"left" | "right" | "popout">;
  load: () => Promise<{ default: ComponentType<SurfaceProps> }>;
}

export function registerSurface(def: SurfaceDef): void;
export function surfaceFor(kind: SurfaceKind): SurfaceDef | undefined;
export function surfaceKindOf(key: string): SurfaceKind | undefined; // key = `<kind>:<id>`
```

- One registry, module-scoped, no React context. P5 adds kinds by registering; it never edits `window-manager.ts`.
- R1 seeds `guided` (`transient: true`, `transfers: []`, 960x720, min 320x240) and `dev` (`transient: true`, dev-only registration in `dev/kitchen-sink-path.ts`).

#### R1.2 - `windows/window-manager.ts` capability

- Resolve `surfaceKindOf(key)`; an unknown persisted key is dropped once and removed from the `windows/registry` row.
- `open(key)` applies `defaultSize` when no stored geometry exists; `restore` applies `defaultSize` when the key is unknown.
- `transient` keys are excluded from the `open` write and from `restore()`.
- `transfers` filters `windowActions` per key; an absent/empty list yields Close only.
- `restore()` is called by the layer mount, not by `main.ts`.

#### R1.3 - `MAX_WINDOWS` overflow

- On `"limit"`, open a P2 dialog: "Dock oldest window / Replace oldest / Cancel"; dock calls the existing dock path and then opens.

#### R1.4 - Popout geometry row

- Verify the `windows/popouts` catalog row is dead, then make `host/popouts.ts` read/write it (`state/rows.ts`, D-172 one-store-per-row); delete in-memory geometry.

#### R1.5 - Tests and docs

- `surfaces/registry.test.ts`: registration, duplicate kind refusal, unknown key, transient list.
- `windows/window-manager.test.ts` additions: transient not persisted, `defaultSize` applied, `transfers` gating, unknown-key prune, restore with an injected manager.
- `MAX_WINDOWS` dialog test; `host/popouts` row round-trip test.
- `docs/subsystems/ui.md`: add `src/surfaces` to the React ownership row and the "one layer per document" invariant (verified by R2.3).

**Invariants.**

- A surface kind is resolvable for every key the manager accepts; no inline kind literals.
- `transient` keys never appear in a persisted row.
- Geometry and the open set are the only persisted window state; both are `ui_state` rows.
- This session adds no `WindowLayer` mount and edits no router file.

**Exit.**

- `surfaceFor` resolves every seeded kind and rejects an unregistered one.
- A transient key is absent from the `windows/registry` row after open and after close.
- `defaultSize` is applied when no geometry exists and on restore of an unknown key.
- `transfers: []` yields a Close-only menu.
- An unknown persisted key is pruned once and removed from the row.
- Overflow opens the dialog; popout geometry round-trips through the row.

**Verification.**

```powershell
cd webui
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run test:react -- windows surfaces host
```

**Status:** LANDED (2026-12-13), with R2.3 and R2.4 executed in this session by operator instruction (the layer mount and the popout host cannot be exercised without it, and both acceptance tests live in `windows`/`host`). Landed: `src/surfaces/{types,registry,sizes,index}.ts` + `bodies/{guided,dev}.tsx`; `src/windows/{window-surface.ts,window-actions.ts,window-limit.tsx}`; manager capability (prune, transient set, `defaultSize`/`minSize`, `restore`, `onLimit`, `OpenResult += "unknown"`); `createPopoutGeometryPort` in `host/popouts.ts` and its `useWindowManager` wiring; the one `WindowLayer` in `ShellLayout`; `WindowHostPage` surface resolution; `guided/window.test.tsx` untouched. Verification: `tsc` clean; `test:react -- windows surfaces host` 23 files / 247 tests; full `test:react` 198 files / 1756 tests; `build:react` clean with `assets/guided-*.js` emitted as its own chunk (the dynamic body edge, no static `src/guided` import).

**Recorded deviations.**

| # | Deviation | Disposition |
|---|---|---|
| R1-D1 | `SurfaceDef.transfers` gained a `"page"` token and `windowActions` keeps an "Expand to page" entry | RM-3 already gates "dock/expand/popout"; without the token `manager.expand` had no live caller and every window lost the entry. The union is a superset of R1.1's literal, not a new decision |
| R1-D2 | `restore()` no longer appends new keys; it re-opens the tab of a persisted key whose tab registry has no host | The layer passes `snapshot().open`, so the only caller is the reload path; appending was unreachable and would have written on boot |
| R1-D3 | `setGeometry` skips persistence for transient keys | A transient rectangle must not outlive the session (`transient` is never persisted) |
| R1-D4 | The overflow sheet is the P2 `confirm` with "Dock oldest" as confirm and "Replace oldest" as a body action | `confirm` is the only family member with a caller-supplied title; the three R1.3 actions exist and a refused dock re-shows the sheet with a note instead of losing the request |
| R1-D5 | `ShellLayout` re-binds `overlayStack` on `pathname` (`router.tsx:162`) | `GuidedWindowLayer` is still mounted by the library page and its unmount releases the shared Esc disposer; `bind()` returns the live disposer, so the re-bind is idempotent. **R3.1 must delete this effect with the second layer** |
| R1-D6 | `shell-frame` keeps `overflow:hidden` | The frame equals the viewport and `keepInBounds` + `92vw/88dvh` keep every window inside it; app-root scrolling is `ui-foundation.md` 7.1's owner and `AppShell` is unchanged by RM-1 |

**Carried to later sessions.** R3.1 removes `GuidedWindowLayer`, the R1-D5 re-bind, and the `bodies/guided.tsx` placeholder (real `GuidedWindow` adapter). P5 extends `sizes.ts` and `surfaces/index.ts`; the `"page"` token is available to it. `/?window=<kind>` still renders nothing in a popout document with no open record (pre-existing, R2-scoped).

---

### R2 - Route grammar closure (P1)

**Depends on:** R1 (registry + manager capability). **Touches:** `host/url.ts`, `host/router.tsx` (grammar, fallback, the single layer mount, the popout host), `host/host-boot.ts`.

**Amended by R1's landing:** R2.3 (the single `WindowLayer` in `ShellLayout`) and R2.4 (the popout host resolving `surfaceFor`) executed in the R1 session, because the R1 exit criteria ("reload restores a titled window", "one layer per document") are not observable without them. R2 owns R2.1, R2.2, and the grammar-side verification; its remaining `router.tsx` work is `parseRoute`/fallback only.

#### R2.1 - Grammar owns kinds

- Move `LIBRARY_KINDS` and the settings tab id list into `host/url.ts` as validators (`isLibraryRouteKind`, `isSettingsRouteTab`); `library/kinds.ts` keeps only presentation metadata and re-exports the type.
- Add `windowPathFor(kind, id)`.
- Add `legacyWindowTarget(value: string): RouteTarget | null` covering the 13 legacy values from `ui-remaining-surfaces.md:273`, and apply it in `parseRoute` before the "unknown window is dropped" branch.

#### R2.2 - Fallback and popout-closed

- Unknown `/library/<kind>` and `/settings/<tab>` redirect to `chatPath(chat)` when a chat exists, else `/`.
- Wire `publishPopoutClosed` in `host-boot.ts` and consume it in the master (`POPOUT_CLOSED` -> one `{host}` patch + `tabs.open`).

#### R2.3 - Mount the single layer in `ShellLayout`

- `host/router.tsx` `ShellLayout` renders, after `<Outlet />` and outside the overlay branch:
  `<WindowLayer context={host} tabs={registry} overlay={overlayStack} style={{position:"absolute",inset:0,pointerEvents:"none",zIndex:Z.window}} />`.
- `AppShell` stays unchanged: G-1 is fixed at the layout, not by giving the shell center slot two owners.
- The layer's children re-enable `pointerEvents` on each window root (P2 `windows/window-host.tsx` already does this).

#### R2.4 - Popout host uses the registry

- `router.tsx` `WindowHostPage` resolves `surfaceFor(kind)`; an unregistered kind renders the P5 empty state, never a redirect.
- The popout document mounts its own layer and manager (separate document, RM-1).

**Invariants.**

- Kind vocabulary is defined once; a feature folder never validates a URL.
- An unknown kind never loses an existing chat.
- A legacy `?window=` value either maps or is dropped with a debug note; no silent loss for a mapped kind.
- Exactly one `WindowLayer` per document; no page or surface renders one.
- `host/router.tsx` is edited only by this session between R1 and R3.

**Exit.**

- Deep-link `?window=party&chat=<id>` resolves to the party window with the chat preserved; unknown `/library/nope?chat=<id>` keeps the chat; closing a popout restores the pre-popout host.
- A window opened on `/` is still mounted after `/settings/<tab>` and `/library/<kind>` navigation and back.
- A reload with an open window restores a titled window, not an empty shell.
- Exactly three `useWindowManager` call sites remain, each a document root: layout, popout, kitchen sink.

**Verification.**

```powershell
cd webui
cmd /c npm run test:react -- host windows surfaces
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run build:react
# manual: open a window on /, navigate to /settings/chat-config and /library/universes, back; reload; confirm one layer and a titled window
```

**Status:** LANDED (2026-12-13), with R2.3/R2.4 landed in the R1 session. This session added: `host/url.ts` owns the route vocabulary (`LIBRARY_ROUTE_KINDS`, `SETTINGS_ROUTE_TABS`, `DEFAULT_SETTINGS_TAB`, `legacySettingsTab`, `WINDOW_ROUTE_KINDS`, `CHAT_SETTINGS_TABS`), the validators `isLibraryRouteKind`/`isSettingsRouteTab`/`isWindowRouteKind`, `RouteTarget` + `routeTargetPath` + `windowPathFor`, `windowKindFromPath`, `chatIdFromRoute`, and the 13-row `legacyWindowTarget` table applied in `normalizeLegacyRoute` before the unknown-window branch; `library/kinds.ts` and `settings/tab-map.ts` keep metadata and re-export the grammar names; `router.tsx` `beforeLoad` gates consume the validators and `refuseRoute` returns a refused `/settings/<tab>` or `/library/<kind>` to `?chat=` (then the remembered workspace chat) instead of `/`; `host-boot.ts` installs the `pagehide` -> `publishPopoutClosed` emitter for a `/window/<kind>` document and `main.ts` reads the dev-sink branch after normalization. Verification: `test:react -- host windows surfaces` 23 files / 269 tests; `tsc -p app-react --noEmit` clean; `build:react` clean (guided stays a separate chunk); exactly three `useWindowManager` call sites (layout layer, popout host, kitchen sink); the manual window/navigation/reload checks are the reviewer's.

**Residual (not owned here).** `library/pages/library-page.tsx` still returns `<Navigate to="/" />` for a grammar-valid kind whose surface module is unregistered, which drops a chat the router gate preserved. R2 may not edit a P4B surface; the page host's fallback is R3/P5's change (`LibraryPageView` + the guided layer deletion in the same file).

**Recorded deviations.**

| # | Deviation | Disposition |
|---|---|---|
| R2-D1 | The React host has no Lit-style `parseRoute`: the mapping applies in `normalizeLegacyRoute` | The "unknown window is dropped" branch only exists there (one-shot, root/chat surfaces, before mount); no second parse path was added |
| R2-D2 | `legacyWindowTarget(value, params?)` takes the legacy sibling values (`chat`, `tab`, `turn`) and the dev flag | Rows 8 (`turn-detail`) and 10 (`settings`) are defined in terms of `?turn=`/`?tab=`; the table stays pure and the caller only supplies the source values |
| R2-D3 | A current kind name (`?window=party`) passes through, guarded by a compile-time-exhaustive mirror of `SurfaceKind` in `host/url.ts` | The exit criterion's deep link must resolve before P5 registers the kind, and `src/surfaces` is R1-owned; `satisfies SurfaceKind[]` + the `Exclude` assertion force the mirror to track the union |
| R2-D4 | The settings id list and `legacySettingsTab` moved out of `settings/tab-map.ts`; that module re-exports them | R2.1 says "move", and `tab-map.ts` already imports `host/url.ts`, so the reverse direction would be a cycle. The metadata map keeps the rows and the nav order; `host/url.test.ts` asserts the map covers the grammar list |
| R2-D5 | `main.ts` evaluates the dev kitchen-sink branch inside `mount`, not before `bootstrapHost` | The `?window=ui-kit` row would otherwise rewrite the URL to a sink path the already-evaluated branch had already declined |
| R2-D6 | `refuseRoute` falls back to `workspaceReturnPath()` when the URL carries no `?chat=` | "Never lose the chat" includes a navigation from `/chat/<id>`; a fresh deep link has `/` remembered and lands on `/` as before |

---

### R3 - P4B closure

**Concurrent-landing note (2026-12-13).** While R2 landed, the working tree already carried R3.1's body-only `guided/window.tsx` and its `guided/open.ts` change; `tsc -p app-react` (and therefore `build:react`) reported six errors in `guided/split-layout.test.tsx` and the two library collection `surface.test.tsx` files, which still imported the removed `GuidedWindowControlsContext` / `registerGuidedLauncher` / `GuidedWindowLayer` names. Those consumers were updated in the same working tree before R2 signed off, so `tsc` and `build:react` are green on the tree as it stands. R3 still owns the R1-D5 `overlayStack.bind` re-bind deletion in `host/router.tsx` and the guided fixtures; if a later session reopens the tree, that deletion is the remaining R2/remediation interaction.

**Depends on:** R1 (hard), R2 (hard: the guided-on-`/` criterion). **Touches:** `guided/**`, `library/pages/**`, `editor/action-region.tsx`, `collections/collection-detail.tsx`, `dev/kitchen-sink.tsx`, tests.

#### R3.1 - Delete the page-local guided host

- Register the `guided` surface (R1.1) and delete `GuidedWindowLayer` from `library-page.tsx`.
- Delete `INERT_TABS`, `closeDetachedWindows`, `inertGuidedChrome`, and the manual `GUIDED_WINDOW_SIZE` application. `guided/window.tsx` keeps only the window body, the stepper, and the store bindings.
- `guided/open.ts` opens through the app-level manager; `openGuided` no longer depends on the current route.
- Keep `GUIDED_WINDOW_SIZE` only as the registry def's `defaultSize` source.

#### R3.2 - `ActionRegion` secondary slot (P4A A-20)

- Add `secondary?: ReactNode` to `ActionRegion`, rendered inside the left cluster before the divider; the primary slot and region count are unchanged.
- Move Test, Duplicate, Export, and Reset from `CollectionDetail.rowActions` into `secondary` for connections, quick-replies, regex, universes, characters, promptbook, and lorebook.
- Keep the header overflow only for actions that do not fit (section 6.1's overflow rule).

#### R3.3 - Phase 5 verification bed

- `library/search.test.tsx`: one workspace search; no `library-search`/`own-search` listener; selection-hidden notice; filter chips + count.
- Kitchen-sink fixtures: collections at 0/1/50/500, lorebook 3-pane, guided at 759/760/1100.
- `settings/collections/edge-matrix.test.tsx`: the section 12 Phase 5 edge list as one table-driven suite (save during switch, delete while dirty, conflict, token after external write, 404 at save, cap refusal, bulk with dirty open row, child command then save).

#### R3.4 - Docs

- `ui.md`: guided ownership, the layer invariant, `src/surfaces`.
- `ui-editor.md`: `ActionRegion.secondary` replaces the row-action deviation.

#### R3.5 - Echo baseline adoption (defect surfaced by R3.3)

**Found by:** the R3.3 edge matrix. `save during switch` and `child command then parent Save` could not assert a clean post-save region because no draft surface ever reached it.

| # | Defect | Evidence |
|---|---|---|
| E-1 | `applyEcho` advances the snapshot per channel but never re-adopts the echo into the live value, so a writer that returns server-derived fields (`updated_at` on cards, integer revision tokens on characters/promptbook) leaves `form.isDirty` permanently true | `editor/draft-controller.ts:567` vs its own header promise at `:23-28` ("plan 4.6 ... `setInitialValues(mergePath(form.values, channelId, echo))`") |
| E-2 | Consequence: after a successful Save the region stays `dirty`, `canSave` stays true, `All changes saved` never renders, and the tab dirty guard + unload guard stay armed | `ui-editor.md` invariant row; universe card Save |

- **Fix.** Capture the value object handed to the writer before the first `await`; in `applyEcho`, adopt the echo into the live value **only when the live value is still that exact object** (reference identity, matching `reevaluateDirty`/`mirrorChanges`), then re-evaluate. Unedited during write -> `saved` -> `clean`; edited during write -> snapshot advances to server truth, user text kept, stays `dirty`. The header comment is rewritten to the implemented rule so the divergence cannot recur.
- **Why not a deep merge.** The controller is reference-identity based by design ("nothing in this file ... compares values", `:10`); a structural merge would add a second equality authority to the one dirty source.
- **Tests.** Controller cases: derived-field-only echo -> clean; edit-during-write -> text kept + dirty; sibling channel dirtiness unaffected; integer-token variant. Edge-matrix row restored to assert `data-ui-save-state="clean"` + `All changes saved` + `canSave` false.

**Invariants.**

- Guided opens from `/`, `/chat/<id>`, `/settings/<tab>`, and `/library/<kind>`; one instance per `guided:<kind>:<hostEntityKey>`.
- A successful write leaves its channel clean; only an edit made while the write was in flight keeps it dirty.
- The draft controller remains the only dirty authority: no value comparison outside `form.isDirty`.
- Guided windows survive host navigation and reload as absent (transient).
- One `ActionRegion` per surface, and secondary commands are inside it.
- No `guided`-specific code in `windows/**`.

**Landing notes (R3.1-R3.3).**

| # | Recorded fact | Consequence |
|---|---|---|
| R3-D1 | `guidedTabId` lives in `guided/open.ts`, not `guided/window.tsx`; `GUIDED_WINDOW_SIZE` has one definition in `surfaces/sizes.ts` | the eagerly imported launcher keeps no static edge into `guided/window`; `build:react` still emits `guided-*.js` as its own chunk |
| R3-D2 | `surfaces/bodies/guided.tsx` is the real adapter: it resolves `guidedRequestFor(windowKey)` and renders the body; a missing record renders the "Host changed; reopen from the editor" state | no redirect and no throw from a body module; the popout document degrades the same way |
| R3-D3 | R1's missing production bind was a real prerequisite gap, not a workaround: `windows/document-windows.ts` publishes the document's `{manager, tabs}` from `WindowLayer`, and `guided/open.ts` resolves availability from that port | `guidedLauncherAvailable()` is false only before the layer mounts; no `host/router.tsx` import, no guided vocabulary in `windows/**`, and P5 surfaces reuse the same port |
| R3-D4 | `ActionRegion.secondary` also carries Delete (unchanged `destructive` slot) and the connections Copy command, because the header row actions had to disappear with the rest | section 11's open question is decided by instruction: header row actions are removed for **every** surface that has a region |
| R3-D5 | `CollectionDetail.rowActions` is retained for the **users** collection only (Reset password / Reissue / Cancel invite are account commands, not region commands) | the only surviving header row action set is the one 6.1's rule does not cover |
| R3-D6 | Kitchen-sink gaps: the lorebook stage mounts the real workspace over a fixture `useDraft` channel (the dev page has no transport seam, so its command handlers are inert and say so in the stage copy); the guided stage shows an empty generation session because seeding requests would fire a real `POST /guided/card` | both stages render real components; the transport-backed wrapper and the seeded-request jump stay covered by `lorebook`/`guided` unit tests |

**Exit.** Every item in the P4B section 12 Phase 5 list exists; section 1's guided-window criterion holds on a non-library route; E-1 is fixed and the edge matrix asserts a clean post-save region; D-P4B-1 and D-P4B-4 are struck from 17.2 (D-P4B-4 becomes `Resolved by R3`).

**Verification.**

```powershell
cd webui
cmd /c npm run test:react -- guided library collections settings editor
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run build:react
# manual: guided from / and /chat/<id>; 759/760/1100 in the kitchen sink; window survives host navigation
```

---

**Status:** LANDED (2026-12-13). R3.1-R3.5: guided is body-only behind the app-level `WindowLayer` (no page-local layer; `INERT_TABS`, `inertGuidedChrome`, `closeDetachedWindows`, and the manual size deleted; `surfaces/bodies/guided.tsx` resolves `guidedRequestFor(key)`); `ActionRegion.secondary` owns Test/Duplicate/Export/Reset/Delete/Copy across the seven surfaces; the Phase 5 bed exists (`library/search.test.tsx`, kitchen-sink 0/1/50/500 + lorebook 3-pane + guided 759/760/1100, the eight-row edge matrix); R3.5 fixed the echo baseline adoption. Verification: `test:react` 201 files / 1805 tests, `tsc` clean, `build:react` clean with `guided-*.js` as its own chunk, `docsgen -check` clean.

### R4 - Dependency disposition and gate

**Status:** CLOSED (2026-12-13) with **no dependency change**. R4.1's two dispositions and R4.2's manifest gate are withdrawn, not executed; R4-D replaces them. No package is added, removed, or wired; `layers.css`, `layers.test.ts`, and `main.ts` are untouched.

#### R4-D - Why no decision was required

| Package | State | Decision |
|---|---|---|
| `mantine-contextmenu` | installed; one import (`main.ts:8`, the stylesheet); provider never mounted; right-click is native `Menu.ContextMenu` at `shell/menu.tsx:165` and `chat/stream/message-card.tsx:136` | **Keep installed, keep the sheet, keep the layer name.** Native is the only right-click implementation for every target in P1-P6: rows are virtualized, so one menu per visible target is the intended use, and submenus (`menu.tsx:115-118`) and touch long-press already come from core. F-10a survives only as "no screen adopts a second menu implementation" - no owner-phase promise, no gate |
| `mantine-datatable` | installed; zero imports | **Keep installed, wire nothing.** No P1-P6 surface has a comparison/bulk-column job: history is search-first and virtualized (D-10, P5 9.6), the lorebook index pane is ~300px wide, and users/invites and the model catalog are unscoped. A future table is one install, not a migration |

Two reasons the gate is withdrawn rather than satisfied:

1. **An orphan dependency costs nothing.** Vite resolves imports, not `package.json`: an unimported package contributes zero bytes to every chunk. The only shipped artifact is a stylesheet whose layer name is deliberate, and it measures 2,149 bytes (0.3 kB gzip) - `node_modules/mantine-contextmenu/dist/styles.layer.css`.
2. **A whitelist manufactures false green.** `{ownerPhase: "P5"}` for a package P5 deliberately does not use is the G-2 defect with a test around it - a claim no phase is required to receive, and a gate that can only pass on a fiction.

**Rule replacing the gate** (one line, recorded in the audit doc): a dependency is wired when a surface needs it; an installed-but-inert package is not debt and is never deleted for purity. The one residue worth fixing is the duplicated Shift+F10 / ContextMenu-key handler (`shell/menu.tsx:200-209`, `chat/stream/message-card.tsx:128-136`), which folds into P5's cross-app keyboard pass so the two right-click paths cannot drift.

**Depends on:** R0. **Touches:** `webui/package.json` (only if a drop is decided), `design/layers.{css,test.ts}`, `design/dependency-manifest.test.ts` (new), `docs/plans/ui-dependency-audit.md`, `docs/subsystems/ui-styling.md` if a layer is removed.

#### R4.1 - Decisions to lock

| Package | Option A | Option B | Recommendation |
|---|---|---|---|
| `mantine-contextmenu` | Retire F-10a, drop the dep and its CSS layer; core `Menu.ContextMenu` stays the only right-click owner | Mount the provider once at the app root and move menus onto `useContextMenu` | **A**: zero consumers, one menu owner already (`shell/menu.tsx:165`), and removal is a small coordinated change to `layers.css` + `layers.test.ts` + `ui-styling.md` |
| `mantine-datatable` | Drop; P4B chose `CollectionWorkspace` | Assign a real P5 consumer that needs a table | **A** unless P5 names a table surface in review; B requires a named surface before locking |

#### R4.2 - Manifest gate

`design/dependency-manifest.test.ts`:

- Read `webui/package.json` `dependencies`.
- For each package: assert an import exists somewhere in `app-react/src`, **or** the package is listed in a whitelist with `{ ownerPhase, reason }`.
- Whitelist entries for a closed phase fail. `@mantine/lightbox` is `P5`; `charts/dates/dropzone/emoji` are `P5` (dates/emoji move to P5 unless a P4B surface claims them).

**Invariants.** No dependency is installed without either a consumer or a falsifiable owner. Layer order and docsgen's layer list move together.

**Exit.** `npm run test:react -- design` fails when an unowned package is added; the two decisions are recorded in the audit doc.

**Verification.**

```powershell
cd webui
cmd /c npm run test:react -- design
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run build:react
cd ..\server; go run ./cmd/docsgen -root .. -check
```

---

## 7. Sequencing

| Order | Session | Can run with | Must land before |
|---|---|---|---|
| 1 | R0 | - | R1-R4 |
Sessions are cut by dependency and one verifiable outcome, not by file. A file boundary matters only when two sessions can run in parallel; coupled work that shares one acceptance test stays in one session.

| Order | Session | Owns | Can run with | Must land before |
|---|---|---|---|---|
| 1 | R1 - window internals | `src/surfaces/**`, `windows/**`, `host/popouts.ts` | R4 | R2 |
| 2 | R2 - window/route integration | `host/url.ts`, `host/router.tsx`, `host/host-boot.ts` | R4 | R3 |
| 3 | R3 - P4B closure | `guided/**`, `library/pages/**`, `editor/action-region.tsx`, fixtures | R4 | P5 |
| 4 | R4 - dependency disposition | **closed, no work** (R4-D: inert packages stay, native menu only, no gate) | - | - |

- R1 -> R2 is a dependency edge (R2 consumes the registry), not a file split. R2.1-R2.4 land together because grammar, fallback, mount, and popout host share one acceptance test.
- `host/router.tsx` has exactly one owning session (R2). That is a parallel-edit rule, not a reason to separate coupled work.
- P5 section 1 requires R1 and R2 green; R4 is closed with no dependency change (R4-D), so it does not gate P5. P5's `src/surfaces/**` is seeded by R1 and extended, not replaced.
- P6 parity may not cite a P4B deviation that R3 resolved.

## 8. Parent-plan amendments

| Plan | Amendment |
|---|---|
| `ui-foundation.md` | 695/809 annotated: the layer is R2.3's deliverable; the "P5 mount" sentence is void (RM-1) |
| `ui-host.md` | 178: the legacy `?window=` table is R2.1's deliverable, not an open promise |
| `ui-collections-guided.md` | 17.2 typed + remediation column; 17.3 status reworded; 6.1 keeps the left-cluster rule (R3.2 satisfies it) |
| `ui-editor-shell.md` | 693 A-12 route half marked landed with the test as evidence; A-20 records the `secondary` slot |
| `ui-remaining-surfaces.md` | Section 1 lists R1/R2/R4 as prerequisites; the kind registry is seeded, not created, by P5 |
| `ui-dependency-audit.md` | 161-162 rows point at R4; section 7 notes F-10a's status |
| `ui-integration-lock.md` | Add R0-R4 as the post-P4B gate sequence; P5 entry requires R1/R2/R4 |

## 9. Risks

| Risk | Mitigation |
|---|---|
| Moving the layer to the layout changes stacking under overlays | Reuse `design/z-index.ts` `Z.window` and the existing `overlay-stack` capture listener; test dialog-over-window and spotlight-over-window |
| The layer outside `Outlet` re-creates the manager on unrelated route changes | `ShellLayout` is a pathless layout and stays mounted (P1 A-16); the layer is a sibling of `Outlet`, not inside it; test navigation |
| Deleting `GuidedWindowLayer` breaks the library page tests | R3 updates the tests to assert the app-level mount; the guided body tests keep their injected manager |
| Popout geometry migration loses a user's popout size | The row is currently unwritten; read fallback to `WINDOW_GEOMETRY_DEFAULT`, then write on the next drag |
| `ActionRegion.secondary` grows into a second action bar | Secondary is a fixed-height slot inside the existing region; the region count and primary filled slot are unchanged; one test asserts both |
| Kind registry becomes a second tab registry | `surfaces/registry.ts` owns kinds and defaults only; tabs, hosts, and activation stay in `shell/tabs/registry.ts` |
| Dependency drop churns the layer order and docsgen | R4 changes `layers.css`, `layers.test.ts`, `ui-styling.md`, and the generated layer list in one change |

## 10. Next session

**R0 is complete with this page.** Dispatch order is R1 -> R2 -> R3; R4 may run any time after R0. Every session below has a block; a session without a block is not authorized.

**R1 - window internals**

```text
Read docs/plans/ui-integration-remediation.md section 6 R1, docs/plans/ui-foundation.md 6.7/F-11, and docs/subsystems/ui.md.
Implementation only: R1.1 src/surfaces/{types,registry,sizes}.ts seeded with guided+dev; R1.2 window-manager transient/defaultSize/transfers/unknown-key prune; R1.3 MAX_WINDOWS dialog; R1.4 popout geometry into windows/popouts after confirming the row is dead; R1.5 tests + ui.md.
Do not edit host/router.tsx, host/url.ts, or any P4B surface.
Verification: cmd /c npx tsc -p app-react --noEmit; cmd /c npm run test:react -- windows surfaces host.
```

**R2 - window/route integration**

```text
Read docs/plans/ui-integration-remediation.md section 6 R2, docs/plans/ui-host.md 7 (URL grammar), and docs/plans/ui-remaining-surfaces.md 6/7.
Implementation only: R2.1 grammar in host/url.ts (isLibraryRouteKind, isSettingsRouteTab, windowPathFor, legacyWindowTarget for the 13 values); R2.2 chat-preserving unknown-kind fallback plus publishPopoutClosed in host/host-boot.ts; R2.3 the single WindowLayer in ShellLayout after Outlet at Z.window; R2.4 WindowHostPage resolves surfaceFor.
No P4B surface edits; no src/surfaces or windows/** change (R1 owns those).
Verification: cmd /c npm run test:react -- host windows surfaces; cmd /c npx tsc -p app-react --noEmit; cmd /c npm run build:react; manual: open on /, navigate to /settings/chat-config and /library/universes, back, reload.
```

**R3 - P4B closure**

```text
Read docs/plans/ui-integration-remediation.md section 6 R3 and docs/plans/ui-collections-guided.md 5.5, 6.1, 9, 12.
Implementation only: R3.1 delete GuidedWindowLayer/INERT_TABS/closeDetachedWindows/inertGuidedChrome/manual GUIDED_WINDOW_SIZE and register the guided surface; R3.2 ActionRegion.secondary plus moving Test/Duplicate/Export/Reset out of CollectionDetail.rowActions; R3.3 library/search.test.tsx, kitchen-sink collection/lorebook/guided fixtures, section 12 edge matrix.
Verification: cmd /c npm run test:react -- guided library collections settings editor; cmd /c npx tsc -p app-react --noEmit; cmd /c npm run build:react.
```

**R4 - dependency disposition (CLOSED 2026-12-13, R4-D: no dependency change; do not dispatch)**

```text
Read docs/plans/ui-integration-remediation.md section 6 R4 and docs/plans/ui-dependency-audit.md sections 2-4 and 7.
Implementation only: lock R4.1 (contextmenu retire-vs-adopt, datatable drop-vs-named-consumer); add design/dependency-manifest.test.ts; if a package or layer is dropped, change layers.css, layers.test.ts, ui-styling.md, and the generated layer list in one change; record both decisions in the audit doc.
Verification: cmd /c npm run test:react -- design; cmd /c npx tsc -p app-react --noEmit; cmd /c npm run build:react; cd server; go run ./cmd/docsgen -root .. -check.
```

## 11. Stop for review

Locked here: RM-1..RM-7. Decided during R3 (not by the reviewer): R3.2 removes header row actions for **every** surface that has an `ActionRegion`; the users collection keeps its account commands in `CollectionDetail.rowActions` because they are not region commands. Still open for the reviewer: R4.1's two dispositions (contextmenu, datatable).
