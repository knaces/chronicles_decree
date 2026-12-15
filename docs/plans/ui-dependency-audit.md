# UI dependency audit and remediation (D-167)

**Status:** VERIFIED, gate green (2026-12-13); remediation complete, page kept open as a standing gate. **Scope:** every React UI phase (P1, P2, P3A, P3B, P4A) checked against the locked package policy.

**Trigger:** P4A shipped a hand-rolled `deepEqual` baseline instead of `@mantine/form` because the package had never been installed. The same defect class was then audited across the earlier phases.

**Policy (locked):** `ui-design-spec.md` 0.4 L127: "no custom component is authorized unless it appears in the must-build table. Everything else composes Mantine v9 core, official extensions, or the verified third-party packages below." `ui-foundation.md` L3 and every phase page carry a "no dependency change is authorized" gate, which makes installing a named dependency part of the owning phase, not an optional extra.

---

## 1. Method

Three read-only passes, evidence at file:line:

1. Named-package inventory over `ui-design-spec.md`, `ui-refactor-roadmap.md`, `ui-integration-lock.md`, `ui-host.md`, `ui-state-store.md`, `ui-foundation.md`, `ui-chat-stream.md`, `ui-composer-jobs.md`, `ui-editor-shell.md`, `ui-collections-guided.md`, `ui-remaining-surfaces.md`, `ui-cutover.md`, `settings-ia-reorg.md`, `ui-layout-save-state.md`.
2. Installed-vs-imported diff (`webui/package.json`, lockfile, `node_modules`, import graph of both `app-react` and `app`), including phantom (undeclared) imports.
3. Hand-rolled-primitive sweep over `webui/app-react/src`: comparison, fuzzy search, virtualization, panes/drag/resize, scroll, dates, color ramps, clipboard, upload, code/rich-text, tables/galleries/charts, inputs.

Known-good outcomes are recorded too, so a later audit does not "fix" an intentional P2 contract.

---

## 2. Installed 2026-12-13 (named by the plans, absent from the manifest)

| Package | Installed | Plan requirement | Consumer |
|---|---|---|---|
| `@mantine/form` | `^9.9.1` | spec 0.4 L146; editor 2.1 L38 ("do not hand-roll deep equal") | P4A draft baseline |
| `@mantine/lightbox` | `^9.9.1` | spec 0.1 L28, 0.4 L144, foundation L94 ("no custom lightbox") | P5 media |
| `@mantine/code-highlight` | `^9.9.1` | spec 0.1 L33, 0.4 L152, foundation L311 (lazy code-block bridge) | P3A markdown, P5 `JsonViewer` |
| `@mantine/dates` | `^9.9.1` | spec 0.4 L152 | first date field |
| `@mantine/charts` | `^9.9.1` | spec 0.4 L152 | P5 diagnostics |
| `@mantine/dropzone` | `^9.9.1` | spec 0.4 L145 | P4B/P5 media upload |
| `@mantine/emoji` | `^9.9.1` | spec 0.4 L152 | P4B/P5 pickers |
| `mantine-contextmenu` | `^9.9.1` | spec 0.4 L137, foundation F-10a L128, layer order L310 | P2 shared imperative menus |
| `mantine-datatable` | `^9.9.2` | spec 0.4 L151 | P4B tabular surfaces |
| `@mantine/colors-generator` | `^9.9.1` | official extension for the Mantine 10-shade ramp; spec 0.4 L127 policy | P2 theme adapter |
| `@tanstack/react-router` | `^1.171.0` | `ui-host.md` L72 + 7 L163 ("React Router, hand-rolled history" rejected) | P1 router |
| `@axe-core/playwright` (dev) | `^4.14.1` | `ui-cutover.md` L79, L200 | P6 E2E |

Version pin note: the plan text pins `mantine-contextmenu` 9.9.0; npm resolved 9.9.1 (same major, current). Every other pin matches the plan text.

`use-sync-external-store` is a zustand dependency and resolves at 1.7.0; no explicit pin is added (foundation risk row L852 only applies if it were a missing peer).

---

## 3. Correctly absent (no action)

