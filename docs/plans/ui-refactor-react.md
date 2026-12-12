# WebUI framework refactor: Lit -> Vite + React 19 (D-167) - issue capture

**Status:** HISTORICAL / SUPERSEDED for decisions (2026-12-11). Keep this page as the original issue record and reporter notes. Every decision and open question below is superseded by [ui-integration-lock.md](ui-integration-lock.md), the design contract [ui-design-spec.md](ui-design-spec.md), and [ui-refactor-roadmap.md](ui-refactor-roadmap.md). Do not re-litigate this page.

Settings IA target for the same redesign is [settings-ia-reorg.md](settings-ia-reorg.md) (D-170); layout and pending-change contract is [ui-layout-save-state.md](ui-layout-save-state.md) (D-166). Do not re-design those twice.

## Reporter decisions

### Original report (2026-12-08)

- Replace the current UI stack with Vite + Vue 3 + Vue Router + "OpenVue" + Pinia.
- Guided mode creation input and generated output must not overlap; it needs a split view/section.
- Create a new UI folder for the replacement and keep the existing default UI in place, deprecated, until the new one is ready.

### Amendment (2026-12-09) - supersedes the framework line only

- Framework: **React 19 + Vite + TypeScript**.
- UI suite: **Mantine v7+**.
- State: **Zustand** for client/UI state; **TanStack Query** for server state.
- Motive given: better multi-window support.
- Consider **Connect-Go** on the server for typed RPC (see transport section).
- Vue 3, Vue Router, Pinia, and "OpenVue" are withdrawn. The OpenVue ambiguity is therefore closed: there is no package to identify and no substitute is needed.
- Guides that the rewrite must implement rather than re-invent: D-166 layout/dirty-state contract and D-170 settings IA.

## Locked vs open

Historical snapshot (2026-12-09); the resolved contract is the design spec. Parallel folder is confirmed, theme mapping is option A, the router is TanStack, and Connect-Go stays deferred. The table below is retained as the issue record.

| Item | State | Value / note |
|---|---|---|
| Framework | LOCKED | React 19 + Vite + TypeScript |
| Component suite | LOCKED (product choice) | Mantine v7+; token reconciliation is open (below) |
| Client state | LOCKED | Zustand |
| Server state | LOCKED | TanStack Query |
| Server transport | LEAD | Connect-Go under evaluation; not authorized |
| Router | LOCKED | TanStack Router |
| Parallel folder vs in-place | OPEN | reporter prefers a parallel folder; conflicts with the one-bundle invariant |
| Theme contract | OPEN | Mantine theme vs existing `--ui-*` contract |

## Server reality check (verified 2026-12-09)

- The server is plain `net/http` + Go 1.22 method/path patterns on one `http.ServeMux`; no gRPC, protobuf, Connect, chi, or gin anywhere (`server/src/httpapi/httpapi.go:112-296`, `dispatch.go:67-83`).
- Auth and space opening happen once in `globalHandlers.ServeHTTP` (`dispatch.go:105-146`); app routes never re-authenticate. Admin gating is `globalHandlers.adminOnly` (`auth_routes.go:290-309`).
- A duplicate path-only mux (`h.appMatcher`, `dispatch.go:74-75`) classifies app paths; anything unknown falls through to the static `GET /` file server.
- `docsgen` builds `docs/generated/routes.md` by AST-scanning `server/src/httpapi` for `Handle`/`HandleFunc` calls with a string-literal first argument (`server/cmd/docsgen/main.go:399-400`, `:447-502`) and hard-fails on zero routes. `api-requests.md` scans `route(...)` handlers in the same directory (`cmd/docsgen/types.go`).
- Consequence: Connect handlers registered in a different package or with a non-literal pattern will be absent from generated docs and the `-check` gate will not notice the omission.

## Framework decision consequences

### Multi-window reality check

- React does not provide multi-window capability. The current feature is the `?window=` machinery, one bundle rendering every window kind, plus `BroadcastChannel` and REST id re-reads (`docs/subsystems/ui.md:22-24,31`). User NOTE: This is completely wrong. See createPortal or react-new-window and unified state/event handling. "Multi-window capability: Supported via React createPortal (same-thread popouts sharing Zustand/TanStack Query state) + stylesheet cloning for Mantine; BroadcastChannel sync if using isolated tabs/processes."
- "Better multi-window support" must be made concrete before it justifies the rewrite: which window kinds, what state sync, what sizing/restore behavior. Otherwise the same machinery is being ported, not improved.
- The one-bundle invariant still binds the React app: no second mobile bundle, no second window bundle (`docs/subsystems/ui.md:48`).

