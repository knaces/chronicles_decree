import { LitElement, html, css } from "lit";
import type { TemplateResult } from "lit";
import { rowOffsets, rowRange } from "../../state/virtual";

export type Key = string | number;

interface VirtualLayout {
  keys: Key[];
  sizes: number[];
  offsets: number[];
  total: number;
  loaderTop: number;
}

interface Anchor {
  key: Key;
  delta: number;
}

/**
 * PrimeVue-style virtual scroller with measured variable row heights.
 * `itemSize` is only the fallback before a row has been measured.
 */
export class VirtualScroller<T = unknown> extends LitElement {
  static properties = {
    items: { attribute: false },
    itemSize: { type: Number, attribute: "item-size" },
    numToleratedItems: { type: Number, attribute: "num-tolerated-items" },
    scrollHeightStyle: { type: String, attribute: "scroll-height" },
    loading: { type: Boolean },
    lazy: { type: Boolean },
    appendOnly: { type: Boolean, attribute: "append-only" },
    loaderPosition: { type: String, attribute: "loader-position" },
    renderItem: { attribute: false },
    renderLoader: { attribute: false },
    itemKey: { attribute: false },
  };

  static styles = css`
    :host,
    * {
      box-sizing: border-box;
    }
    :host {
      display: block;
      position: relative;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }
    .viewport {
      height: 100%;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      position: relative;
      scrollbar-gutter: stable;
    }
    .spacer {
      position: relative;
      width: 100%;
    }
    .row {
      position: absolute;
      left: 0;
      right: 0;
      box-sizing: border-box;
    }
    .loader {
      position: absolute;
      left: 0;
      right: 0;
      display: grid;
      place-items: center;
      min-height: 36px;
      color: var(--muted);
      font-size: var(--font-label);
    }
  `;

  declare items: T[];
  declare itemSize: number;
  declare numToleratedItems: number;
  declare scrollHeightStyle: string;
  declare loading: boolean;
  declare lazy: boolean;
  declare appendOnly: boolean;
  declare loaderPosition: "start" | "end";
  declare renderItem: (item: T, index: number) => TemplateResult;
  declare renderLoader: () => TemplateResult;
  declare itemKey: ((item: T, index: number) => Key) | null;

