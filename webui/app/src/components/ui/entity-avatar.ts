// One reusable avatar/cover: the default gallery image with an initials
// fallback. Square by CSS object-fit, so portraits and covers both work.
import { LitElement, html, css } from "lit";
import { initials } from "../../state/entity-images";

export class EntityAvatar extends LitElement {
  static properties = {
    src: { type: String },
    name: { type: String },
    size: { type: Number },
    round: { type: Boolean, reflect: true },
  };

  declare src: string;
  declare name: string;
  declare size: number;
  declare round: boolean;

  constructor() {
    super();
    this.src = "";
    this.name = "";
    this.size = 36;
    this.round = false;
  }

  static styles = css`
    :host {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      border-radius: var(--radius);
      background: var(--surface-2, #24262d);
      color: var(--muted, #9aa0aa);
      font-weight: 600;
      line-height: 1;
      user-select: none;
    }
    :host([round]) {
      border-radius: 50%;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
  `;

  render() {
    const dimension = `${this.size}px`;
    this.style.width = dimension;
    this.style.height = dimension;
    this.style.fontSize = `${Math.max(10, Math.round(this.size * 0.34))}px`;
    if (!this.src) {
      return html`<span aria-hidden="true">${initials(this.name)}</span>`;
    }
    return html`<img src=${this.src} alt=${this.name ? `${this.name} avatar` : "avatar"} loading="lazy" />`;
  }
}

customElements.define("entity-avatar", EntityAvatar);

declare global {
  interface HTMLElementTagNameMap {
    "entity-avatar": EntityAvatar;
  }
}
