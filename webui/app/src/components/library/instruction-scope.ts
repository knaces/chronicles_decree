import { LitElement, css, html } from "lit";
import { live } from "lit/directives/live.js";
import { sharedStyles, uiStyles } from "../ui/styles";
import "../ui/ui-help";

/**
 * One generation-surface vocabulary for card rules, scenarios, and promptbook
 * entries. The keys mirror `promptscope` on the server; an empty or omitted
 * selection means every surface and is always rendered as all three checked.
 */
export const SCOPE_SURFACES = [
  { key: "user", label: "user (main reply)" },
  { key: "party", label: "party generation" },
  { key: "universe", label: "universe reaction" },
] as const;

export type ScopeKey = (typeof SCOPE_SURFACES)[number]["key"];

const SCOPE_KEYS = SCOPE_SURFACES.map((option) => option.key);
const SCOPE_LABELS = new Map<string, string>(
  SCOPE_SURFACES.map((option) => [option.key, option.label]),
);

/** Every surface in canonical order. */
export function allScopes(): ScopeKey[] {
  return [...SCOPE_KEYS];
}

/** Canonical selected keys; an empty or omitted selection means every surface. */
export function scopeSelection(raw?: readonly string[]): ScopeKey[] {
  const picked = new Set(raw ?? []);
  if (picked.size === 0) return allScopes();
  const selected = SCOPE_KEYS.filter((key) => picked.has(key));
  return selected.length ? selected : allScopes();
}

/** Human-readable surface list for row meta and editor hints. */
export function scopeSummary(raw?: readonly string[]): string {
  const selected = scopeSelection(raw);
  if (selected.length === SCOPE_SURFACES.length) return "all surfaces";
  return selected.map((key) => SCOPE_LABELS.get(key) ?? key).join(" · ");
}

/** Compact canonical keys for list badges. */
export function scopeKeys(raw?: readonly string[]): string {
  return scopeSelection(raw).join("/");
}

/** Reads the control from a card/promptbook editor form. */
export function formScope(form: HTMLFormElement): ScopeKey[] {
  const control = form.querySelector("instruction-scope") as
    | { value?: string[] }
    | null;
  return scopeSelection(control?.value);
}

/**
 * Checkbox group for `user|party|universe`. Emits `scope-change` with the full
 * canonical list; clearing every box falls back to all surfaces rather than
 * the backend's "empty means all" trap.
 */
export class InstructionScope extends LitElement {
  static properties = {
    value: { attribute: false },
    help: { type: String },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .scope {
        display: grid;
        gap: 3px;
        font-size: var(--font-label);
      }
      .scope-head {
        display: flex;
        align-items: center;
        gap: 4px;
        color: var(--muted);
      }
    `,
  ];

  declare value: string[];
  declare help: string;

  constructor() {
    super();
    this.value = allScopes();
    this.help =
      "Which generation surfaces use this instruction. All three is the default; an empty scope means every surface.";
  }

  private toggle(key: ScopeKey, checked: boolean): void {
    const selected = new Set(scopeSelection(this.value));
    if (checked) selected.add(key);
    else selected.delete(key);
    const next = allScopes().filter((candidate) => selected.has(candidate));
    this.value = next.length ? next : allScopes();
    this.dispatchEvent(
      new CustomEvent<string[]>("scope-change", {
        detail: [...this.value],
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const selected = new Set(scopeSelection(this.value));
    return html`
      <div class="scope">
        <span class="scope-head">
          scope
          <ui-help label="scope" text=${this.help}></ui-help>
        </span>
        <div class="check-grid">
          ${SCOPE_SURFACES.map(
            (option) => html`<label class="check-row">
              <input
                type="checkbox"
                .checked=${live(selected.has(option.key))}
                @change=${(e: Event) =>
                  this.toggle(option.key, (e.target as HTMLInputElement).checked)}
              />
              ${option.label}
            </label>`,
          )}
        </div>
      </div>
    `;
  }
}

customElements.define("instruction-scope", InstructionScope);

declare global {
  interface HTMLElementTagNameMap {
    "instruction-scope": InstructionScope;
  }
}
