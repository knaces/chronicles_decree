import { LitElement, html, css } from "lit";
import { libraryStyles } from "../ui/styles";
import "../ui/ui-splitter";

// Shared master-detail shell for the three libraries (promptbook,
// characters, universes). The screen owns data, filtering, and the editor;
// the shell owns the layout: search + create head, filter row, count line,
// list slot, and the detail pane with a heading and actions slot.
//
// Events: `library-search` (detail = the query string) and `library-create`.
// Slots: `filters`, `list`, `detail-actions`, `detail`.
export class LibraryShell extends LitElement {
  static properties = {
    heading: { type: String },
    listTitle: { type: String, attribute: "list-title" },
    count: { type: Number },
    total: { type: Number },
    unit: { type: String },
    query: { type: String },
    ownSearch: { type: Boolean, attribute: "own-search" },
    searchPlaceholder: { type: String, attribute: "search-placeholder" },
    createTitle: { type: String, attribute: "create-title" },
    emptyList: { type: String, attribute: "empty-list" },
    _sidebarWidth: { state: true },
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
        font-size: var(--font-label);
      }
      .filters ::slotted(button) {
        grid-column: 1 / -1;
        width: 100%;
        padding: 3px 8px;
        font-size: var(--font-label);
      }
      .list-title {
        flex: 1;
        min-width: 0;
        align-self: center;
        font-size: var(--font-label);
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ];

  declare heading: string;
  declare listTitle: string;
  declare count: number;
  declare total: number;
  declare unit: string;
  declare query: string;
  declare ownSearch: boolean;
  declare searchPlaceholder: string;
  declare createTitle: string;
  declare emptyList: string;
  declare _sidebarWidth: number;

  constructor() {
    super();
    this.heading = "";
    this.listTitle = "";
    this.count = 0;
    this.total = 0;
    this.unit = "items";
    this.query = "";
    this.ownSearch = false;
    this.searchPlaceholder = "search…";
    this.createTitle = "new";
    this.emptyList = "No matches.";
    this._sidebarWidth = 300;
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
      <div class="sidebar" style=${`flex-basis:${this._sidebarWidth}px`}>
        <div class="sidebar-head">
          ${this.ownSearch
            ? html`<span class="list-title">${this.listTitle}</span>`
            : html`<input
                placeholder=${this.searchPlaceholder}
                .value=${this.query}
                @input=${this.onSearch}
              />`}
          <button title=${this.createTitle} @click=${this.onCreate}>+</button>
        </div>
        <div class="filters"><slot name="filters"></slot></div>
        <div class="count">${this.count} of ${this.total} ${this.unit}</div>
        <div class="list">
          <slot name="list"><div class="empty">${this.emptyList}</div></slot>
        </div>
      </div>
      <ui-splitter
        axis="x"
        .value=${this._sidebarWidth}
        min="220"
        max="560"
        default-value="300"
        storage-key="chronicles.librarySidebarWidth"
        label="Resize the library list"
        @resize=${(e: CustomEvent<number>) => (this._sidebarWidth = e.detail)}
      ></ui-splitter>
      <div class="detail">
        <div class="detail-head">
          <h3>${this.heading}</h3>
          <span class="spacer"></span>
          <slot name="detail-actions"></slot>
        </div>
        <div class="detail-body"><slot name="detail"></slot></div>
      </div>
    `;
  }
}

customElements.define("library-shell", LibraryShell);
