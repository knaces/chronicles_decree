import { LitElement, html, css } from "lit";
import type { TemplateResult } from "lit";
import { visibleRange } from "../../state/virtual";

// Fixed-height virtualized list. The parent supplies the row template.
//
// Row presentation belongs to this component: templates render inside this
// shadow root, so the owning screen's CSS cannot reach them. Use the provided
// `.row`, `.row-main`, `.row-name`, `.row-meta`, and `.badge` classes (and
// plain <button> actions) so every list stays visually consistent.
export class VirtualList<T = unknown> extends LitElement {
  static properties = {
    items: { attribute: false },
    rowHeight: { type: Number, attribute: "row-height" },
    selectedKey: { attribute: false },
    renderItem: { attribute: false },
    resetKey: { attribute: false },
  };

  static styles = css`
    :host,
    * {
      box-sizing: border-box;
    }
    :host {
      display: block;
      min-height: 0;
      flex: 1;
      overflow: hidden;
    }
    .viewport {
      height: 100%;
      overflow: auto;
      position: relative;
    }
    .spacer {
      position: relative;
    }
    .window {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
    }
    .row {
      height: 100%;
      display: flex;
      gap: 6px;
      align-items: center;
      padding: 4px 8px;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
      color: var(--text);
      font-size: calc(var(--font-label) + 1px);
    }
    .row:hover {
      background: rgba(124, 156, 255, 0.05);
    }
    /* Leading row switch (entry enable/disable): a compact pill so it reads as
       a control, not as a badge, and never takes the row's click. */
    .row .row-toggle {
      flex: 0 0 auto;
      width: 26px;
      height: 15px;
      padding: 0;
      border-radius: var(--radius-pill);
      border: 1px solid var(--border);
      background: var(--bg);
      position: relative;
      cursor: pointer;
    }
    .row .row-toggle::after {
      content: "";
      position: absolute;
      top: 1px;
      left: 1px;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: var(--muted);
      transition: transform 0.12s ease, background 0.12s ease;
    }
    .row .row-toggle.on {
      border-color: var(--accent);
      background: rgba(124, 156, 255, 0.22);
    }
    .row .row-toggle.on::after {
      transform: translateX(11px);
      background: var(--accent);
    }
    .row .row-toggle:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
    .row.selected {
      background: rgba(124, 156, 255, 0.12);
      box-shadow: inset 2px 0 0 var(--accent);
    }
    .row-main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .row-name {
      font-size: calc(var(--font-label) + 1px);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .row-meta {
      font-size: var(--font-hint);
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .row-note {
      font-size: var(--font-hint);
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .badge {
      flex: 0 0 auto;
      font-size: calc(var(--font-hint) - 1px);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: var(--radius-pill);
      padding: 0 5px;
      white-space: nowrap;
    }
    .row button {
      flex: 0 0 auto;
      padding: 0 6px;
      line-height: 18px;
      font: inherit;
      font-size: var(--font-hint);
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      cursor: pointer;
    }
    .row button:hover:not(:disabled) {
      border-color: var(--accent);
    }
    .row button:disabled {
      opacity: 0.45;
      cursor: default;
    }
  `;

  declare items: T[];
  declare rowHeight: number;
  declare selectedKey: string | number | null;
  declare renderItem: (item: T, selectedKey: string | number | null) => TemplateResult;
  declare resetKey: string | number;

  private listScrollTop = 0;
  private viewportHeight = 0;
  private observer?: ResizeObserver;

  constructor() {
    super();
    this.items = [];
    this.rowHeight = 56;
    this.selectedKey = null;
    this.resetKey = "";
    this.renderItem = () => html``;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height ?? 0;
      if (height !== this.viewportHeight) {
        this.viewportHeight = height;
        this.requestUpdate();
      }
    });
    this.observer.observe(this);
  }

  disconnectedCallback(): void {
    this.observer?.disconnect();
    super.disconnectedCallback();
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("resetKey")) {
      this.listScrollTop = 0;
      const viewport = this.renderRoot.querySelector(".viewport") as HTMLElement | null;
      if (viewport) viewport.scrollTop = 0;
    }
  }

  // Scrolls are also a composed signal: screens anchor transient UI (for
  // example a per-row popover) to rows that can leave the rendered window.
  private onScroll(e: Event): void {
    this.listScrollTop = (e.target as HTMLElement).scrollTop;
    this.requestUpdate();
    this.dispatchEvent(
      new CustomEvent("list-scroll", {
        detail: { scrollTop: this.listScrollTop },
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const items = this.items ?? [];
    const rowHeight = this.rowHeight > 0 ? this.rowHeight : 56;
    const height = this.viewportHeight || 400;
    const { start, end } = visibleRange(this.listScrollTop, height, rowHeight, items.length);
    return html`
      <div class="viewport" @scroll=${(e: Event) => this.onScroll(e)}>
        <div class="spacer" style="height:${items.length * rowHeight}px">
          <div class="window" style="transform:translateY(${start * rowHeight}px)">
            ${items.slice(start, end).map(
              (item) => html`<div style="height:${rowHeight}px;overflow:hidden">
                ${this.renderItem(item, this.selectedKey)}
              </div>`,
            )}
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define("virtual-list", VirtualList);
