# UI design review: Nuxt UI layout reuse

## Scope and evidence

Design clarification: real browser popouts are independent ordinary Nuxt UI pages over the shared sync layer, not a custom multi-window layout. The review concerns redundant layout wrappers and app-specific in-page panel/split composition only. Dexie is a disposable data/communication mirror; it does not coordinate geometry or layout across windows. Prefer reusing surface content with standard vendor hosts, not a mandatory universal layout shell.

Reviewed the primary app's Nuxt UI guidance, design-system and surface-composition docs, shared container components, and top-level views. Ran the existing `check:design`, `check:vendor`, and `check:allowlist` checks; all pass (0 violations, 0 wrappers). This review is a source-level design audit, not a rendered visual audit.

The repo already has substantial in-progress changes outside this review. No existing UI files were changed as part of this pass.

## Findings

### 1. Shared layout is rebuilt around generic flex containers instead of Nuxt UI page primitives

**Severity: High / broad design-system issue**

`src/components/container/AppContainer.vue` is the common page/panel/dialog/window shell, but its root is a native `section` and it composes custom `ContainerHeader`, `ContainerTabs`, and `ContainerBody`. `ContainerBody.vue` implements scrolling with raw flex/overflow markup. This makes the app's primary layout vocabulary bespoke even though Nuxt UI exposes `Page`, `PageHeader`, `PageBody`, `PageSection`, `PageAside`, `PageColumns`, `PageGrid`, `Main`, and related layout components.

The same approach is repeated by `SplitPaneLayout.vue`, `ListPane.vue`, and `SettingsTabPanel.vue`. These components may still own app-specific behavior (split sizing, pinned footers, surface variants), but the current shell does not establish where Nuxt UI layout primitives should be composed or what vendor behavior is intentionally being replaced. As a result, feature authors can follow the custom skeleton and still bypass the library's layout semantics and responsive defaults.

**Start here:** `ui/nuxtui/src/components/container/AppContainer.vue`, `ContainerBody.vue`, `ContainerHeader.vue`, `SplitPaneLayout.vue`; then `src/views/ChatsView.vue`, `LibraryView.vue`, `ConnectionsView.vue`, and `SettingsView.vue`.

**Recommended follow-up:** prototype one ordinary page (Chats) with Nuxt UI page primitives, keeping only the app-specific shell seams. Compare rendered behavior and slots against the current skeleton, then update the layout contract before migrating other surfaces. Do not mechanically swap tags: panel, dialog, and window hosts have different behavior that may need the existing wrapper.

### 2. Layout primitives and surface skeletons are specified in competing documents

**Severity: High / causes inconsistent implementation choices**

`ui/nuxtui/AGENTS.md` requires Nuxt UI components for controls, content, and layout. `docs/nuxtui.md` is a component index, while `docs/surface-composition.md` mandates bespoke skeletons such as `AppContainer`, `ContainerBody`, `SplitPaneLayout`, and `ListPane`. It does not map these skeletons to the vendor equivalents or state which vendor primitives are forbidden for which host. The resulting ambiguity is especially visible in the page shell: project rules say vendor-first while the composition spec treats the custom shell as canonical.

**Start here:** `ui/nuxtui/docs/nuxtui.md`, `docs/design-system.md` ("Stack and vendor-first rules"), and `docs/surface-composition.md` ("Shared container skull").

**Recommended follow-up:** add a short mapping table to the design-system doc: vendor primitive, app wrapper (if needed), reason for wrapper, and host variants supported. Treat app-specific behavior as a composed extension of the vendor primitive wherever possible. Remove stale/duplicate layout prescriptions after the mapping is agreed.

### 3. Auth and not-found views bypass the shared page shell

**Severity: Medium / inconsistent chrome and responsive behavior**

`src/views/AuthView.vue` and `src/views/NotFoundView.vue` build full-viewport layouts directly with `div` and utility classes, while Chats, Library, Connections, and Settings use `AppContainer`. The auth route may appropriately omit authenticated top-bar chrome, but it still needs a documented vendor-based page/content composition. The not-found route appears to have no equivalent reason to diverge from shared page semantics.

**Start here:** `ui/nuxtui/src/views/AuthView.vue:158` and `NotFoundView.vue:17`.

**Recommended follow-up:** define the unauthenticated/error shell variants and align their page landmark, width, spacing, and small-screen behavior with the shared layout system. Use Nuxt UI page/content primitives or explicitly document why a different primitive is required.

### 4. Responsive layout behavior is mostly encoded as local CSS rather than a vendor layout contract

**Severity: Medium / likely source of visual inconsistency**

The documented breakpoints and behaviors are extensive, but most layout sizing and reflow are expressed through local Tailwind classes and custom resize code. For example, LibraryView switches between an overlaid grid and a custom split pane, while the common page shell has a single/split body switch. These are valid product-specific modes, but there is no shared, vendor-backed contract for how the same content behaves as page, panel, dialog, and popout. That increases the chance of width, overflow, and header/footer differences between hosts.

**Start here:** `ui/nuxtui/src/views/LibraryView.vue:203-283`, `src/components/container/SplitPaneLayout.vue`, and `src/components/container/ContainerBody.vue`.

**Recommended follow-up:** review one surface across wide page, narrow page, panel, dialog, and popout at 320px and 200% zoom. Record the common responsive layout behavior in the component contract and make the other surfaces consume it rather than re-specifying host behavior.

## What passed

- `npm run check:design`: 318 files scanned, 0 violations.
- `npm run check:vendor`: 321 files scanned, 0 violations.
- `npm run check:allowlist`: 0 wrapper files; all allowlisted.

These checks establish token/vendor-wrapper compliance under their current rules. They do not prove that Nuxt UI page/layout components are being reused effectively or that the rendered layouts look consistent.

## Suggested order

1. Resolve the vendor primitive-to-wrapper mapping and the design-doc conflict.
2. Prototype the Chats page shell using the agreed composition and inspect it at desktop/narrow widths.
3. Apply the resulting pattern to Settings and Connections, then Library's special split/narrow flow.
4. Align Auth and Not Found with the documented shell variants.
5. Do a single bounded rendered review across the listed host variants; capture concrete defects before implementation changes.
