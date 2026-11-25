import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { dismissToast, subscribeToasts, type ToastItem } from "../../state/toast";

// Bottom-right toast stack, mounted once in app-shell.
export class ToastHost extends LitElement {
  static properties = {
    _items: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        right: 12px;
        bottom: 12px;
        z-index: 200;
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-width: min(360px, calc(100vw - 24px));
        pointer-events: none;
      }
      .toast {
        pointer-events: auto;
        display: flex;
        gap: var(--space-2);
        align-items: flex-start;
        padding: 8px 10px;
        border: 1px solid var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        font-size: var(--font-label);
        animation: slide-in 0.16s ease-out;
      }
      .toast.success {
        border-left-color: var(--success);
      }
      .toast.error {
        border-left-color: var(--danger);
      }
      .msg {
        flex: 1;
        min-width: 0;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .close {
        padding: 0 4px;
        border: 0;
        background: transparent;
        color: var(--muted);
        line-height: 1;
      }
      @keyframes slide-in {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
      }
    `,
  ];

  declare _items: ToastItem[];
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._items = [];
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeToasts((items) => {
      this._items = items;
    });
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  render() {
    return this._items.map(
      (item) => html`
        <div class="toast ${item.kind}" role="status">
          <span class="msg">${item.message}</span>
          <button class="close" title="dismiss" @click=${() => dismissToast(item.id)}>×</button>
        </div>
      `,
    );
  }
}

customElements.define("toast-host", ToastHost);
