# UI layout, action placement, and pending-change state (D-166) - locked contract

Status: LOCKED (D-166, 2026-12-11). The P4A shell, action-region, dirty, and guard decisions in [ui-editor-shell.md](ui-editor-shell.md) 4.1-4.11 are the contract; this page records the reported issues and locked acceptance. No implementation is authorized by this page.

Related redesign items: settings IA and collection-scale editors are [settings-ia-reorg.md](settings-ia-reorg.md) (D-170); integration lock is [ui-integration-lock.md](ui-integration-lock.md), roadmap [ui-refactor-roadmap.md](ui-refactor-roadmap.md), design contract [ui-design-spec.md](ui-design-spec.md). The historical issue record [ui-refactor-react.md](ui-refactor-react.md) is superseded for decisions. This page owns the layout zones, action placement, and dirty-state contract only; do not duplicate the settings scope decisions here.

## Reported issues (2026-12-08)

- Save and other important general buttons are buried at the bottom of a long scrolling page. They must not require scrolling to reach.
- No feedback when there are pending unsaved changes. The UI must state that it needs saving. This is expected to be a standard, system-wide design concept, applied at minimum to universe editing and character editing.
- Characters and universes both render two action bars. This is unexplained wasted space; the point of the second bar is not clear.
- Broad direction for the whole WebUI:
  - use spacing on purpose; no large empty regions unless they divide or group;
  - group related functions, put them in a deliberate order;
  - keep basic actions immediately reachable and move advanced options into collapsed sections or condensed menus;
  - reduce overload instead of exposing everything at once;
  - apply actual design concepts: Gestalt principles (proximity, common region, similarity), visual hierarchy, and consistent primary/secondary action treatment.

## Current state (docs-verified 2026-12-08; editor pages verified in P4A 2.2)

- Settings -> Connections already has an in-progress editor-shell plan doing part of this: move the `<h3>` and action rows out of form view bodies into one shared shell, `renderEditorShell(title, view, status)`, footer owns submit/delete/test, body-only scroll (`docs/plans/connections.md:140-148`, `:113`). That scope is Connections only - do not assume it generalizes.
- No subsystem doc defines a dirty-state / pending-change / navigation-guard contract; `docs/subsystems/ui.md` invariants do not mention it.
- Generated tests reference a dirty draft surviving store repaints (chat settings), which suggests partial per-view dirty tracking exists, not a shared contract.
- Verified in Settings: no shared editor shell exists. Every tab is its own Lit element with a bespoke `max-width` (640/720/760/820/860/980/1180 across `settings-compression.ts:55`, `settings-defaults.ts:71`, `settings-profile.ts:87`, `settings-images.ts:55`, `settings-scroll.ts:37`, `settings-appearance.ts:45`, `settings-regex.ts:32`).
- Verified duplicate action region: the Profile tab renders its save bar twice, inline at `settings-profile.ts:183-194` and again at `:736-748`.
- Verified mixed save models in one navigation family: Appearance autosaves on a debounce (`settings-appearance.ts:112-127`) while History and Profile use explicit save bars (`settings-history.ts:79-97`); merging tabs (D-170) forces one model.
- Only two partial abstractions exist: `override-views.ts` (`renderOverridePanel`/`renderOverrideField`) driven by `override-domains.ts`, and `party-settings-form` shared by profile and chat. `settings-shared.ts` is the Shared folders tab, not a layout primitive.
- Collection surfaces that show the failure at scale: Quick replies renders every entry as a row with an inline form (`settings-quick-replies.ts:273-373`); Regex renders every rule as a permanently expanded article of about ten inputs (`regex-rules-editor.ts:515-668`). Neither uses `ui-virtual-list` or a master-detail pane. The working reference is Connections (`docs/plans/connections.md:107-148`).
- Character and universe editors were named in the report as double-bar pages and were not inspected in this pass; P4A 2.2 later verified the duplicate bar and the missing footer. The historical note is retained.

## Resolved questions (historical)

All items below are closed by P4A (4.1 shell, 4.2 action region, 4.4 surface identity, 4.6 draft controller, 4.7 close paths, 4.10 token); retained as history.

- Besides Settings -> Profile (verified duplicate), which pages render two action bars? **Resolved:** universe/character libraries and editors (P4A 2.2); one footer per surface (E-01).
- Is there a shared form/editor shell component today, or does each page hand-roll header, body, and footer? **Resolved:** only Connections; P4A builds `EditorShell`.
- Is save whole-form submit or per-section? **Resolved:** channel-based draft with one Save (E-12); no autosave except shell layout and theme preview (4.11).
- Where does dirty state live: per store, per component, or a form controller? **Resolved:** P4A `DraftController` zustand slice keyed by surface/channel (E-03/E-04).
- Navigation behavior on unsaved changes: block with a confirm, block with a "discard/save" sheet, or allow and lose? **Resolved:** one Save/Discard/Stay sheet on all 15 close paths (4.7).
- Which actions are primary per page, and which are advanced? **Resolved:** `ActionRegion` + tab-map `bounds`/commands (4.2, 5.1).
- Scope guard: the framework swap (`D-167`, now React) will rewrite every one of these components. **Resolved:** the contract is implemented once in React; only correctness fixes land in Lit.
- Does the shared shell own the Settings tab chrome and save bar, or only editor bodies? **Resolved:** it owns both (4.1, 5.2).

## Constraints (captured, not authorized)

- No new duplicate action bar may be introduced while consolidating existing ones.
- Sticky/fixed action regions must not cover content or break on narrow viewports.
- Pending-change feedback must derive from real dirty state, not a heuristic such as "a field was focused".
- An unbounded collection must not grow the page: virtualized/searchable list pane plus one detail editor; never always-expanded per-entry forms.
- One save model per navigation family; do not mix autosave and explicit save inside one merged tab.
- Settings chrome (header, tabs, action region) comes from one shell; the current per-tab `max-width` drift is a defect, not a style choice.

## Acceptance (locked)

- One primary action region per page, reachable without scrolling, with save/delete/test grouped by relatedness.
- A clear unsaved-changes indicator and a defined navigation guard, identical in behavior across editors.
- No page renders two competing action bars for the same scope; Settings -> Profile's duplicate save bar is the first fix.
- A short written layout contract (zones: header/identity, primary actions, body sections, advanced disclosure, destructive) that both the current and future UI follow.
- Collection editors (quick replies, regex first) use a virtualized list plus one detail editor and stay usable at 500+ entries without page-length growth.
- Merged tabs (D-170 Chat Config) have one save model and one action region.

## Next (historical exploration brief)

- Inventory every editor page: DOM structure, action bars, save handlers, existing dirty tracking, scroll containers.
- Enumerate shared components versus per-page markup; identify the extraction seam for a single editor shell.
- Record which pages already satisfy the footer/sticky rule so the plan targets only the gaps.
