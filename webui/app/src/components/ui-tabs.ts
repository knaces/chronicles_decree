import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";

export interface TabItem {
  id: string;
  label: string;
}

// Small reusable tab strip used by tabbed surfaces (Chat Settings).
export class UITabs extends LitElement {
  static properties = {
    tabs: { attribute: false },
    active: { type: String },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .tabs {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
      }
      button.active {
        border-color: var(--accent);
        color: var(--accent);
      }
    `,
  ];

  declare tabs: TabItem[];
  declare active: string;

  constructor() {
    super();
    this.tabs = [];
    this.active = "";
  }

  private select(id: string): void {
    if (id === this.active) return;
    this.dispatchEvent(new CustomEvent<string>("tab-change", {
      detail: id,
      bubbles: true,
      composed: true,
    }));
  }

  render() {
    return html`
      <div class="tabs" role="tablist">
        ${this.tabs.map(
          (tab) => html`<button
            role="tab"
            class=${tab.id === this.active ? "active" : ""}
            aria-selected=${tab.id === this.active ? "true" : "false"}
            @click=${() => this.select(tab.id)}
          >${tab.label}</button>`,
        )}
      </div>
    `;
  }
}

customElements.define("ui-tabs", UITabs);
