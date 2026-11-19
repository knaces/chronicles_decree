import { LitElement, html, css } from "lit";
import { libraryStyles } from "./styles";

// Shared master-detail shell for the three libraries (promptbook,
// characters, universes). The screen owns data, filtering, and the editor;
// the shell owns the layout: search + create head, filter row, count line,
// virtual-list slot, and the detail pane with a title and actions slot.
//
// Events: `library-search` (detail = the query string) and `library-create`.
// Slots: `filters`, `list`, `detail-actions`, `detail`.
export class LibraryShell extends LitElement {
  static properties = {
    title: { type: String },
    count: { type: Number },
    total: { type: Number },
    unit: { type: String },
    query: { type: String },
    searchPlaceholder: { type: String, attribute: "search-placeholder" },
    createTitle: { type: String, attribute: "create-title" },
    emptyList: { type: String, attribute: "empty-list" },
  };

  static styles = [
    libraryStyles,
    css`
      :host {
        flex: 1;
        min-width: 0;
      }
      /* Slotted nodes are styled by the owning screen; only layout that
         depends on the shell's containers belongs here. */
      .filters ::slotted(select) {
        width: 100%;
        min-width: 0;
        padding: 3px 5px;
        font-size: 12px;
      }
      .filters ::slotted(button) {
        grid-column: 1 / -1;
        width: 100%;
        padding: 3px 8px;
        font-size: 12px;
      }
    `,
  ];

  declare title: string;
  declare count: number;
  declare total: number;
  declare unit: string;
  declare query: string;
  declare searchPlaceholder: string;
  declare createTitle: string;
  declare emptyList: string;

  constructor() {
    super();
    this.title = "";
    this.count = 0;
    this.total = 0;
    this.unit = "items";
    this.query = "";
    this.searchPlaceholder = "search…";
    this.createTitle = "new";
    this.emptyList = "No matches.";
  }

  private onSearch(e: Event): void {
    this.dispatchEvent(
      new CustomEvent<string>("library-search", {
        detail: (e.target as HTMLInputElement).value,
      }),
    );
  }

  private onCreate(): void {
    this.dispatchEvent(new CustomEvent("library-create"));
  }

  render() {
    return html`
      <div class="sidebar">
        <div class="sidebar-head">
          <input
            placeholder=${this.searchPlaceholder}
            .value=${this.query}
            @input=${this.onSearch}
          />
          <button title=${this.createTitle} @click=${this.onCreate}>+</button>
        </div>
        <div class="filters"><slot name="filters"></slot></div>
        <div class="count">${this.count} of ${this.total} ${this.unit}</div>
        <div class="list">
          <slot name="list"><div class="empty">${this.emptyList}</div></slot>
        </div>
      </div>
      <div class="detail">
        <div class="detail-head">
          <h3>${this.title}</h3>
          <span class="spacer"></span>
          <slot name="detail-actions"></slot>
        </div>
        <div class="detail-body"><slot name="detail"></slot></div>
      </div>
    `;
  }
}

customElements.define("library-shell", LibraryShell);
