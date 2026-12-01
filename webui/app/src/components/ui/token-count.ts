import { LitElement, html, css, nothing } from "lit";
import { sharedStyles } from "./styles";
import { countTexts, tokenConnectionId } from "../../state/tokens";
import { formatCount } from "../../state/format";

const DEBOUNCE_MS = 320;

/**
 * Live token count for editor text (D-094). Counts with the active chat's
 * connection tokenizer (falling back to the default encoding) through one
 * debounced server call; `texts` sums several pieces (a book, a character
 * prompt estimate, all state notes).
 */
export class TokenCount extends LitElement {
  static properties = {
    text: { type: String },
    texts: { attribute: false },
    connectionId: { type: Number, attribute: "connection-id" },
    label: { type: String },
    suffix: { type: String },
    _count: { state: true },
    _encoding: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: inline-flex;
        align-items: center;
      }
      .count {
        color: var(--muted);
        font-size: calc(var(--font-hint) - 1px);
        line-height: 1.2;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .count.zero {
        opacity: 0.65;
      }
    `,
  ];

  declare text: string;
  declare texts: string[] | undefined;
  declare connectionId: number;
  declare label: string;
  declare suffix: string;
  declare _count: number | null;
  declare _encoding: string;

  private timer?: ReturnType<typeof setTimeout>;
  private seq = 0;
  private lastKey = "";

  constructor() {
    super();
    this.text = "";
    this.texts = undefined;
    this.connectionId = 0;
    this.label = "token count";
    this.suffix = "tok";
    this._count = null;
    this._encoding = "";
  }

  disconnectedCallback(): void {
    this.cancel();
    super.disconnectedCallback();
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.seq += 1;
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (
      changed.has("text") ||
      changed.has("texts") ||
      changed.has("connectionId")
    ) {
      this.schedule();
    }
  }

  private schedule(): void {
    const parts = this.texts ?? [this.text];
    const connectionId = this.connectionId || tokenConnectionId();
    const key = `${connectionId}\u0000${parts.join("\u0000")}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.cancel();
    const seq = this.seq;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!parts.some((part) => part.trim())) {
        this._count = 0;
        this._encoding = "";
        return;
      }
      void countTexts(parts, connectionId)
        .then((result) => {
          if (seq !== this.seq) return;
          this._count = result.tokens;
          this._encoding = result.encoding;
        })
        .catch(() => {
          if (seq !== this.seq) return;
          this._count = null;
        });
    }, DEBOUNCE_MS);
  }

  render() {
    if (this._count === null) return nothing;
    const count = formatCount(this._count);
    const title = `${count} ${
      this._encoding ? `${this._encoding} ` : ""
    }tokens`;
    return html`<span
      class="count ${this._count === 0 ? "zero" : ""}"
      role="status"
      aria-label=${`${this.label}: ${title}`}
      title=${title}
      >${count} ${this.suffix}</span
    >`;
  }
}

customElements.define("token-count", TokenCount);