| Package | Why absent |
|---|---|
| `@mantine/tiptap` | spec 0.4 L153: only "if a rich field is required"; none exists |
| `@dnd-kit/core` | spec 0.4 L158: deferred, not v1 |
| `@gfazioli/mantine-split-pane` | spec 0.4 L133/L189: explicitly not adopted (one splitter) |
| `use-stick-to-bottom` | `ui-chat-stream.md` L602: evaluated and rejected for the ~60-line scroll controller that owns `scrollTop` |
| `shared-zustand` | `ui-remaining-surfaces.md` L319: rejected (361 KB) |
| `zustand-sync-tabs` | `ui-remaining-surfaces.md` L319: spike-only, P5, never on durable rows |
| `streamdown` | spec 0.1 L33: requires Tailwind |

---

## 4. Findings and remediation

| # | Finding | Evidence | Replacement | State |
|---|---|---|---|---|
| 1 | P4A draft baseline compared values with `deepEqual`; `@mantine/form` was named as the only dirty source | `editor/draft-store.ts`, editor 2.1 L38, E-03 | `useForm` per surface, `form.isDirty(channelId)` as the only dirty source; the store mirrors the verdict for host transfer and the registry predicate | DONE |
| 2 | P4A collection list pane was a CSS grid track, not the specified Splitter pane | `collections/collection-workspace.tsx`; editor 6; spec 0.4 L132 | `Splitter` + `Splitter.Pane`, min 200 / max 380 / default `clamp(220px,20-22% of the workspace,320px)`, controlled all-px sizes via `shell/split-guard.ts` `toPixels`, container-query switch kept, handle hidden in compact mode | DONE (46 collection tests) |
| 3 | P4A re-implemented debounce | `collections/collection-list.tsx` | `useDebouncedValue` from `@mantine/hooks` inside `useDebouncedQuery`; 150 ms and one-commit-per-window behaviour unchanged | DONE |
| 4 | P3A never built the code-block bridge; fenced blocks fell through to `<pre>` | `chat/stream/markdown-stream.tsx`; foundation L311; spec 0.1 L33 | `chat/stream/code-block.tsx`: `React.lazy` import of `@mantine/code-highlight` + `styles.layer.css`, `plainTextAdapter` (no shiki/highlight.js dependency), `Code` for inline, `<pre>` override so the block is not nested; `MantineProvider` is required by the extension and always mounted | DONE (195 stream tests; lazy chunk 157 kB in an isolated entry build) |
| 5 | P2 named the `mantine-contextmenu` CSS layer but no module imported the stylesheet (package absent) | `design/layers.css` L3; foundation L310 | unconditional `mantine-contextmenu/styles.layer.css` import in `main.ts`; provider still mounted per screen only (F-10a); `design/layers.test.ts` asserts the order, the import list, and that no provider is mounted at entry | DONE (layer now populated in the built CSS) |
| 6 | P2 hand-rolled the Mantine 10-shade accent ramp and soft variant | `design/theme-adapter.ts` (`parseHex`/`toHex`/`mix`/`accentShades`) | `generateColors` from `@mantine/colors-generator`, validated seed with a shipped fallback, primary index (5 dark / 6 light) pinned to the accent itself, 12% alpha wash retained | DONE; trade-off: both primary indices are pinned, so a dark filled hover shares the accent and does not darken (recorded in foundation 6.3) |
| 7 | P3 hand-rolled clipboard state in two components while core `CopyButton` is already used elsewhere | `jobs/job-card.tsx`, `chat/stream/message-card.tsx` | Mantine `CopyButton`; imperative `chat/host/actions.ts` stays | DONE (1250+ tests green) |
| 8 | P1 never implemented the locked router; `bootstrapHost`'s final "router" step was missing, so history/back/forward and route blocking did not exist | `ui-host.md` L72, 7 L163, status L518/L529; `host/url.ts` | `host/router.tsx` (TanStack Router, `basepath`, `history.block`), route tree for the five grammars, `registerNavigationBlocker`; settings/library ids validated against the P4A tab map and replaced to `/` until their hosts exist; the legacy popout `?chat=` rewrite is scoped so popouts stop bouncing; `editor/leave-guard.ts` registers the blocker and `main.ts` installs it after the router exists, so close paths 3/4/5 are live | DONE (127 files / 1301 tests) |