### Mantine vs the `--ui-*` contract

`docs/subsystems/ui-styling.md` fixes one token path: `sharedStyles` fallbacks -> `UI_DEFAULTS` -> `user.config.ui` -> document `--ui-*` vars -> semantic tokens, with profile custom CSS capped at 20 KB and shadow-root isolation (`ui-styling.md:39-45`). Mantine ships its own theme and CSS variables. Options:

- **(A) Map Mantine theme to `--ui-*`** (recommended): build one Mantine theme from `UiConfig` and keep `--ui-*` as the source of truth. Preserves presets, profile custom CSS, and the Appearance controls.
- (B) Adopt Mantine tokens and migrate `--ui-*` consumers: breaks profile custom CSS and the documented token path, needs its own doc rewrite.
- (C) Hybrid: Mantine for control internals, `--ui-*` for layout/colors; risks two palettes, which `ui-styling.md:45` bans.

Resolved: option A (per-scheme palettes -> Mantine theme + `--ui-*` aliases through `theme/active`) is the design contract; not open.

### Routing

- Preserve route precedence `?window=` > `?chat=` > landing, `?landing=1`, master-only URL history, and child-window sizes (`router.ts`, `state/windowing.ts`; `ui.md:22`).
- Recommendation: TanStack Router (typed routes, pairs with TanStack Query, no second data layer). React Router is acceptable but adds a parallel loader/state concept.
- Server-side history-mode fallback is still an open question; the server currently serves static `GET /` and unknown app paths fall through to it.

### State ownership

- Zustand replaces the per-screen Lit state modules for UI state; TanStack Query replaces hand-rolled REST fetch/caching (`state/store.ts`, `state/defaults.ts`, `state/preference-store.ts`).
- The server stays authoritative: `user.config` is the profile source, `GET /profile/effective` is the one inherited-value read, localStorage remains an optional offline mirror (`ui.md:24,52`; `configuration-owners.md:59`).
- Do not create a second resolver or mirror a shipped baseline in the client; TanStack Query caches server answers, it does not compute defaults.
- Cross-window sync must still publish-then-read-by-id and filter self-echoes (`state/sync.ts`, `state/changes.ts`; `ui.md:51`).

### Server transport: Connect-Go (lead, not authorized)

Cost and seams, verified:

- Additive route-wise: a Connect handler can mount in `MountGlobal` beside the existing mux, but it would bypass `ServeHTTP`'s auth / step-up / space-open path unless wrapped.
- Two shapes:
  - (a) **Wrapped Connect handler**: one `/rpc/` mount with middleware reusing `Wrap` (`httpapi/middleware.go:17-50`) plus an auth + `Spaces.Get` + `BeginUse` step that builds `DepsFromSpace` per request. Recommended: one auth path, no duplicate resolver.
  - (b) Teach the dispatcher/`appMatcher` about Connect patterns. Higher blast radius; risks a second auth path.
- Do not convert existing handlers. REST stays the contract for the Lit app and for external clients until 1.0.
- Docsgen must learn protobuf/Connect services before the transport ships, or `routes.md` / `api-requests.md` silently lose coverage.
- Open: whether the React client targets Connect for new surfaces only, or all calls; whether generated TS clients replace `api/client.ts`; versioning policy for RPC (HTTP routes stay unversioned until an external API client exists).

## Current state (docs-verified, code unverified)

- Current stack is fixed by invariants that this item would break:
  - "One Vite + TypeScript + Lit bundle" (`docs/subsystems/ui.md:18`).
  - "One bundle; no second mobile or window bundle" (`docs/subsystems/ui.md:48`).
  - `webui/` is a Lit SPA (`docs/ARCHITECTURE.md:5`).
- A parallel-folder approach directly contradicts the single-bundle invariant, so either the invariant is amended with a stated deprecation window, or the replacement happens in place. This is still the first decision.
- Guided mode already has a dual-panel wizard and a draft store (`docs/subsystems/guided.md:9,18`, `GuidedDraftStore`); the overlap complaint is layout, not missing state.
- Build, docs, and tests are coupled to the current UI:
  - generated component and test inventories (`docs/generated/ui-components.md`, `docs/generated/tests.md`) are docsgen output walked from WebUI sources;
  - the router lives at `webui/app/src/router.ts`; settings tab ids are duplicated in `settings-tabs.ts`, `router.ts`, and `state/windowing.ts`;
  - an advisory E2E job exists but does not gate PRs (`D-010`).
- Settings surfaces that the rewrite must carry are enumerated in [settings-ia-reorg.md](settings-ia-reorg.md); the layout contract is [ui-layout-save-state.md](ui-layout-save-state.md).

