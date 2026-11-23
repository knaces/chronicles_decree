import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { layoutConfig, saveLayout, subscribeLayout } from "../../state/layout";
import type { ImageView } from "../../api/types";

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
        gap: var(--space-2);
        height: 100%;
        padding: var(--space-2);
        overflow: auto;
      }
      .head {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .head .spacer {
        flex: 1;
      }
      .head button {
        padding: 0 6px;
        line-height: 18px;
        font-size: var(--font-hint);
      }
      .head button:disabled {
        opacity: 0.4;
      }
      .head .toggle-rail {
        flex: 0 1 auto;
        min-width: 0;
        text-align: left;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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
        border-radius: var(--radius);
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
        font-size: var(--font-hint);
        background: repeating-linear-gradient(45deg, #151515, #151515 8px, #1b1b1b 8px, #1b1b1b 16px);
      }
      .meta {
        padding: 2px 4px;
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .empty {
        color: var(--muted);
        font-size: var(--font-label);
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

  private setRowsCollapsed(value: boolean): void {
    if (this._rowsCollapsed === value) return;
    void saveLayout({ imagesCollapsed: value });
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

  // Header controls. The image-row preference is global, so its expand/collapse
  // pair stays reachable in both the docked and collapsed rail; only the "hide
  // this rail" control is omitted when it is already collapsed.
  private renderHead() {
    return html`
      <div class="head">
        ${this.collapsed
          ? html`<button class="toggle-rail" title="expand media rail" @click=${this.toggle}>
              Media (${this._images.length}) ▸
            </button>`
          : html`<strong>Media</strong><span>${this._images.length}</span>`}
        <span class="spacer"></span>
        <button
          title="Expand all image rows in history"
          ?disabled=${!this._rowsCollapsed}
          @click=${() => this.setRowsCollapsed(false)}
        >▥+</button>
        <button
          title="Collapse all image rows in history"
          ?disabled=${this._rowsCollapsed}
          @click=${() => this.setRowsCollapsed(true)}
        >▥-</button>
        ${this.collapsed
          ? null
          : html`<button title="collapse media rail" @click=${this.toggle}>▾</button>`}
        <button title="pop out media rail" @click=${this.popout}>⧉</button>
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
            title="Expand all image rows in history"
            ?disabled=${!this._rowsCollapsed}
            @click=${() => this.setRowsCollapsed(false)}
          >▥+</button>
          <button
            title="Collapse all image rows in history"
            ?disabled=${this._rowsCollapsed}
            @click=${() => this.setRowsCollapsed(true)}
          >▥-</button>
        </div>
        ${this._images.length ? this.renderImages() : html`<div class="empty">No images.</div>`}
      `;
    }
    // Keep the header (collapse/pop-out) reachable even on an empty chat.
    return html`
      ${this.renderHead()}
      ${this.collapsed
        ? null
        : this._images.length
          ? this.renderImages()
          : html`<div class="empty">No images.</div>`}
    `;
  }
}

customElements.define("media-rail", MediaRail);
