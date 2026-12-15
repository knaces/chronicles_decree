# UI styling

## Status

current

## Scope

Design tokens, document theme application, style layers, and profile custom CSS.
Component behavior and routing are [ui.md](ui.md); `components/ui` files are listed in [ui-components.md](../generated/ui-components.md).

## Owners

`components/ui/styles.ts` (`sharedStyles`, `uiStyles`, `formStyles`, `libraryStyles`), `state/ui.ts` (`UiConfig`, presets, apply/persist), `webui/app/index.html` (document background and install metadata).

## Overview

The theme is one document-level `--ui-*` contract inherited by every shadow root; `sharedStyles` supplies shipped fallbacks and a profile override changes only the document values.

## Precedence

Theme: `sharedStyles` fallbacks -> `UI_DEFAULTS` -> profile `user.config.ui` (normalized) -> `<style id="chronicles-ui-theme">` -> `<style id="chronicles-ui-custom">`.
Layers: `sharedStyles` base -> `uiStyles` layout/fields -> `formStyles`/`libraryStyles` legacy shapes -> component-local CSS for layout only. React: `design/layers.css` declares the order, `main.ts` imports one sheet per layer, and `a11y/reduced-motion.css` adds the one `ui-base` `prefers-reduced-motion` rule (imported after `design/tokens.css`).
Presets: `dark`, `light`, and `contrast` replace colors only; typography, density, and radii stay the profile values.

## Ownership

| Layer | Owner | Contract |
|---|---|---|
| Tokens and base controls | `sharedStyles` | `--ui-*` fallbacks, native control skin, focus ring, `.muted`/`.error`/`.spacer` |
| Layout and fields | `uiStyles` | `.stack`, `.row`, `.grid-*`, `.field`, `.check-row`, `.section`, `.badge`, `.actions` |
| Label-wrapped forms | `formStyles` | label stack, fieldset/legend, two-column grid |
| Master-detail | `libraryStyles` + `library-shell` | sidebar/detail layout for libraries |
| Theme config | `state/ui.ts` | normalize, apply, persist, broadcast `UI_CHANGED` |
| Document shell | `webui/app/index.html` | html/body background and PWA metadata |

## Invariants

- Tokens only: document `--ui-*` vars feed semantic `--bg`/`--space-*`/`--radius*`/`--font-*`; component CSS reads semantic vars.
- Token groups: colors, `--space-1..5`, `--radius-sm|--radius|--radius-lg|--radius-pill`, fonts, control heights, textarea cap, ring, disabled.
- `applyUi` writes the token style first and custom CSS second, so custom rules can override tokens; custom CSS is capped at 20 KB.
- Shadow roots do not leak: custom CSS reaches the document and host elements, not shadow internals; expose a theme hook as a token, not `::part`.
- One token path: fallback in `sharedStyles`, field in `UiConfig`, `UI_DEFAULTS`, `normalizeUi`, `toWire`, `applyUi`, and the Appearance control.
- Textareas grow with `field-sizing: content` up to `--textarea-max-h`; only fixed-height owners opt back in.
- No second palette or spacing scale; a screen composes the four exports and adds layout-only CSS.

## Interface

- `sharedStyles`, `uiStyles`, `formStyles`, `libraryStyles`.
- `UiConfig`, `UI_DEFAULTS`, `UI_PRESETS`, `normalizeUi`, `applyUi`.
- `loadUi`, `reloadUi`, `saveUi`, `resetUi`; `UI_CHANGED` syncs other windows.
- `?window=ui-kit` renders the living reference; Appearance controls live in `components/settings/settings-appearance.ts`.

## Failure modes

- Invalid color or out-of-range value -> normalized to the shipped fallback; a bad theme never blanks a token.
- `lineHeight` 0 -> browser default; nonzero values clamp to the readable range.
- Profile write unavailable -> the applied theme stays for the session and the next save retries; the UI theme has no localStorage mirror.
- Custom CSS cannot pierce a shadow root; a component that needs the hook must read a token.
- Hardcoded colors, off-scale spacing, copied `.field`/`.actions` blocks, and a local `label {}` rule are the drift traps.
- A fixed textarea height or a component-local token set breaks theme propagation and the shared control look.
