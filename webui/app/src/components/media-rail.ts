import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { layoutConfig, saveLayout, subscribeLayout } from "../state/layout";
import type { ImageView } from "../api/types";

// Media rail: current-turn images. Docked (collapsible/popout) or
// expanded in a child window. Its header owns the one global
// expand/collapse-all preference for image rows.
export class MediaRail extends LitElement {
  static properties = {
    collapsed: { type: Boolean },
    expanded: { type: Boolean },
    _images: { state: true },
    _rowsCollapsed: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        padding: 4px 0;
        min-height: 0;
      }
      :host([expanded]) {
        display: flex;
        flex-direction: column;
        gap: 8px;
        height: 100%;
        padding: 8px;
        overflow: auto;
      }
      .head {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: 11px;
        color: var(--muted);
      }
      .head .spacer {
        flex: 1;
      }
      .head button {
        padding: 0 6px;
        line-height: 18px;
        font-size: 11px;
      }
      .rail {
        display: flex;
        gap: 6px;
        overflow-x: auto;
        overscroll-behavior: contain;
      }
      :host([expanded]) .rail {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
        overflow: visible;
      }
      .thumb {
        width: 160px;
        flex: 0 0 auto;
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
        background: var(--bg);
      }
      :host([expanded]) .thumb {
        width: auto;
      }
      .thumb img {
        display: block;
        width: 100%;
        height: 110px;
        object-fit: cover;
        background: #111;
      }
      :host([expanded]) .thumb img {
        height: 220px;
        object-fit: contain;
      }
      .placeholder {
        height: 110px;
        display: grid;
        place-items: center;
        color: var(--muted);
        font-size: 11px;
        background: repeating-linear-gradient(45deg, #151515, #151515 8px, #1b1b1b 8px, #1b1b1b 16px);
      }
      .meta {
        padding: 2px 4px;
        font-size: 10px;
        color: var(--muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .collapsed-bar {
        width: 100%;
        text-align: left;
        font-size: 11px;
        color: var(--muted);
      }
      .empty {
        color: var(--muted);
        font-size: 12px;
      }
    `,
  ];

  declare collapsed: boolean;
  declare expanded: boolean;
  declare _images: ImageView[];
  declare _rowsCollapsed: boolean;
  private unsubscribe?: () => void;
  private unsubscribeLayout?: () => void;

  constructor() {
    super();
    this.collapsed = false;
    this.expanded = false;
    this._images = [];
    this._rowsCollapsed = layoutConfig().imagesCollapsed;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.unsubscribeLayout = subscribeLayout((cfg) => (this._rowsCollapsed = cfg.imagesCollapsed));
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeLayout?.();
    super.disconnectedCallback();
  }

  private toggleRows(): void {
    void saveLayout({ imagesCollapsed: !this._rowsCollapsed });
  }

  private latestTurnId(): number | null {
    for (let i = store.turns.length - 1; i >= 0; i--) {
      if (store.turns[i].role === "assistant") return store.turns[i].id;
    }
    return null;
  }

  private sync(): void {
    const turnId = this.latestTurnId();
    this._images = (store.images ?? []).filter(
      (img) => (turnId === null || img.anchor_turn_id === turnId) && img.status !== "cancelled",
    );
  }

  private popout(): void {
    this.dispatchEvent(new CustomEvent("open-media-window", { bubbles: true, composed: true }));
  }

  private toggle(): void {
    this.dispatchEvent(new CustomEvent("toggle-media-rail", { bubbles: true, composed: true }));
  }

  private renderImages() {
    return html`
      <div class="rail">
        ${this._images.map(
          (img) => html`<div class="thumb">
            ${img.status === "ready"
              ? html`<img src=${img.url} alt=${img.prompt || "image"} loading="lazy" />`
              : html`<div class="placeholder">${img.status}${img.error ? `: ${img.error.slice(0, 40)}` : ""}</div>`}
            <div class="meta">#${img.id} · ${img.origin}</div>
          </div>`,
        )}
      </div>
    `;
  }

  render() {
    if (this.expanded) {
      return html`
        <div class="head">
          <strong>Media</strong>
          <span>${this._images.length}</span>
          <span class="spacer"></span>
          <button
            title=${this._rowsCollapsed ? "Expand all image rows in history" : "Collapse image rows to thumbnails"}
            @click=${this.toggleRows}
          >${this._rowsCollapsed ? "expand rows" : "collapse rows"}</button>
        </div>
        ${this._images.length ? this.renderImages() : html`<div class="empty">No images.</div>`}
      `;
    }
    if (this._images.length === 0) return html``;
    if (this.collapsed) {
      return html`
        <button class="collapsed-bar" @click=${this.toggle}>
          Media (${this._images.length}) ▸
        </button>
      `;
    }
    return html`
      <div class="head">
        <strong>Media</strong>
        <span>${this._images.length}</span>
        <span class="spacer"></span>
        <button
          title=${this._rowsCollapsed ? "Expand all image rows in history" : "Collapse image rows to thumbnails"}
          @click=${this.toggleRows}
        >${this._rowsCollapsed ? "▥+" : "▥-"}</button>
        <button title="collapse media rail" @click=${this.toggle}>▾</button>
        <button title="pop out media rail" @click=${this.popout}>⧉</button>
      </div>
      ${this.renderImages()}
    `;
  }
}

customElements.define("media-rail", MediaRail);
