import { css } from "lit";

// Shared base styles for the dark default theme.
//
// This is the design-system layer: theme tokens plus the base look of
// native controls. Screens compose it with `uiStyles` for layout/field
// primitives, and with `formStyles` / `libraryStyles` for legacy shapes.
// New UI should take spacing, radii, and control sizing from these tokens
// instead of hard-coding pixel values.
export const sharedStyles = css`
  :host {
    /* theme (document-level --ui-* overrides, see state/ui.ts) */
    --bg: var(--ui-bg, #14161a);    --panel: var(--ui-panel, #1d2026);
    --panel-raised: var(--ui-panel-raised, #232830);
    --border: var(--ui-border, #2c313a);
    --border-strong: var(--ui-border-strong, #3a414d);
    --text: var(--ui-text, #e6e8ec);
    --fg: var(--text);
    --muted: var(--ui-muted, #9aa3b2);
    --accent: var(--ui-accent, #7c9cff);
    --accent-soft: var(--ui-accent-soft, rgba(124, 156, 255, 0.12));
    --danger: var(--ui-danger, #ff6b6b);
    --success: var(--ui-success, #6fbf73);
    --dialogue: var(--ui-dialogue, #d9c48a);
    --action: var(--ui-action, var(--muted));

    /* spacing scale */
    --space-1: var(--ui-space-1, 4px);
    --space-2: var(--ui-space-2, 8px);
    --space-3: var(--ui-space-3, 12px);
    --space-4: var(--ui-space-4, 16px);
    --space-5: var(--ui-space-5, 24px);

    /* radii */
    --radius-sm: var(--ui-radius-sm, 4px);
    --radius: var(--ui-radius, 6px);
    --radius-lg: var(--ui-radius-lg, 8px);
    --radius-pill: 999px;

    /* type scale */
    --font-body: var(--ui-font-body, 14px);
    --font-label: var(--ui-font-label, 12px);
    --font-hint: var(--ui-font-hint, 11px);
    --font-title: var(--ui-font-title, 15px);

    /* controls */
    --control-h: 28px;
    --control-h-sm: 22px;
    /* Textareas size to their content up to this readable cap. */
    --textarea-max-h: var(--ui-textarea-max-h, 420px);
    --ring: var(--ui-ring, 0 0 0 2px rgba(124, 156, 255, 0.35));
    --disabled: 0.45;

    color: var(--text);
    font-family: "Segoe UI", system-ui, sans-serif;
    font-size: var(--font-body);
    line-height: var(--ui-line-height, normal);
  }
  * {
    box-sizing: border-box;
  }
  button {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 4px 10px;
    cursor: pointer;
    font: inherit;
  }
  button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  button:focus-visible {
    outline: none;
    box-shadow: var(--ring);
    border-color: var(--accent);
  }
  button:disabled {
    opacity: var(--disabled);
    cursor: default;
  }
  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #0d1117;
    font-weight: 600;
  }
  button.primary:hover:not(:disabled) {
    filter: brightness(1.08);
  }
  button.danger {
    border-color: var(--danger);
    color: var(--danger);
  }
  button.danger:hover:not(:disabled) {
    background: rgba(255, 107, 107, 0.12);
    border-color: var(--danger);
  }
  button.ghost {
    background: transparent;
    border-color: transparent;
    padding-inline: 6px;
  }
  button.ghost:hover:not(:disabled) {
    background: var(--panel-raised);
    border-color: var(--border);
  }
  input,
  textarea,
  select {
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 5px 8px;
    font: inherit;
  }
  textarea {
    min-height: 3.2em;
    max-height: var(--textarea-max-h);
    overflow-y: auto;
    resize: vertical;
    /* Modern browsers grow the field to its content; max-height keeps long
       entries/JSON from taking over the screen. Components that own a fixed
       height (prompt bar, inline editor) opt back into fixed sizing. */
    field-sizing: content;
  }
  input:focus-visible,
  textarea:focus-visible,
  select:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: var(--ring);
  }
  input:disabled,
  textarea:disabled,
  select:disabled {
    opacity: var(--disabled);
  }
  input[type="checkbox"],
  input[type="radio"] {
    accent-color: var(--accent);
    min-height: 0;
  }
  code {
    background: rgba(255, 255, 255, 0.06);
    border-radius: var(--radius-sm);
    padding: 0 4px;
    font-size: 0.92em;
  }
  a {
    color: var(--accent);
  }
  h1,
  h2,
  h3,
  h4 {
    font-weight: 600;
    line-height: 1.25;
  }
  .panel {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
  }
  /* The one utility trio; screens must not copy these colors/flex into local CSS. */
  .muted {
    color: var(--muted);
  }
  .error {
    color: var(--danger);
  }
  .spacer {
    flex: 1;
    min-width: 0;
  }
`;