## Invariant amendments (draft, apply in the phase that lands React)

- `docs/subsystems/ui.md:18`: "One Vite + TypeScript + Lit bundle" -> "One Vite + TypeScript + React bundle".
- `docs/subsystems/ui.md:48`: keep "one bundle" binding; if a parallel folder is used during migration, add one sentence: a second build target may exist only during the D-167 migration and must not ship once React reaches parity; delete the Lit bundle in the cutover change.
- `docs/ARCHITECTURE.md:5`: "Lit frontend" -> "React frontend"; update the boundary diagram's `browser (Lit SPA ...)` label at `:10`.
- `docs/subsystems/ui-styling.md`: state the chosen Mantine/`--ui-*` reconciliation; keep the no-second-palette invariant.
- `docs/subsystems/ui.md` ownership table rows for router/state/API client must name the new modules; docsgen must be taught before the new files exist, or generated docs go stale silently.

## Migration shape

Recommendation: design contract first, then vertical slices by route, chat first.

- Phase 0: lock D-166 zones, D-170 settings IA, and the Mantine/token decision. No React code.
- Phase 1: shell - boot/auth, route precedence, child windows, theme application, API client + Query provider.
- Phase 2: chat flow parity (workspace, composer, streaming, current turn, history window).
- Phase 3: settings and libraries, using the D-170 IA and the shared editor shell.
- Phase 4: guided window, E2E parity, and the one-way cutover runbook (no rollback path).
- Each phase must keep the shipped UI functional; never delete `webui/app` in the phase that starts the new folder.
- Prefer lift-and-shift for framework-agnostic slices (pure render functions, formatters, route types) and rebuild state ownership rather than porting Lit stores; Pinia/Vue was the original framing, the React equivalent is Zustand + Query.

## Open questions (historical; resolved by the design spec and roadmap)

- Parallel `webui-react/` with a runtime/build toggle, or in-place replacement? How is "deprecated but working" operated: separate build target, separate port, separate packaged binary?
- Who signs off on the invariant wording change, and in which phase?
- Router: TanStack Router vs React Router; history-mode fallback and deep links to settings tabs. User note: Use TanStack Router.
- Mantine theme mapping (A/B/C) and custom-CSS compatibility.
- Connect-Go shape (a)/(b), surface coverage, docsgen support, and versioning policy.
- Docsgen and E2E: what must be taught about a second UI so generated docs and the E2E harness do not silently degrade?
- Guided split view: implement once in React after the shell lands, or a stopgap in Lit? Recommendation: spec now, implement once in React; do not build it twice.
- Parity gate: exact list of features/windows that must work before Lit is marked deprecated.

## Constraints

- No big-bang cutover: both UIs operable at once, or the replacement ships with full parity in one release. User note: Not really, it almost a big bang cutover, but the legacy default is kept just in case as reference until I decide the new interface is good enough.
- Do not delete `webui/app` in the phase that starts the new folder.
- Do not weaken the one-bundle invariant silently; amend the doc in the phase that introduces a second bundle.
- Design-contract work from D-166 and D-170 is the target of the rewrite, not re-implemented twice.
- No second palette, no second resolver, no second auth path.

## Acceptance sketch (draft)

- A new UI folder builds and serves a React 19 + Vite + TypeScript app with feature parity for the core chat flow before the Lit UI is marked deprecated.
- Zustand/Query own state per the documented split; the server remains authoritative.
- Guided mode renders as a real split view with input and output in separate regions.
- Settings follow the D-170 IA; collection editors follow the D-166/D-170 scalable pattern.
- Docs invariants and `ARCHITECTURE.md` updated in the same change; no stale "Lit SPA" claims; docsgen covers the new files and any Connect surface.
- A written one-way cutover procedure (no rollback path; recovery is a rebuild).

## Next step (exploration brief)

- `webui/app`: entrypoint, router, store layer, server-push transport, child-window and mobile handling, build config, static embed.
- Coupling points: docsgen inputs (`ui-components`, `tests`, `routes`), E2E harness, packaging scripts, static asset serving.
- Exact cost of the second-bundle path (build, embed, serve) versus in-place replacement.
- Connect-Go spike: one read-only endpoint behind a wrapped handler, auth/space-open reuse, generated TS client, docsgen impact.


## Notes

- I feel like you are forgetting the UI should be a pluggable multi-UI manager. Each FOLDER is a seperate UI interface. A UI switch IS disruptive and basically a full refresh page load based on index.html entrypoints. The URL Literally set as <listen>/<ui_folder_name>/ (where ui_folder_name = default if not defined)