import { LitElement, css, html, nothing } from "lit";
import { sharedStyles } from "./styles";

const PATHS: Record<string, string> = {
  "chevron-down": "M4 6l4 4 4-4",
  "chevron-right": "M6 4l4 4-4 4",
  "chevron-up": "M4 10l4-4 4 4",
  check: "M3 8.5 6 11.5 13 4.5",
  close: "M4 4l8 8M12 4l-8 8",
  search: "M7 12a5 5 0 1 1 0-10 5 5 0 0 1 0 10ZM10.5 10.5 14 14",
  plus: "M8 3v10M3 8h10",
  minus: "M3 8h10",
  edit: "M3 13h3l7-7-3-3-7 7v3Z",
  trash: "M4 5h8M6 5V3h4v2M5 5l1 9h4l1-9",
  info: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM8 7v4M8 5h.01",
  warning: "M8 2 2 14h12L8 2ZM8 6v4M8 12h.01",
  spinner: "M8 2a6 6 0 1 1-6 6",
};

/**
 * One shared icon primitive. Icons are inline SVG paths so they inherit
 * currentColor and do not pull a font or image dependency. `label` makes the
 * icon meaningful to assistive tech; without it the icon is decorative.
 */
export class UiIcon extends LitElement {
  static properties = {
    name: { type: String },
    size: { type: Number },
    label: { type: String },
    spin: { type: Boolean, reflect: true },
  };

  static styles = [
    sharedStyles,
    css`
    :host {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: var(--icon-size, 16px);
      height: var(--icon-size, 16px);
      color: currentColor;
      vertical-align: -0.15em;
    }
    svg {
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    :host([spin]) svg {
      animation: ui-icon-spin 900ms linear infinite;
    }
    @keyframes ui-icon-spin {
      to { transform: rotate(360deg); }
    }
    @media (prefers-reduced-motion: reduce) {
      :host([spin]) svg { animation: none; }
    }
  `,
  ];

  declare name: string;
  declare size: number;
  declare label: string;
  declare spin: boolean;

  constructor() {
    super();
    this.name = "";
    this.size = 16;
    this.label = "";
    this.spin = false;
  }

  protected updated(): void {
    this.style.setProperty("--icon-size", `${this.size}px`);
  }

  render() {
    const path = PATHS[this.name];
    if (!path) return nothing;
    return html`
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        role=${this.label ? "img" : nothing}
        aria-label=${this.label || nothing}
        aria-hidden=${this.label ? nothing : "true"}
      >
        <path d=${path}></path>
      </svg>
    `;
  }
}

customElements.define("ui-icon", UiIcon);
