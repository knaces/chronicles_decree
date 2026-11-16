import { css } from "lit";

// Shared base styles for the dark default theme.
export const sharedStyles = css`
  :host {
    --bg: #14161a;
    --panel: #1d2026;
    --border: #2c313a;
    --text: #e6e8ec;
    --fg: var(--text);
    --muted: #9aa3b2;
    --accent: #7c9cff;
    --danger: #ff6b6b;
    --dialogue: #d9c48a;
    --action: var(--muted);
    color: var(--text);
    font-family: "Segoe UI", system-ui, sans-serif;
    font-size: 14px;
  }
  * {
    box-sizing: border-box;
  }
  button {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 10px;
    cursor: pointer;
    font: inherit;
  }
  button:hover {
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  input,
  textarea,
  select {
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 8px;
    font: inherit;
  }
  .panel {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  .muted {
    color: var(--muted);
  }
`;

// Shared form styles for settings/editor screens: labelled controls,
// two-column grids, fieldsets, and status lines. Screens compose this
// with sharedStyles instead of copying the same CSS block.
export const formStyles = css`
  label {
    display: grid;
    gap: 2px;
    font-size: 12px;
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px;
  }
  legend {
    font-size: 12px;
    color: var(--muted);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .hint {
    font-size: 11px;
    color: var(--muted);
  }
  .status-error {
    color: var(--danger);
    font-size: 12px;
  }
  .status-ok {
    color: #6fbf73;
    font-size: 12px;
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
    border-radius: 8px;
    background: var(--panel);
    overflow: hidden;
  }
  .sidebar-head {
    display: flex;
    gap: 4px;
    padding: 8px;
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
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
  }
  .filters select {
    flex: 1;
    min-width: 90px;
    padding: 3px 5px;
    font-size: 12px;
  }
  .count {
    padding: 3px 8px;
    font-size: 11px;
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
    border-radius: 8px;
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
    font-size: 15px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail-head .spacer {
    flex: 1;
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
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row-meta {
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    flex: 0 0 auto;
    font-size: 10px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 5px;
    white-space: nowrap;
  }
  .empty {
    padding: 12px;
    color: var(--muted);
    font-size: 12px;
  }
  .form-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    max-width: 900px;
    align-items: start;
  }
  .form-grid label {
    display: grid;
    gap: 2px;
    font-size: 12px;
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
    font-size: 12px;
    padding: 0 0 6px;
  }
  .status-ok {
    color: #6fbf73;
    font-size: 12px;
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
