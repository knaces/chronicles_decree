import { LitElement, html, css } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { sharedStyles } from "../ui/styles";
import { chatSync } from "../../state/chat-sync";
import "./current-turn-slot";

// Current-turn frontier: the user prompt and every reply slot for the newest
// turn, kept outside the virtualized history so committed rows do not rebuild
// the scroller. Each row subscribes to its own slot.
export class CurrentTurnPanel extends LitElement {
  static properties = {
    _keys: { state: true },
    _anchor: { state: true },
    _pending: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        min-height: 0;
      }
      :host([hidden]) {
        display: none;
      }
      .panel {
        display: flex;
        flex-direction: column;
        min-height: 0;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        overflow: hidden;
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        padding: 4px 8px;
        border-bottom: 1px solid var(--border);
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .head h3 {
        margin: 0;
        font-size: calc(var(--font-label) + 1px);
        color: var(--fg);
      }
      .head .spacer {
        flex: 1;
      }
      .badge {
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 6px;
        line-height: 15px;
      }
      .badge.live {
        color: var(--accent);
        border-color: var(--accent);
      }
      .badge.error {
        color: var(--danger);
        border-color: var(--danger);
      }
      .slots {
        overflow-y: auto;
        max-height: min(42vh, 420px);
        padding: 0 0 4px;
      }
      @media (max-width: 720px) {
        :host {
          margin: 0 4px;
        }
        .slots {
          max-height: 38vh;
        }
      }
    `,
  ];

  declare _keys: string[];
  declare _anchor: number;
  declare _pending: boolean;
  declare _error: boolean;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._keys = [];
    this._anchor = 0;
    this._pending = false;
    this._error = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = chatSync.subscribe((change) => {
      if (change.layout) this.sync();
      else if (change.history) this.toggleAttribute("hidden", !this.visible());
    });
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private visible(): boolean {
    return chatSync.hasCurrentTurn();
  }

  private sync(): void {
    this._keys = chatSync.slotKeys();
    this._anchor = chatSync.anchor;
    const slots = chatSync.currentSlots();
    this._pending = slots.some((slot) => slot.pending);
    this._error = slots.some((slot) => Boolean(slot.error));
    this.toggleAttribute("hidden", !this.visible());
  }

  render() {
    if (!this.visible()) return html``;
    return html`
      <section class="panel" aria-label="Current turn">
        <div class="head">
          <h3>Current turn</h3>
          ${this._anchor ? html`<span>anchor #${this._anchor}</span>` : null}
          ${this._pending ? html`<span class="badge live">generating</span>` : null}
          ${this._error ? html`<span class="badge error">error</span>` : null}
          <span class="spacer"></span>
        </div>
        <div class="slots">
          ${repeat(
            this._keys,
            (key) => key,
            (key) => html`<current-turn-slot .slotKey=${key}></current-turn-slot>`,
          )}
        </div>
      </section>
    `;
  }
}

customElements.define("current-turn-panel", CurrentTurnPanel);
