# Default UI design rules

Roleplay chat and low-latency interaction rules for `ui/default/`. Behavior contracts live in [functional-spec.md](functional-spec.md); implementation architecture in [blueprint.md](blueprint.md).

## Layout and fluid scaling

- **No fixed widths:** never hardcode pixel widths on structural shells or panels; use flex/grid, collapsible sections, or horizontal overflow with sparing relative max-widths.
- **Grid and flex first:** build the primary shell with CSS Grid `minmax()` and `1fr` tracks so panels scale across viewports.
- **Readable measure:** constrain chat text blocks with `max-width: 75ch` to `85ch` inside fluid containers.
- **Fluid reflow:** use `flex-wrap: wrap` and `clamp()` spacing in toolbars/headers so controls wrap instead of truncating.
- **Layout components:** use OpenVue layout components (e.g. `Fluid`) before custom wrappers.

## Information hierarchy and grouping

- **Top-to-bottom priority:** anchor session context (character, persona, model) at top, chat stream in center, primary input at bottom.
- **Group by scope:** global settings (API keys, theme) belong in dedicated app pages; session controls (swipes, active lore, samplers) stay in workspace rails/panels.
- **Front-load core actions:** keep high-frequency chat actions (send, swipe, edit, branch) visible; tuck minor tweaks behind disclosure.
- **Horizontal split for major sections:** use side-by-side columns, panes, and tabs for large equal-weight sections instead of vertical accordions.

## Containers and state persistence

- **Locked viewport shell:** root container is `100dvh` with `overflow: hidden`; only internal regions (stream, drawers/rails, lists) scroll.
- **Shared action region:** one sticky footer per editor/settings surface with dirty indicator, Cancel only when dirty, Save, secondary commands, separated destructive delete, inline error + Retry, and conflict Reload/Overwrite only on 409.
- **Preserve tab/editor state:** switching tabs or collapsing panels never unmounts inputs, resets unsaved changes, or loses scroll position.

## Low-latency interaction

- **Non-blocking UI:** never lock the prompt input or show full-screen spinners during generation; swap Send to Stop / Stop & Send inline; Enter never stops.
- **Zero layout shift:** keep container geometry stable during streaming so adjacent actions do not jump under the cursor.
- **Optimistic mutations:** apply edits, deletes, and branch forks immediately in the UI without confirmation modals or loading states.