### Preventive gates added

| Gate | What it catches |
|---|---|
| `app-react/tsconfig.json` now sets `noUnusedLocals` + `noUnusedParameters` (the Lit tree already did, the React tree did not) | an installed-but-unused package import, and dead helpers left behind after a library migration (`build:react` runs `tsc -p app-react`, so the gate is part of the build) |
| `design/layers.test.ts` asserts the CSS layer order, the full sheet import list, and that no F-10a provider is mounted at entry | a named layer existing in name only |
| `ui-dependency-audit.md` section 5 adds `npm ls` (no missing peer) and the lockfile to the closure gate | a package installed in `node_modules` but absent from the manifest, or a peer split |
| Entry-size baseline recorded: `react/assets/index-*.js` 765.05 kB / 245.52 kB gzip (was 395.45 / 124.50 before the router + `@mantine/form`). TanStack Router core is the delta; no recharts/shiki/tiptap/embla/dayjs appear in the artifact | a future dependency pulled into the entry by accident |

### Not defects (verified intentional)

| Item | Why it stands |
|---|---|
| `host/ui-state-client.ts` `deepEqual` | framework-free transport contract stated in its header; the editor no longer uses it for dirty |
| `shell/split-workspace.tsx` | thin wrapper over Mantine `Splitter` with controlled all-px sizes (P2 F-06, U-1 resolved) |
| `shell/overflow-toolbar.tsx` | required `Group` + `OverflowList` exactly as F-09 requires |
| `shell/key-scope.ts`, `shell/overlay-stack.ts`, `shell/tabs/registry.ts`, `windows/window-manager.ts`, sealed-turn virtualizer, `party-stream-parser.ts`, `design/theme-adapter.ts` shape | must-build list (spec 0.4 L160-177) and P2 contracts |
| `chat/stream/use-stream-scroll.ts` | P3A's chosen 60-line controller (spec 0.4 L157 alternative) |
| `shell/menu.test.tsx` "hand-rolled windowed list" | test fixture simulating virtualizer recycle, not product code |
| `chat/composer/use-autosize.ts` | P3B's documented content-height + 30dvh model; `useTextareaAutosize` is a candidate only if that model is retired |

---

## 5. Verification

Per-item scoped runs are in each remediation brief. The gate for closing this page:

```powershell
cd webui
cmd /c npx tsc -p app-react/tsconfig.json --noEmit
cmd /c npm run test:react
cmd /c npm run build:react
cd ..\server
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go build ./...; go vet ./...; go test ./src/storage/... ./src/user/...
go run ./cmd/docsgen -root .. -check
cd ..; git status --porcelain webui/app; pwsh scripts/check-turnflow-ids.ps1 -RequireTs
```

Additionally, for this page only: `npm ls` must show no missing peer, and `package-lock.json` must be committed with `webui/package.json`.

---

## 6. Parallel-session handoff

Copy-paste for a fresh session that validates the earlier phases independently:

```text
@docs/plans/ui-dependency-audit.md @docs/plans/ui-design-spec.md (0.1, 0.4) @docs/plans/ui-foundation.md (4, F-09/F-10a, 310-311) @docs/plans/ui-host.md (7)

Verification-only session. Do not redesign anything.

1. Re-run the three audit passes from ui-dependency-audit.md section 1 and diff the result against sections 2-4. Report any package named by a plan that is absent from webui/package.json, any plan-named package with zero imports, and any component that hand-rolls a Mantine v9 core/extension primitive (comparison, fuzzy search, virtualization, panes, scroll, dates, color ramps, clipboard, upload, code/rich text, tables, charts, inputs).
2. Check each row of section 4 with the commands in section 5; a row that regressed is a blocker, not a nit.
3. Confirm the P1 router (row 8) is mounted from main.ts with basepath = import.meta.env.BASE_URL minus the trailing slash, that normalizeLegacyRoute runs once before mount, and that a registered navigation blocker can cancel back/forward with the URL unchanged (close paths 3/4/5 in ui-editor-shell.md 4.7).
4. Confirm the must-build list is still the only bespoke surface: report any new module that duplicates Splitter, OverflowList, Split/Window chrome, Spotlight, Modals, Notifications, Splitter panes, Menu/Popover, CopyButton, or @mantine/form dirty/validation.
5. Leave P4B/P5/P6 work untouched; this session only proves the dependency and reuse contracts hold.
```

