// One presentation layer for layered settings: a field row and a panel shell.
//
// Domains describe their fields once (label/help/control/bounds/options); the
// profile editor, the definition layer, and the chat override panel can render
// the same description instead of copying the field markup. The renderer works
// in the owner's shadow root (not a nested component) so existing screen
// selectors and tests keep working.
import { css, html, type TemplateResult } from "lit";
import "../ui/ui-help";

export const overrideStyles = css`
  .override-panel {
    display: grid;
    gap: 10px;
  }
  .override-head {
    display: flex;
    gap: var(--space-2);
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .override-head .copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .override-head .actions {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    margin-left: auto;
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 8px 10px;
    display: grid;
    gap: var(--space-2);
    min-width: 0;
  }
  legend {
    font-size: var(--font-hint);
    color: var(--muted);
    text-transform: uppercase;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--space-2);
    min-width: 0;
  }
  .field {
    display: grid;
    gap: 3px;
    font-size: var(--font-label);
    min-width: 0;
  }
  .field-head {
    display: flex;
    gap: 6px;
    align-items: center;
    min-width: 0;
  }
  .field-head .name {
    flex: 1;
    min-width: 0;
  }
  .badge {
    font-size: calc(var(--font-hint) - 1px);
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    padding: 0 5px;
    white-space: nowrap;
  }
  .badge.over {
    color: var(--accent);
    border-color: var(--accent);
  }
  .reset {
    padding: 0 5px;
    font-size: calc(var(--font-hint) - 1px);
    line-height: 17px;
  }
  input,
  select,
  textarea {
    font: inherit;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 3px 5px;
    min-width: 0;
  }
  textarea {
    resize: vertical;
  }
  .field.wide {
    grid-column: 1 / -1;
  }
  .error {
    font-size: var(--font-label);
  }
  .ok {
    color: var(--success);
    font-size: var(--font-label);
  }
`;

export type OverrideControl = "number" | "select" | "text" | "textarea" | "toggle" | "custom";

export interface OverrideOption {
  value: string;
  label: string;
}

/** What a custom control (or a descriptor closure) can read and call. */
export interface OverrideControlContext<K extends string> {
  key: K;
  value: unknown;
  source: OverrideSource<K>;
  onChange: (value: unknown) => void;
  onReset: () => void;
}

/** One field in a domain description. Key is the patch/config key. */
export interface OverrideFieldSpec<K extends string> {
  key: K;
  label: string;
  help?: string;
  /** Extra explanation rendered under the control (not just the label tooltip). */
  hint?: string;
  control: OverrideControl;
  min?: number;
  max?: number;
  step?: number;
  options?: OverrideOption[];
  placeholder?: string;
  placeholderFor?: (source: OverrideSource<K>) => string;
  /** Render the whole field across the grid (textareas, long prose). */
  wide?: boolean;
  /** Force-show or hide the override badge/reset for this field. */
  showState?: boolean;
  /** Number inputs: an empty value means "inherit" and stays empty. */
  emptyMeansInherit?: boolean;
  /** How the inherited value is shown next to the field. */
  format?: (value: unknown) => string;
  /** Custom control body (the row still owns label/help/state/reset). */
  render?: (ctx: OverrideControlContext<K>) => TemplateResult;
}

export interface OverrideGroup<K extends string> {
  legend: string;
  fields: OverrideFieldSpec<K>[];
}

/** The controller surface the renderer needs (SparseOverrides or a profile draft). */
export interface OverrideSource<K extends string> {
  get(key: K): unknown;
  inheritedValue?(key: K): unknown;
  isOverridden?(key: K): boolean;
}

export function renderOverrideField<K extends string>(
  field: OverrideFieldSpec<K>,
  source: OverrideSource<K>,
  onChange: (key: K, value: unknown) => void,
  onReset: (key: K) => void,
  showState = true,
): TemplateResult {
  const state = showState && field.showState !== false;
  const overridden = state && source.isOverridden ? source.isOverridden(field.key) : false;
  const inherited = state && source.inheritedValue ? source.inheritedValue(field.key) : undefined;
  const placeholder = field.placeholderFor
    ? field.placeholderFor(source)
    : (field.placeholder ?? "");
  return html`
    <label class="field ${field.wide ? "wide" : ""}">
      <span class="field-head">
        <span class="name">
          ${field.label}
          ${field.help ? html`<ui-help label=${field.label} text=${field.help}></ui-help>` : null}
        </span>
        ${state
          ? html`<span class="badge ${overridden ? "over" : ""}">${overridden ? "override" : "inherited"}</span>`
          : null}
        ${overridden
          ? html`<button type="button" class="reset" @click=${() => onReset(field.key)}>reset</button>`
          : null}
      </span>
      ${renderOverrideControl(
        field,
        source.get(field.key),
        onChange,
        () => onReset(field.key),
        source,
        placeholder,
      )}
      ${field.hint ? html`<span class="hint">${field.hint}</span>` : null}
      ${inherited !== undefined
        ? html`<span class="hint">Default: ${formatInherited(field, inherited)}</span>`
        : null}
    </label>
  `;
}

