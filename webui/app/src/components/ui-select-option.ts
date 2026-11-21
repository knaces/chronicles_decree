import { LitElement, html, css } from "lit";

/**
 * One dropdown row for `ui-select`.
 *
 * This is a component rather than markup inside `ui-select` because virtualized
 * option lists render through `virtual-scroller`'s shadow root: a consumer's
 * CSS cannot reach those rows, which left them as native content-width buttons
 * (white boxes that overflowed the menu). The row owns its presentation here,
 * so both the virtual and plain paths look identical.
 *
 * The host carries `role="option"`/`aria-selected` so the listbox relationship
 * survives the shadow boundary; the inner button is presentation only.
 */
export class UISelectOption extends LitElement {
  static properties = {
    label: { type: String },
    meta: { type: String },
    icon: { type: String },
    iconAlt: { type: String, attribute: "icon-alt" },
    badge: { type: String },
    selected: { type: Boolean, reflect: true },
    active: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
  };

  static styles = css`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      min-width: 0;
      box-sizing: border-box;
      font: inherit;
    }
    :host([disabled]) {
      opacity: 0.45;
      cursor: default;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 6px;
      width: 100%;
      height: 100%;
      min-width: 0;
      box-sizing: border-box;
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      padding: 4px 6px;
      text-align: left;
      color: var(--text);
      font: inherit;
      font-size: calc(var(--font-label) + 1px);
      cursor: pointer;
    }
    .row:hover,
    :host([active]) .row {
      background: rgba(124, 156, 255, 0.12);
    }
    :host([selected]) .label {
      color: var(--accent);
    }
    :host([disabled]) .row {
      cursor: default;
    }
    .icon {
      flex: 0 0 20px;
      width: 20px;
      height: 20px;
      border-radius: var(--radius-sm);
      object-fit: cover;
      background: var(--bg);
    }
    .main {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .label,
    .meta {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .meta {
      font-size: var(--font-hint);
      color: var(--muted);
    }
    .badge {
      flex: 0 0 auto;
      max-width: 40%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: calc(var(--font-hint) - 1px);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: var(--radius-pill);
      padding: 0 5px;
    }
  `;

  declare label: string;
  declare meta: string;
  declare icon: string;
  declare iconAlt: string;
  declare badge: string;
  declare selected: boolean;
  declare active: boolean;
  declare disabled: boolean;

  constructor() {
    super();
    this.label = "";
    this.meta = "";
    this.icon = "";
    this.iconAlt = "";
    this.badge = "";
    this.selected = false;
    this.active = false;
    this.disabled = false;
  }

  render() {
    return html`
      <button
        type="button"
        class="row"
        tabindex="-1"
        role="presentation"
        ?disabled=${this.disabled}
      >
        ${this.icon
          ? html`<img
              class="icon"
              src=${this.icon}
              alt=${this.iconAlt}
              loading="lazy"
              @error=${(e: Event) => {
                (e.target as HTMLImageElement).style.display = "none";
              }}
            />`
          : null}
        <span class="main">
          <span class="label">${this.label}</span>
          ${this.meta ? html`<span class="meta">${this.meta}</span>` : null}
        </span>
        ${this.badge ? html`<span class="badge">${this.badge}</span>` : null}
      </button>
    `;
  }
}

customElements.define("ui-select-option", UISelectOption);