// Layout and field primitives shared by editors, settings, and libraries.
// These are CSS classes (not wrapper elements) so native controls keep
// their semantics and form readers keep working.
export const uiStyles = css`
  /* layout */
  .stack {
    display: grid;
    gap: var(--space-2);
    align-content: start;
    min-width: 0;
  }
  .row {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    flex-wrap: wrap;
    min-width: 0;
  }
  .row.tight {
    gap: var(--space-1);
  }
  .grid-2,
  .grid-3 {
    display: grid;
    gap: var(--space-2);
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
    min-width: 0;
  }
  .grid-3 {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .full {
    grid-column: 1 / -1;
  }

  /* fields */
  .field {
    display: grid;
    gap: 2px;
    font-size: var(--font-label);
    min-width: 0;
  }
  .field > span,
  .field-label {
    color: var(--muted);
    font-size: var(--font-label);
  }
  .field > input,
  .field > select,
  .field > textarea {
    width: 100%;
  }
  .hint,
  .field-hint {
    font-size: var(--font-hint);
    color: var(--muted);
    line-height: 1.35;
  }
  .field-error,
  .status-error {
    font-size: var(--font-label);
    color: var(--danger);
  }
  .status-ok {
    font-size: var(--font-label);
    color: var(--success);
  }

  /* checks */
  .check-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--font-label);
    cursor: pointer;
    min-height: var(--control-h-sm);
  }
  .check-row input {
    margin: 0;
  }
  .check-row.disabled {
    opacity: var(--disabled);
    cursor: default;
  }
  .check-grid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
    align-items: center;
  }

  /* sections and trigger groups */
  .section {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    min-width: 0;
  }
  .section-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
  }
  .section-title {
    margin: 0;
    font-size: var(--font-label);
    font-weight: 600;
  }
  .section-body {
    display: grid;
    gap: var(--space-2);
    padding: 10px;
    min-width: 0;
  }
  .group {
    display: grid;
    gap: var(--space-2);
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    min-width: 0;
  }
  .group-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }
  .group-index {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: var(--font-hint);
    font-weight: 600;
    flex: 0 0 auto;
  }
  .group-title {
    font-size: var(--font-label);
    font-weight: 600;
  }
  .subgroup {
    display: grid;
    gap: var(--space-2);
    padding: 6px 8px;
    border-left: 2px solid var(--border);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    min-width: 0;
  }

  /* status */
  .badge {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    font-size: calc(var(--font-hint) - 1px);
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    padding: 0 6px;
    line-height: 16px;
    white-space: nowrap;
  }
  .badge.accent {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .badge.danger {
    color: var(--danger);
    border-color: var(--danger);
  }
  .empty-state {
    padding: var(--space-3);
    color: var(--muted);
    font-size: var(--font-label);
  }

  /* actions */
  .actions,
  .actions-bar {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
  }
  @media (max-width: 640px) {
    .grid-2,
    .grid-3 {
      grid-template-columns: 1fr;
    }
    .actions,
    .actions-bar {
      gap: var(--space-1);
    }
    .actions button,
    .actions .primary,
    .actions-bar button,
    .actions-bar .primary {
      flex: 1 1 auto;
    }
  }

  /* Touch devices: finger-sized controls, and 16px fields so mobile Safari
     does not auto-zoom on focus (it does below 16px). Desktop is untouched. */
  @media (pointer: coarse) {
    button,
    input:not([type="checkbox"]):not([type="radio"]),
    select,
    textarea {
      min-height: 34px;
    }
    input:not([type="checkbox"]):not([type="radio"]),
    select,
    textarea {
      font-size: calc(var(--font-title) + 1px);
    }
    input[type="checkbox"],
    input[type="radio"] {
      width: 18px;
      height: 18px;
    }
    .icon,
    .icon-button {
      min-width: 34px;
      min-height: 34px;
    }
  }
`;

