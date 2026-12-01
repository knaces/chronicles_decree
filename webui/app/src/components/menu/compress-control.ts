import { LitElement, css, html } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { dispatchMenuCommand } from "./commands";
import "../ui/ui-slider";

/**
 * Compressor toggle plus its rate slider, shared by the chat and landing menu
 * headers. The default inline form sits in a header; `stack` fits it inside a
 * menu panel. `store.compressorConfig.rate` is 0-1; the slider works in percent.
 */
export class CompressControl extends LitElement {
  static properties = {
    stack: { type: Boolean, reflect: true },
    _enabled: { state: true },
    _rate: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        flex: 0 0 auto;
        min-width: 0;
      }
      :host([stack]) {
        flex-direction: column;
        align-items: stretch;
        gap: var(--space-1);
      }
      .rate {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: var(--font-label);
        color: var(--muted);
        white-space: nowrap;
      }
      .rate ui-slider {
        width: 90px;
      }
      :host([stack]) .rate ui-slider {
        flex: 1 1 auto;
        width: auto;
        min-width: 90px;
      }
      /* Header variant drops the rate on narrow viewports; the panel keeps it. */
      @media (max-width: 900px) {
        :host(:not([stack])) .rate {
          display: none;
        }
      }
    `,
  ];

  declare stack: boolean;
  declare _enabled: boolean;
  declare _rate: number;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.stack = false;
    this._enabled = false;
    this._rate = 0.6;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.sync();
    this.unsubscribe = store.subscribe(() => this.sync());
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private sync(): void {
    this._enabled = store.compressorConfig.enabled;
    this._rate = store.compressorConfig.rate;
  }

  private toggle(): void {
    dispatchMenuCommand(this, { type: "toggle-compressor" });
  }

  private setRate(event: CustomEvent<number>): void {
    dispatchMenuCommand(this, { type: "compressor-rate", rate: Number(event.detail) / 100 });
  }

  private rateRow() {
    const percent = Math.round(this._rate * 100);
    return html`
      <div class="rate">
        <span>rate ${percent}%</span>
        <ui-slider
          .value=${percent}
          min=${40}
          max=${90}
          step=${5}
          aria-label="compression rate"
          @change=${this.setRate}
        ></ui-slider>
      </div>
    `;
  }

  render() {
    return html`
      <button title="Background LLMLingua-2 compression" @click=${this.toggle}>
        Compress: ${this._enabled ? "on" : "off"}
      </button>
      ${this._enabled ? this.rateRow() : null}
    `;
  }
}

customElements.define("compress-control", CompressControl);
