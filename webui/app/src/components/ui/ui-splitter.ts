import { LitElement, html, css } from "lit";

// Draggable divider for resizing a sibling panel. `axis="x"` is a vertical bar
// that changes a width; `axis="y"` is a horizontal bar that changes a height.
// The component owns its value (seeded from `value`, restored from
// `storage-key`) and emits `resize` with the new number; the parent applies it.
export class UISplitter extends LitElement {
  static properties = {
    axis: { type: String },
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    /** Flip the drag direction (the resized panel sits after the bar). */
    invert: { type: Boolean },
    defaultValue: { type: Number, attribute: "default-value" },
    storageKey: { type: String, attribute: "storage-key" },
    label: { type: String },
    _value: { state: true },
  };

  static styles = css`
    :host {
      flex: 0 0 auto;
      position: relative;
      display: block;
      background: transparent;
      touch-action: none;
      outline: none;
    }
    :host([axis="x"]) {
      width: 6px;
      cursor: col-resize;
    }
    :host([axis="y"]) {
      height: 6px;
      cursor: row-resize;
    }
    .bar {
      position: absolute;
      inset: 0;
    }
    :host::before {
      content: "";
      position: absolute;
      inset: 0;
      margin: auto;
      background: var(--border);
      border-radius: 2px;
      transition: background 120ms ease;
    }
    :host([axis="x"])::before {
      width: 1px;
      height: 100%;
    }
    :host([axis="y"])::before {
      height: 1px;
      width: 100%;
    }
    :host(:hover)::before,
    :host(:focus-visible)::before {
      background: var(--accent);
    }
    :host(:focus-visible) {
      box-shadow: 0 0 0 1px var(--accent);
      border-radius: 3px;
    }
  `;

  declare axis: "x" | "y";
  declare value: number;
  declare min: number;
  declare max: number;
  declare invert: boolean;
  declare defaultValue: number;
  declare storageKey: string;
  declare label: string;
  declare _value: number;
  private dragging = false;

  constructor() {
    super();
    this.axis = "x";
    this.value = 300;
    this.min = 160;
    this.max = 640;
    this.invert = false;
    this.defaultValue = 0;
    this.storageKey = "";
    this.label = "Resize panel";
    this._value = 300;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this._value = this.clamp(this.restore() ?? this.value);
    // Keep the controlled `value` in sync with a restored storage size so the
    // first update does not overwrite it with the component default.
    this.value = this._value;
    // Let the parent apply the restored size after its first render.
    queueMicrotask(() => this.emit());
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("value") && !this.dragging) {
      this._value = this.clamp(this.value);
    }
  }

  private clamp(next: number): number {
    const min = Math.min(this.min, this.max);
    const max = Math.max(this.min, this.max);
    return Math.round(Math.min(max, Math.max(min, next)));
  }

  private restore(): number | null {
    if (!this.storageKey) return null;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw === null) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private persist(): void {
    if (!this.storageKey) return;
    try {
      localStorage.setItem(this.storageKey, String(this._value));
    } catch {
      // storage unavailable
    }
  }

  private emit(): void {
    this.dispatchEvent(
      new CustomEvent<number>("resize", {
        detail: this._value,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private apply(next: number): void {
    const value = this.clamp(next);
    if (value === this._value) return;
    this._value = value;
    this.emit();
  }

  private reset(): void {
    this.apply(this.defaultValue || this.value);
    this.persist();
  }

  private start(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    this.dragging = true;
    const axis = this.axis === "y" ? "y" : "x";
    const origin = axis === "x" ? event.clientX : event.clientY;
    const startValue = this._value;
    const previousSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    const move = (ev: PointerEvent) => {
      const delta = (axis === "x" ? ev.clientX : ev.clientY) - origin;
      this.apply(startValue + (this.invert ? -delta : delta));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.userSelect = previousSelect;
      this.dragging = false;
      this.persist();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  private onKey(event: KeyboardEvent): void {
    const axis = this.axis === "y" ? "y" : "x";
    const step = event.shiftKey ? 40 : 12;
    const forward = axis === "x" ? "ArrowRight" : "ArrowDown";
    const back = axis === "x" ? "ArrowLeft" : "ArrowUp";
    let next: number | null = null;
    if (event.key === forward) next = this._value + (this.invert ? -step : step);
    else if (event.key === back) next = this._value + (this.invert ? step : -step);
    else if (event.key === "Home") next = this.min;
    else if (event.key === "End") next = this.max;
    else if (event.key === "Enter") {
      event.preventDefault();
      this.reset();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    this.apply(next);
    this.persist();
  }

  render() {
    const axis = this.axis === "y" ? "y" : "x";
    return html`
      <div
        class="bar"
        role="separator"
        aria-orientation=${axis === "x" ? "vertical" : "horizontal"}
        aria-label=${this.label}
        aria-valuemin=${this.min}
        aria-valuemax=${this.max}
        aria-valuenow=${this._value}
        tabindex="0"
        title=${`${this.label} — drag, arrow keys, double-click to reset`}
        @pointerdown=${this.start}
        @keydown=${this.onKey}
        @dblclick=${this.reset}
      ></div>
    `;
  }
}

customElements.define("ui-splitter", UISplitter);