// Shared form styles for settings/editor screens: labelled controls,
// two-column grids, fieldsets, and status lines. Screens compose this
// with sharedStyles instead of copying the same CSS block.
export const formStyles = css`
  label {
    display: grid;
    gap: 2px;
    font-size: var(--font-label);
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: var(--space-2);
  }
  legend {
    font-size: var(--font-label);
    color: var(--muted);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-2);
  }
  .hint {
    font-size: var(--font-hint);
    color: var(--muted);
  }
  .status-error {
    color: var(--danger);
    font-size: var(--font-label);
  }
  .status-ok {
    color: var(--success);
    font-size: var(--font-label);
  }
  @media (max-width: 780px) {
    .grid {
      grid-template-columns: 1fr;
    }
  }
`;

// Shared master-detail layout for library screens (promptbook,
// characters, universes): searchable/filterable virtual list left,
// selected editor right.
export const libraryStyles = css`
  :host {
    display: flex;
    gap: 10px;
    height: 100%;
    min-height: 0;
  }
  .sidebar {
    flex: 0 0 300px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--panel);
    overflow: hidden;
  }
  .sidebar-head {
    display: flex;
    gap: var(--space-1);
    padding: var(--space-2);
    border-bottom: 1px solid var(--border);
  }
  .sidebar-head input {
    flex: 1;
    min-width: 0;
  }
  .sidebar-head button {
    padding: 4px 8px;
    line-height: 18px;
  }
  .filters {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-1);
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
  }
  .filters select {
    width: 100%;
    min-width: 0;
    padding: 3px 5px;
    font-size: var(--font-label);
  }
  .count {
    padding: 3px 8px;
    font-size: var(--font-hint);
    color: var(--muted);
  }
  .list {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .detail {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--panel);
    overflow: hidden;
  }
  .detail-head {
    display: flex;
    gap: 6px;
    align-items: center;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .detail-head h3 {
    margin: 0;
    font-size: var(--font-title);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 10px;
  }
  .row {
    height: 100%;
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: nowrap;
    padding: 4px 8px;
    border-bottom: 1px solid var(--border);
    cursor: pointer;
  }
  .row:hover {
    background: rgba(124, 156, 255, 0.05);
  }
  .row.selected {
    background: rgba(124, 156, 255, 0.12);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .row-name {
    font-size: calc(var(--font-label) + 1px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row-meta {
    font-size: var(--font-hint);
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    flex: 0 0 auto;
    font-size: calc(var(--font-hint) - 1px);
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    padding: 0 5px;
    white-space: nowrap;
  }
  .empty {
    padding: var(--space-3);
    color: var(--muted);
    font-size: var(--font-label);
  }
  .form-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-2);
    max-width: 900px;
    align-items: start;
  }
  .form-grid label {
    display: grid;
    gap: 2px;
    font-size: var(--font-label);
  }
  .form-grid .full {
    grid-column: 1 / -1;
  }
  .form-grid textarea {
    min-height: 3.2em;
  }
  .actions {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
  }
  .status-error {
    color: var(--danger);
    font-size: var(--font-label);
    padding: 0 0 6px;
  }
  .status-ok {
    color: var(--success);
    font-size: var(--font-label);
    padding: 0 0 6px;
  }
  @media (max-width: 780px) {
    :host {
      flex-direction: column;
    }
    .sidebar {
      flex: 0 0 auto;
      max-height: 42vh;
    }
    .form-grid {
      grid-template-columns: 1fr;
    }
  }
`;
