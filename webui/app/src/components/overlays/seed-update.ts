import { LitElement, css, html } from "lit";
import type { SeedStatus } from "../../api/types";
import { seedLabel, seedValueText } from "../../state/seeds";
import { sharedStyles, uiStyles } from "../ui/styles";
import "../ui/ui-dialog";

/**
 * Review dialog for a shipped-defaults update. The server supplies the
 * seeded-vs-current leaves per outdated unit; this element only renders them
 * and asks the host to apply or keep the profile's values. The host owns the
 * prompt state and the persistent skip record.
 */
export class SeedUpdate extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    seeds: { attribute: false },
    busy: { type: Boolean },
    error: { type: String },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: contents;
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-label);
      }
      .scroll {
        display: grid;
        gap: var(--space-2);
        overflow: auto;
        align-content: start;
        overscroll-behavior: contain;
      }
      .unit {
        display: grid;
        gap: var(--space-2);
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius);
      }
      .unit-head {
        display: flex;
        align-items: center;
        gap: var(--space-2);
      }
      .unit-head strong {
        font-size: var(--font-label);
      }
      .field {
        display: grid;
        gap: 2px;
      }
      .field code {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .values {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: var(--space-2);
      }
      .side {
        display: grid;
        gap: 2px;
      }
      .side .label {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .value {
        margin: 0;
        padding: 4px 6px;
        max-height: 12rem;
        overflow: auto;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        background: var(--bg);
        font-size: var(--font-hint);
        white-space: pre-wrap;
        word-break: break-word;
      }
      .value.shipped {
        border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
      }
    `,
  ];

  declare open: boolean;
  declare seeds: SeedStatus[];
  declare busy: boolean;
  declare error: string;

  constructor() {
    super();
    this.open = false;
    this.seeds = [];
    this.busy = false;
    this.error = "";
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private requestAccept(): void {
    if (this.busy) return;
    this.dispatchEvent(new CustomEvent("seed-accept", { bubbles: true, composed: true }));
  }

  private requestSkip(): void {
    if (this.busy) return;
    this.dispatchEvent(new CustomEvent("seed-skip", { bubbles: true, composed: true }));
  }

  private renderUnit(seed: SeedStatus) {
    const diff = seed.diff ?? [];
    return html`
      <section class="unit">
        <div class="unit-head">
          <strong>${seedLabel(seed.id)}</strong>
          <span class="badge">${diff.length} field${diff.length === 1 ? "" : "s"} changed</span>
        </div>
        ${diff.length === 0
          ? html`<div class="hint">Shipped text changed; no field differs from your value.</div>`
          : diff.map(
              (field) => html`
                <div class="field">
                  <code>${field.field}</code>
                  <div class="values">
                    <div class="side">
                      <span class="label">your value</span>
                      <pre class="value">${seedValueText(field.current)}</pre>
                    </div>
                    <div class="side">
                      <span class="label">shipped</span>
                      <pre class="value shipped">${seedValueText(field.shipped)}</pre>
                    </div>
                  </div>
                </div>
              `,
            )}
      </section>
    `;
  }

  render() {
    if (!this.open) return null;
    const units = this.seeds.filter((seed) => seed.outdated);
    return html`
      <ui-dialog
        .open=${true}
        heading="Shipped defaults changed"
        width="min(780px, 96vw)"
        .busy=${this.busy}
        @dialog-close=${() => this.close()}
      >
        <div class="hint">
          New shipped defaults are available for ${units.length} setting
          group${units.length === 1 ? "" : "s"}. Applying updates replaces only these values;
          your other edits stay. Keeping your values skips this shipped version.
        </div>
        ${this.error ? html`<div class="error">${this.error}</div>` : null}
        <div class="scroll">
          ${units.length === 0
            ? html`<div class="hint">No pending shipped updates.</div>`
            : units.map((seed) => this.renderUnit(seed))}
        </div>
        <div slot="footer" class="actions">
          <button type="button" @click=${this.requestSkip} ?disabled=${this.busy}>
            keep my values
          </button>
          <span class="spacer"></span>
          <button
            type="button"
            class="primary"
            @click=${this.requestAccept}
            ?disabled=${this.busy || units.length === 0}
          >
            ${this.busy ? "applying…" : "apply updates"}
          </button>
        </div>
      </ui-dialog>
    `;
  }
}

customElements.define("seed-update", SeedUpdate);

declare global {
  interface HTMLElementTagNameMap {
    "seed-update": SeedUpdate;
  }
}