Next implementation sessions after this page closes:

- **P4A Phase 2** (settings pages, `settings-page.tsx`, channels, theme variants) now has the router and the full extension set; it must consume `CodeHighlight`/`JsonViewer`, `Splitter`, `CopyButton`, and `@mantine/form` rather than introducing anything new.
- **P4B** consumes `mantine-datatable`/`Splitter`/`Tree`-style panes and `@mantine/dropzone`; no new runtime dependency is authorized.
- **P5** consumes `@mantine/lightbox`, `@mantine/charts`, `@mantine/emoji`, lazy `CodeHighlight`/`JsonViewer`.

---

## 7. Re-audit 2026-12-13 (verification only, no remediation)

Section 1's three passes were re-run against the working tree. No row in sections 2-4 regressed; every section 5 command passes.

| Pass | Re-run result | Delta vs sections 2-4 |
|---|---|---|
| 1 Named-package inventory (the 14 docs in section 1) | 23 distinct package ids plus 8 bare names are named; `webui/package.json` carries every non-deferred one | none missing; one addition already recorded (`@tanstack/react-router`, named as "TanStack Router" at `ui-host.md` L72/7 L163) |
| 2 Installed vs imported (`app-react/src` and the Lit `app/`) | every bare specifier resolves to a declared dependency; no `node_modules/...` path; the Lit tree imports no Mantine/React package; `package.json` and `package-lock.json` are both tracked and modified together | no phantom import, no manifest gap |
| 3 Hand-rolled primitive sweep (comparison, fuzzy search, virtualization, panes/drag/resize, scroll, dates, color ramps, clipboard, upload, code/rich text, tables/charts, inputs, overlays) | clean in 11 of 12 categories; the two notes below are documentation-level | one nit (dates), one doc drift (lightbox sheet) |

### Declared with zero imports (expected, not defects)

A package installed ahead of its owning phase is a defect only when that phase ships. Each row's first consumer is the section 2 consumer column.

| Package | Import today | First owner |
|---|---|---|
| `@mantine/dates` | none | first date field, P4B |
| `@mantine/charts` | none | P5 diagnostics |
| `@mantine/dropzone` | none | P4B/P5 upload |
| `@mantine/emoji` | none | P4B/P5 pickers |
| `@mantine/lightbox` | none | P5 media |
| `mantine-datatable` | none | none -- P4B shipped `CollectionWorkspace`, no table; R4 of [ui-integration-remediation.md](ui-integration-remediation.md) decides drop vs a named P5 consumer |
| `mantine-contextmenu` | css sheet only (`main.ts:8`) | F-10a; provider is not mounted at entry (`design/layers.test.ts:53-55`) and no screen mounts it either -- right-click is core `Menu.ContextMenu` (`shell/menu.tsx:165`); R4 decides retire vs adopt |
| `@axe-core/playwright` (dev) | none | P6 E2E |

### Notes recorded by this re-audit (no code change authorized here)

- **Lightbox sheet drift.** `ui-foundation.md` 6.5 L305 lists `@mantine/lightbox/styles.layer.css` in the entry import block; `main.ts:6-14` does not import it, and the built entry carries no embla. L305 describes the eventual sheet set, not the current one; when P5 lands, lightbox CSS follows L311's lazy-CSS rule (imported by the component that opens it), not the entry.
- **Dates.** `chat/stream/message-card.tsx:103-108` formats a timestamp with native `Date`. `@mantine/dates` ships pickers/calendars and no formatter, so this is not a policy breach and is the reason the package has zero imports today; no action.
- **Autosize.** `chat/composer/use-autosize.ts` stays the pre-adjudicated P3B content-height + 30dvh model ("Not defects"); the sweep flag was informational and does not reopen it.
- **Discard path.** `editor/draft-controller.ts:779-782` restores values through `setFieldValue` and re-reads `isDirty` instead of calling `resetDirty` (never called anywhere under `src`). Row 1's contract is "`form.isDirty(channelId)` is the only dirty source", which holds; `editor/` has no field-by-field comparison and `collections/` has no dirty verdict at all.