export function renderOverrideGroups<K extends string>(
  groups: readonly OverrideGroup<K>[],
  source: OverrideSource<K>,
  onChange: (key: K, value: unknown) => void,
  onReset: (key: K) => void,
  showState = true,
): TemplateResult {
  return html`
    ${groups.map(
      (group) => html`
        <fieldset>
          <legend>${group.legend}</legend>
          <div class="grid">
            ${group.fields.map((field) =>
              renderOverrideField(field, source, onChange, onReset, showState),
            )}
          </div>
        </fieldset>
      `,
    )}
  `;
}

export interface OverridePanelOptions {
  title: string;
  description?: string;
  error?: string;
  busy?: boolean;
  dirty?: boolean;
  saveLabel: string;
  resetLabel?: string;
  onSave: () => void;
  onResetAll?: () => void;
  content: TemplateResult;
}

export function renderOverridePanel(options: OverridePanelOptions): TemplateResult {
  return html`
    <div class="override-panel">
      <div class="override-head">
        <div class="copy">
          <strong>${options.title}</strong>
          ${options.description ? html`<span class="hint">${options.description}</span>` : null}
        </div>
        <div class="actions">
          ${options.onResetAll && options.resetLabel
            ? html`<button type="button" ?disabled=${options.busy} @click=${options.onResetAll}>
                ${options.resetLabel}
              </button>`
            : null}
          <button type="button" ?disabled=${options.busy || !options.dirty} @click=${options.onSave}>
            ${options.saveLabel}
          </button>
        </div>
      </div>
      ${options.error ? html`<div class="error">${options.error}</div>` : null}
      ${options.content}
    </div>
  `;
}

function renderOverrideControl<K extends string>(
  field: OverrideFieldSpec<K>,
  value: unknown,
  onChange: (key: K, value: unknown) => void,
  onReset: () => void,
  source: OverrideSource<K>,
  placeholder: string,
): TemplateResult {
  switch (field.control) {
    case "number":
      return html`<input
        type="number"
        min=${field.min ?? ""}
        max=${field.max ?? ""}
        step=${field.step ?? "1"}
        placeholder=${placeholder}
        .value=${String(value ?? "")}
        @change=${(event: Event) => {
          const raw = (event.target as HTMLInputElement).value;
          if (field.emptyMeansInherit && raw.trim() === "") {
            onChange(field.key, "");
            return;
          }
          onChange(field.key, Number(raw));
        }}
      />`;
    case "select":
      return html`<select
        .value=${String(value ?? "")}
        @change=${(event: Event) =>
          onChange(field.key, (event.target as HTMLSelectElement).value)}
      >
        ${(field.options ?? []).map(
          (option) => html`<option value=${option.value}>${option.label}</option>`,
        )}
      </select>`;
    case "textarea":
      return html`<textarea
        rows="3"
        placeholder=${placeholder}
        .value=${String(value ?? "")}
        @change=${(event: Event) =>
          onChange(field.key, (event.target as HTMLTextAreaElement).value)}
      ></textarea>`;
    case "toggle":
      return html`<ui-toggle
        .checked=${Boolean(value)}
        @change=${(event: CustomEvent<boolean>) => onChange(field.key, event.detail)}
      ></ui-toggle>`;
    case "custom":
      return (
        field.render?.({
          key: field.key,
          value,
          source,
          onChange: (next) => onChange(field.key, next),
          onReset,
        }) ?? html``
      );
    default:
      return html`<input
        .value=${String(value ?? "")}
        placeholder=${placeholder}
        @change=${(event: Event) =>
          onChange(field.key, (event.target as HTMLInputElement).value)}
      />`;
  }
}

function formatInherited<K extends string>(field: OverrideFieldSpec<K>, value: unknown): string {
  if (field.format) return field.format(value);
  if (typeof value === "boolean") return value ? "on" : "off";
  if (field.control === "select") {
    const match = field.options?.find((option) => option.value === String(value));
    if (match) return match.label;
  }
  return String(value);
}