  private heights = new Map<Key, number>();
  private layout: VirtualLayout | null = null;
  private viewportHeight = 0;
  private listScrollTop = 0;
  private lastRange = { first: -1, last: -1 };
  private pendingAnchor: Anchor | null = null;
  private pendingScrollIndex: number | null = null;
  private lastItemCount = -1;
  private lazyArmed = true;
  private stickToBottom = true;
  private rowObserver?: ResizeObserver;
  private hostObserver?: ResizeObserver;
  private observed = new Set<Element>();
  private scrollEndTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    super();
    this.items = [];
    this.itemSize = 120;
    this.numToleratedItems = 4;
    this.scrollHeightStyle = "100%";
    this.loading = false;
    this.lazy = false;
    this.appendOnly = false;
    this.loaderPosition = "end";
    this.renderItem = () => html``;
    this.renderLoader = () => html`<div class="loader">loading…</div>`;
    this.itemKey = null;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== "undefined") {
      this.rowObserver = new ResizeObserver((entries) => this.onRowResize(entries));
      this.hostObserver = new ResizeObserver((entries) => {
        const height = entries[0]?.contentRect.height ?? 0;
        if (height > 0 && Math.abs(height - this.viewportHeight) > 0.5) {
          this.viewportHeight = height;
          this.requestUpdate();
        }
      });
      this.hostObserver.observe(this);
    }
    this.syncViewport();
  }

  disconnectedCallback(): void {
    this.rowObserver?.disconnect();
    this.hostObserver?.disconnect();
    if (this.scrollEndTimer) clearTimeout(this.scrollEndTimer);
    super.disconnectedCallback();
  }

  /** Called by the parent after jumping to a known item. */
  scrollToIndex(index: number, behavior: ScrollBehavior = "auto"): void {
    const layout = this.ensureLayout();
    if (layout.keys.length === 0) return;
    const target = Math.max(0, Math.min(Math.floor(index), layout.keys.length - 1));
    this.stickToBottom = false;
    this.pendingScrollIndex = target;
    const viewport = this.viewport();
    if (!viewport) return;
    const top = layout.offsets[target] ?? 0;
    if (behavior === "smooth" && typeof viewport.scrollTo === "function") {
      viewport.scrollTo({ top, behavior });
    } else {
      viewport.scrollTop = top;
    }
    this.pendingScrollIndex = null;
  }

  /** Centers one item in the viewport (jump-to-turn / search hit). */
  scrollToIndexCentered(index: number, behavior: ScrollBehavior = "auto"): void {
    const layout = this.ensureLayout();
    if (layout.keys.length === 0) return;
    const target = Math.max(0, Math.min(Math.floor(index), layout.keys.length - 1));
    const viewport = this.viewport();
    if (!viewport) return;
    const size = layout.sizes[target] ?? this.itemSize;
    const top = Math.max(
      0,
      (layout.offsets[target] ?? 0) - Math.max(0, (viewport.clientHeight - size) / 2),
    );
    this.stickToBottom = false;
    if (behavior === "smooth" && typeof viewport.scrollTo === "function") {
      viewport.scrollTo({ top, behavior });
    } else {
      viewport.scrollTop = top;
    }
  }

  scrollToBottom(behavior: ScrollBehavior = "auto"): void {    const viewport = this.viewport();
    if (!viewport) return;
    this.stickToBottom = true;
    const top = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (behavior === "smooth" && typeof viewport.scrollTo === "function") {
      viewport.scrollTo({ top, behavior });
    } else {
      viewport.scrollTop = top;
    }
  }

  isAtBottom(slack = 48): boolean {
    const viewport = this.viewport();
    if (!viewport) return true;
    return viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - slack;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      changed.has("items") ||
      changed.has("loading") ||
      changed.has("itemSize") ||
      changed.has("loaderPosition")
    ) {
      const anchor = this.captureAnchor();
      if (anchor) this.pendingAnchor = anchor;
      this.layout = null;
      const count = (this.items ?? []).length;
      if (count !== this.lastItemCount) this.lazyArmed = true;
      this.lastItemCount = count;
    }
  }

  protected updated(): void {
    this.layout = this.ensureLayout();
    this.observeRows();
    const viewport = this.viewport();
    if (viewport) {
      if (this.pendingScrollIndex !== null) {
        viewport.scrollTop = this.layout.offsets[this.pendingScrollIndex] ?? 0;
        this.pendingScrollIndex = null;
      } else if (this.pendingAnchor) {
        const index = this.layout.keys.indexOf(this.pendingAnchor.key);
        if (index >= 0) {
          viewport.scrollTop = Math.max(0, (this.layout.offsets[index] ?? 0) + this.pendingAnchor.delta);
        }
        this.pendingAnchor = null;
      }
      if (this.stickToBottom) {
        viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      }
      this.viewportHeight = viewport.clientHeight || this.viewportHeight;
      this.listScrollTop = viewport.scrollTop;
    }
    this.emitRange();
  }

  private viewport(): HTMLElement | null {
    return this.renderRoot.querySelector(".viewport") as HTMLElement | null;
  }

  private syncViewport(): void {
    const viewport = this.viewport();
    if (!viewport) return;
    this.viewportHeight = viewport.clientHeight || this.viewportHeight;
    this.listScrollTop = viewport.scrollTop;
  }

  private keyFor(item: T, index: number): Key {
    if (this.itemKey) return this.itemKey(item, index);
    if (item && typeof item === "object" && "id" in item) {
      return (item as { id: Key }).id;
    }
    return index;
  }

  private loaderHeight(): number {
    return Math.max(36, Math.round(Math.max(24, this.itemSize || 120) * 0.4));
  }

  private ensureLayout(): VirtualLayout {
    if (this.layout) return this.layout;
    const items = this.items ?? [];
    const keys = items.map((item, index) => this.keyFor(item, index));
    const fallback = Math.max(24, this.itemSize || 120);
    const sizes = keys.map((key) => this.heights.get(key) ?? fallback);
    const { offsets, total } = rowOffsets(sizes);
    const loaderSize = this.loaderHeight();
    let finalTotal = total;
    let loaderTop = total;
    if (this.loading) {
      if (this.loaderPosition === "start") {
        for (let i = 0; i < offsets.length; i++) offsets[i] += loaderSize;
        finalTotal += loaderSize;
        loaderTop = 0;
      } else {
        loaderTop = total;
        finalTotal += loaderSize;
      }
    }
    this.layout = {
      keys,
      sizes,
      offsets,
      total: finalTotal,
      loaderTop,
    };
    return this.layout;
  }

  private captureAnchor(): Anchor | null {
    const layout = this.layout;
    const viewport = this.viewport();
    if (!layout || !viewport || layout.keys.length === 0) return null;
    const { start } = rowRange(
      layout.offsets,
      layout.sizes,
      layout.total,
      viewport.scrollTop,
      viewport.clientHeight || this.viewportHeight || 400,
      this.numToleratedItems,
    );
    const key = layout.keys[start];
    if (key === undefined) return null;
    return {
      key,
      delta: viewport.scrollTop - (layout.offsets[start] ?? 0),
    };
  }

  private onRowResize(entries: ResizeObserverEntry[]): void {
    const layout = this.layout;
    if (!layout) return;
    const anchor = this.captureAnchor();
    let changed = false;
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      const index = Number(el.dataset.vindex);
      const key = layout.keys[index];
      if (key === undefined) continue;
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (!Number.isFinite(height) || height <= 0) continue;
      if (Math.abs((this.heights.get(key) ?? 0) - height) <= 0.5) continue;
      this.heights.set(key, height);
      changed = true;
    }
    if (!changed) return;
    if (anchor && !this.pendingAnchor) this.pendingAnchor = anchor;
    this.layout = null;
    this.requestUpdate();
  }

  private observeRows(): void {
    const observer = this.rowObserver;
    if (!observer) return;
    const rows = new Set(this.renderRoot.querySelectorAll(".row"));
    for (const el of [...this.observed]) {
      if (!rows.has(el)) {
        observer.unobserve(el);
        this.observed.delete(el);
      }
    }
    for (const el of rows) {
      if (!this.observed.has(el)) {
        observer.observe(el);
        this.observed.add(el);
      }
    }
  }

  private onScroll(e: Event): void {
    const viewport = e.target as HTMLElement;
    this.listScrollTop = viewport.scrollTop;
    this.viewportHeight = viewport.clientHeight || this.viewportHeight;
    this.stickToBottom = this.isAtBottom(8);
    if (
      this.lazy &&
      !this.loading &&
      this.lazyArmed &&
      viewport.scrollTop <= Math.max(24, this.itemSize * 0.5)
    ) {
      this.lazyArmed = false;
      const range = this.visibleRange();
      this.dispatchEvent(
        new CustomEvent("lazy-load", {
          detail: { first: range.start, last: range.end, direction: "backward" },
          bubbles: true,
          composed: true,
        }),
      );
    }
    if (this.scrollEndTimer) clearTimeout(this.scrollEndTimer);
    this.scrollEndTimer = setTimeout(() => {
      this.dispatchEvent(new CustomEvent("scroll-end", { bubbles: true, composed: true }));
    }, 120);
    this.requestUpdate();
  }

  private visibleRange(): { start: number; end: number } {
    const layout = this.ensureLayout();
    return rowRange(
      layout.offsets,
      layout.sizes,
      layout.total,
      this.listScrollTop,
      this.viewportHeight || 400,
      Math.max(0, this.numToleratedItems),
    );
  }

  private emitRange(): void {
    const range = this.visibleRange();
    if (range.start === this.lastRange.first && range.end === this.lastRange.last) return;
    this.lastRange = { first: range.start, last: range.end };
    this.dispatchEvent(
      new CustomEvent("scroll-index-change", {
        detail: { first: range.start, last: range.end },
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const layout = this.ensureLayout();
    const range = rowRange(
      layout.offsets,
      layout.sizes,
      layout.total,
      this.listScrollTop,
      this.viewportHeight || 400,
      Math.max(0, this.numToleratedItems),
    );
    const styleHeight = /^\d+$/.test(this.scrollHeightStyle)
      ? `${this.scrollHeightStyle}px`
      : this.scrollHeightStyle;
    const loader = this.renderLoader();
    const visible = (this.items ?? []).slice(range.start, range.end);
    return html`
      <div
        class="viewport"
        style="height:${styleHeight}"
        @scroll=${this.onScroll}
      >
        <div class="spacer" style="height:${layout.total}px">
          ${this.loading && this.loaderPosition === "start"
            ? html`<div class="loader" style="top:0;height:${this.loaderHeight()}px">${loader}</div>`
            : null}
          ${visible.map((item, offset) => {
            const index = range.start + offset;
            return html`<div
              class="row"
              data-vindex=${index}
              style="top:${layout.offsets[index]}px"
            >${this.renderItem(item, index)}</div>`;
          })}
          ${this.loading && this.loaderPosition !== "start"
            ? html`<div class="loader" style="top:${layout.loaderTop}px;height:${this.loaderHeight()}px">${loader}</div>`
            : null}
        </div>
      </div>
    `;
  }
}

customElements.define("virtual-scroller", VirtualScroller);
