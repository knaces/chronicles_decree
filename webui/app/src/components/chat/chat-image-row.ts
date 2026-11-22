import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import type { ImageView } from "../../api/types";

// One generated image card row (display-only, interleaved with turns).
// Variants of the same generation share one row: the arrows switch between
// them, and the inspector opens the regenerator.
export class ChatImageRow extends LitElement {
  static properties = {
    image: { attribute: false },
    variants: { attribute: false },
    variantIndex: { state: true },
    collapsed: { type: Boolean, reflect: true },
    _expanded: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .image-card {
        margin: 6px 20px;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        overflow: hidden;
        background: var(--bg);
      }
      .image-card img {
        display: block;
        width: 100%;
        max-height: 420px;
        object-fit: contain;
        background: #111;
      }
      .image-card img.thumb {
        width: 100%;
        max-height: 84px;
        object-fit: cover;
        cursor: pointer;
      }
      .image-placeholder {
        width: 100%;
        aspect-ratio: 16 / 9;
        display: grid;
        place-items: center;
        color: var(--muted);
        background: repeating-linear-gradient(45deg, #151515, #151515 10px, #1b1b1b 10px, #1b1b1b 20px);
      }
      .image-placeholder.slim {
        aspect-ratio: auto;
        min-height: 44px;
      }
      .image-placeholder.error {
        color: var(--danger);
      }
      .meta {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-hint);
        color: var(--muted);
        padding: 4px 6px;
      }
      .spacer {
        flex: 1;
      }
      .muted {
        color: var(--muted);
      }
      .variants {
        display: flex;
        gap: 2px;
        align-items: center;
      }
      .variants button {
        padding: 0 5px;
        line-height: 1.4;
      }
      button.link {
        border: none;
        background: none;
        color: var(--accent);
        padding: 0 4px;
      }
    `,
  ];

  declare image: ImageView;
  declare variants: ImageView[];
  declare variantIndex: number;
  declare collapsed: boolean;
  declare _expanded: boolean;

  constructor() {
    super();
    this.image = {} as ImageView;
    this.variants = [];
    this.variantIndex = 0;
    this.collapsed = false;
    this._expanded = false;
  }

  private get siblings(): ImageView[] {
    return this.variants.length ? this.variants : [this.image];
  }

  private showFull(): boolean {
    return !this.collapsed || this._expanded;
  }

  private step(delta: number): void {
    const total = this.siblings.length;
    if (total < 2) return;
    const next = (this.variantIndex + delta + total) % total;
    this.dispatchEvent(
      new CustomEvent<number>("select-variant", {
        detail: next,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  render() {
    const image = this.image;
    const siblings = this.siblings;
    const index = Math.min(Math.max(this.variantIndex, 0), siblings.length - 1);
    const pending = image.status === "queued" || image.status === "generating";
    const full = this.showFull();
    return html`
      <div class="image-card ${image.status}">
        ${pending
          ? html`<div class="image-placeholder ${full ? "" : "slim"}"><span>image ${image.status}…</span></div>`
          : image.status === "ready"
            ? html`<img
                class=${full ? "" : "thumb"}
                src=${image.url}
                alt=${image.prompt || "generated image"}
                loading="lazy"
                title=${full ? "" : "Click to expand"}
                @click=${() => (this.collapsed ? (this._expanded = !this._expanded) : null)}
              />`
            : html`<div class="image-placeholder error ${full ? "" : "slim"}">
                <span>${image.status}${image.error ? `: ${image.error}` : ""}</span>
              </div>`}
        <div class="meta">
          <span>image #${image.id}</span>
          ${siblings.length > 1
            ? html`<span class="variants">
                <button title="Previous variant" @click=${() => this.step(-1)}>‹</button>
                <span>${index + 1}/${siblings.length}</span>
                <button title="Next variant" @click=${() => this.step(1)}>›</button>
              </span>`
            : null}
          ${image.origin ? html`<span class="muted">${image.origin}</span>` : null}
          ${image.width && image.height ? html`<span class="muted">${image.width}×${image.height}</span>` : null}
          ${image.prompt ? html`<span class="muted">${image.prompt.slice(0, 80)}</span>` : null}
          <span class="spacer"></span>
          ${this.collapsed
            ? html`<button class="link" @click=${() => (this._expanded = !this._expanded)}>
                ${this._expanded ? "collapse" : "expand"}
              </button>`
            : null}
          <button title="Prompt and generator overrides" @click=${() => this.emit("inspect-image", image)}>
            details
          </button>
          ${image.status === "error"
            ? html`<button title="Queue this image again" @click=${() => this.emit("regenerate-image", image)}>
                retry
              </button>`
            : null}
          <button @click=${() => this.emit("delete-image", image)}>delete</button>
        </div>
      </div>
    `;
  }
}

customElements.define("chat-image-row", ChatImageRow);