### Gate (section 5), 2026-12-13

| Step | Command | Result | Key numbers |
|---|---|---|---|
| A1 | `npx tsc -p app-react/tsconfig.json --noEmit` | PASS | no diagnostics |
| A2 | `npm run test:react` | PASS | 127/127 files, 1301/1301 tests; collections 5 files / 46 tests (row 2); stream 195 (row 4); `host/router` 21, `editor/leave-guard` 30 (row 8) |
| A3 | `npm run build:react` | PASS | `index-*.js` 765.04 kB / 245.52 kB gzip vs baseline 765.05 / 245.52; one JS and one CSS chunk, so no recharts/embla/shiki/tiptap/dayjs chunk exists |
| A4 | `npm ls --all`, `npm ls --depth=0` | PASS | no missing peer; only optional platform binaries unmet |
| A5 | `git status webui/package.json webui/package-lock.json` | PASS | both tracked, both modified in one commit |
| B6-B7 | `go build ./...`, `go vet ./...` | PASS | clean |
| B8 | `go test ./src/storage/... ./src/user/...` | PASS | `src/storage` 3.600s, `src/user` 1.961s (`-count=1`) |
| B9 | `go run ./cmd/docsgen -root .. -check` | PASS | `docs: up to date`, curated checks passed |
| C10 | `git status --porcelain webui/app` | PASS | empty (Lit tree untouched) |
| C11 | `pwsh scripts/check-turnflow-ids.ps1 -RequireTs` | PASS | `model=25 go=25 ts=25` |

**Row 8 router, re-confirmed.** `main.ts:103` calls `mountRouter` inside `bootstrapHost`'s mount step; `routerBasePath` (`host/router.tsx:41-44`) trims `import.meta.env.BASE_URL` trailing slashes; `host-boot.ts:230-238` runs `normalizeLegacyRoute` once before the mount and `router.test.tsx:342-378` asserts exactly one `replaceState` plus a no-op second pass; a registered blocker cancels Back/Forward with the URL unchanged and passes through after release (`router.test.tsx:256-285`, `editor/leave-guard.test.tsx:684-708`).

**Must-build list, re-confirmed.** One implementation per family: `Splitter` (`shell/split-workspace.tsx`, `collections/collection-workspace.tsx`), `OverflowList` (`shell/overflow-toolbar.tsx`, `shell/tabs/tab-strip.tsx`), `@mantine/modals` (`shell/dialogs.tsx`), `@mantine/spotlight` (`shell/spotlight.tsx`), `@mantine/notifications` (`design/notifications.tsx`), `Menu`/`Menu.ContextMenu` (`shell/menu.tsx`), `CopyButton` (`jobs/job-card.tsx`, `chat/stream/message-card.tsx`, `chat/composer/composer.tsx`, `panels/state-blocks.tsx`), `Window.Group` (`windows/window-host.tsx`), `@mantine/form` (`editor/draft-controller.ts`). The only bespoke logic left is the must-build list itself (`window-manager`, tab registry, key scope, overlay stack, stream scroll controller).

**Outstanding risk.** The shipped artifact cannot prove row 4's lazy split: the only production entry into `chat/stream` is the DEV-only kitchen sink, so no code-highlight chunk appears in an entry build. Cite the split only from an isolated entry build; do not treat the entry-size baseline as evidence of it. That is planned, not a defect: page assembly is P5's (`ui-composer-jobs.md` L638/L659/L723: "ChatStreamHost has no production mount ... page assembly stays P5's"; `AppProviders` carries no `QueryClientProvider` until P5 composes it), so an entry build renders the shell with an empty center until then.

