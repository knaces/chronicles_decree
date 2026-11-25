import { LitElement, html, css, nothing } from "lit";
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
    panelPrefix: { type: String, attribute: "panel-prefix" },
    scrollable: { type: Boolean, reflect: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .tabs {
        display: flex;
        gap: var(--space-1);
        flex-wrap: wrap;
      }
      @media (max-width: 700px) {
        :host([scrollable]) .tabs {
          flex-wrap: nowrap;
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
        }
        :host([scrollable]) button {
          flex: 0 0 auto;
          white-space: nowrap;
        }
      }
      button.active {
        border-color: var(--accent);
        color: var(--accent);
      }
    `,
  ];

  declare tabs: TabItem[];
  declare active: string;
  declare panelPrefix: string;
  declare scrollable: boolean;

  constructor() {
    super();
    this.tabs = [];
    this.active = "";
    this.panelPrefix = "";
    this.scrollable = false;
  }

  private select(id: string): void {
    if (id === this.active) return;
    this.dispatchEvent(new CustomEvent<string>("tab-change", {
      detail: id,
      bubbles: true,
      composed: true,
    }));
  }

  private onKeydown(e: KeyboardEvent): void {
    const ids = this.tabs.map((tab) => tab.id);
    if (ids.length === 0) return;
    const index = Math.max(0, ids.indexOf(this.active));
    let next = -1;
    if (e.key === "ArrowRight") next = (index + 1) % ids.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + ids.length) % ids.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = ids.length - 1;
    if (next < 0) return;
    e.preventDefault();
    this.select(ids[next]);
    const id = ids[next];
    requestAnimationFrame(() => {
      this.renderRoot.querySelector<HTMLElement>(`button[data-tab-id="${id}"]`)?.focus();
    });
  }

  render() {
    return html`
      <div class="tabs" role="tablist" @keydown=${this.onKeydown}>
        ${this.tabs.map(
          (tab) => html`<button
            type="button"
            role="tab"
            data-tab-id=${tab.id}
            class=${tab.id === this.active ? "active" : ""}
            aria-selected=${tab.id === this.active ? "true" : "false"}
            aria-controls=${this.panelPrefix ? `${this.panelPrefix}${tab.id}` : nothing}
            tabindex=${tab.id === this.active ? "0" : "-1"}
            @click=${() => this.select(tab.id)}
          >${tab.label}</button>`,
        )}
      </div>
    `;
  }
}

customElements.define("ui-tabs", UITabs);
