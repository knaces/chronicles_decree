import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { GuidedCatalog } from "../../api/types";

/**
 * The server-owned template reference shown while editing a guided prompt.
 * The catalog comes from GET /guided so the syntax, variables, flags, and
 * runtime macros cannot drift from the renderer.
 */
export class GuidedHelp extends LitElement {
  static properties = {
    catalog: { attribute: false },
    kind: { type: String },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: grid;
        gap: 8px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      h4 {
        margin: 0;
        font-size: var(--font-label);
        color: var(--fg);
      }
      .syntax {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 12px;
      }
      code {
        font-family: var(--font-mono, monospace);
        color: var(--fg);
      }
      .list {
        display: grid;
        gap: 2px;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: baseline;
      }
      .row code {
        flex: 0 0 auto;
      }
      .row span {
        min-width: 0;
      }
    `,
  ];

  declare catalog: GuidedCatalog | null;
  declare kind: string;

  constructor() {
    super();
    this.catalog = null;
    this.kind = "";
  }

  render() {
    if (!this.catalog) {
      return html`<span>Template reference unavailable.</span>`;
    }
    const marker = this.catalog.marker || "UR";
    const scope = this.catalog.scopes.find((item) => item.kind === this.kind);
    return html`
      <div class="syntax">
        <span><code>{{NAME}}</code> variable</span>
        <span><code>{{IF FLAG:header}}</code> conditional (whole line drops when false)</span>
        <span><code>{{IF ${marker}:header}}</code> user-message marker</span>
      </div>
      ${scope
        ? html`
            <h4>Variables for ${scope.kind}</h4>
            <div class="list">
              ${scope.variables.map(
                (entry) => html`<div class="row">
                  <code>${entry.name}</code><span>${entry.description}</span>
                </div>`,
              )}
            </div>
            <h4>Flags</h4>
            <div class="list">
              ${scope.flags.map(
                (entry) => html`<div class="row">
                  <code>${entry.name}</code><span>${entry.description}</span>
                </div>`,
              )}
            </div>
          `
        : null}
      <h4>Runtime macros (pass through untouched)</h4>
      <div class="list">
        ${this.catalog.macros.map(
          (entry) => html`<div class="row">
            <code>${entry.name}</code><span>${entry.description}</span>
          </div>`,
        )}
      </div>
    `;
  }
}

customElements.define("guided-help", GuidedHelp);

declare global {
  interface HTMLElementTagNameMap {
    "guided-help": GuidedHelp;
  }
}
