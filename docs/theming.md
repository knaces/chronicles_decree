# Theming and style layers

**Start here before styling a screen or adding a token.** The theme is one
document-level `--ui-*` contract that every shadow root inherits. Do not
introduce a second palette, scale, or per-screen CSS variable set.

**See also:** [ui-components.md](ui-components.md) for the component catalog and
`?window=ui-kit` for the living reference.

## The token pipeline

```
state/ui.ts (UiConfig, UI_PRESETS, custom CSS)
        │  applyUi()
        ▼
:root { --ui-bg, --ui-space-1…, --ui-radius…, --ui-font…, … }
        │  inherited by every shadow root
        ▼
sharedStyles :host {
  --bg: var(--ui-bg, #14161a);
  --space-1: var(--ui-space-1, 4px);
  --radius: var(--ui-radius, 6px);
  --font-body: var(--ui-font-body, 14px);
  …
}
        │  component CSS uses the semantic token
        ▼
var(--space-2), var(--radius-lg), var(--accent), var(--muted), …
```

`sharedStyles` supplies the dark default as the fallback. A profile override
only changes the `--ui-*` document values; the component fallbacks remain the
shipped default.

## Tokens

| Group | Tokens | Notes |
|---|---|---|
| Color | `--bg`, `--panel`, `--panel-raised`, `--border`, `--border-strong`, `--text`/`--fg`, `--muted`, `--accent`, `--accent-soft`, `--danger`, `--success`, `--dialogue`, `--action` | `--action` is empty by default and inherits `--muted`. `--dialogue` is the prose dialogue color. `--accent-soft` is derived from the accent. |
| Spacing | `--space-1`…`--space-5` | 4/8/12/16/24 px at a spacing multiplier of 1. |
| Radius | `--radius-sm`, `--radius`, `--radius-lg`, `--radius-pill` | `sm`/`lg` are derived from the base radius. |
| Type | `--font-body`, `--font-label`, `--font-hint`, `--font-title` | Body font size drives the other three. |
| Controls | `--control-h`, `--control-h-sm`, `--textarea-max-h` | Textareas grow with `field-sizing: content` up to `--textarea-max-h` (420px), then scroll. Do not add per-field resize code. |
| Focus/state | `--ring`, `--disabled` | Focus ring and disabled opacity. |

Screens derive exact spacing/typography from these tokens. Off-scale pixel
values are allowed only where the scale has no step; document them locally.

## Style layers

| Layer | File | Contains | Use for |
|---|---|---|---|
| Base | `components/ui/styles.ts` `sharedStyles` | Theme tokens, native button/input/textarea/select base, focus, code, headings, `.panel`/`.muted` | Every component |
| UI primitives | `styles.ts` `uiStyles` | `.stack`, `.grid`, `.field`, `.check`, `.section`, `.badge`, `.actions`, `.hint`, `.row`, tabs/checkbox primitives | Editors, settings, libraries |
| Library | `styles.ts` `libraryStyles` | `.sidebar`, `.detail`, `.row`, pick-panel/sidebar layout | `library-shell` and the guided master-detail (historical) |
| Forms | `styles.ts` `formStyles` | Legacy labelled controls/grids/fieldsets/status lines | Older settings screens; prefer `uiStyles` for new work |
| Screen-local | component `css` | Layout specific to that screen | Only layout; no new palette/scale |

Settings screens compose `sharedStyles` + `uiStyles`; they may use native
`<fieldset>`/`<legend>`. Avoid copying `.hint`, `.row`, `.actions`, or field
styles into a screen.

## Profile theme configuration

`state/ui.ts` owns `UiConfig`:

- `fontBody` (11–22 px), `lineHeight` (0 = browser default), `spacing`
  (0.75–1.35), `radius` (0–16 px).
- Colors: bg, panel, panel raised, border, border strong, text, muted, accent,
  danger, success, dialogue, action.
- `customCss` (≤20 KB), applied after the token theme.

`applyUi` writes `--ui-*` custom properties to a document `<style>` and the
custom CSS to a second `<style>` after it, so custom rules can override tokens.
`UI_PRESETS` ships **dark**, **light**, and **contrast** palettes; typography
and density stay whatever the profile chose. `settings-appearance` edits the
config, previews immediately, debounces saves, and resets to the shipped
palette. `UI_CHANGED` relays changes to other windows.

Per-profile persistence: `user.config.ui`, via `state/ui.ts` and the shared
profile cache. localStorage is only an offline mirror.

## Shadow DOM and custom CSS

Screens live in shadow roots. Profile `customCss` can target the document and
the `--ui-*` variables, but not a shadow root's internals. Expose anything the
theme must reach as a token; do not add `::part` haphazardly. Component-local
CSS may read tokens but must not define a parallel token set.

## Adding a configurable token

1. Add the fallback to `sharedStyles :host` (and a semantic alias if useful).
2. Add the field to `UiConfig`, `UI_DEFAULTS`, `normalizeUi`, `toWire`,
   `applyUi`, and the `settings-appearance` control.
3. If it is a palette color, add it to `UI_PRESETS` (dark/light/contrast).
4. Document it in the token table above.
5. Add/adjust a `ui-kit` example and a state/theme test.
6. Do not persist the token anywhere else; one config path.

## Common mistakes

- Hardcoding `#1d2026` or `12px` instead of `var(--panel)`/`var(--space-3)`.
- Adding a second `.field`/`.actions`/`.hint` block in a screen.
- A fixed textarea height where `field-sizing` + `--textarea-max-h` works.
- A modal `position: fixed` overlay outside `ui-dialog`.
- A new listbox instead of `ui-select`/`ui-multiselect`/`pick-panel`.
- A per-screen spacing scale or palette.
- Styling a virtualized row template from the owner's CSS; the row component
  must own its styles because it renders inside the virtual list's shadow root.

## Verification

- `?window=ui-kit` renders the reference page.
- `npm test` covers theme normalization/apply and the shared controls.
- `npm run lint:unused` and `npm run build` must pass.
- `scripts/docs.ps1 -Check` must stay clean.
