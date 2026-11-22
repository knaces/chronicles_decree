import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import type { DraftState } from "../../api/types";
import "./inline-edit";

// One generation variant at a time with arrows, numbered variants, and
// commit. Used by last-reply boxes and the party manager mirror.
export class DraftCarousel extends LitElement {
  static properties = {
    draft: { type: Object },
    text: { type: String },
    busy: { type: Boolean },
    editable: { type: Boolean },
    hideAction: { type: Boolean },
    _editing: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .text {
        white-space: pre-wrap;
        min-height: 1.4em;
        margin: 2px 0 6px;
      }
      .controls {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        flex-wrap: wrap;
      }
      .arrow {
        padding: 0 6px;
        line-height: 20px;
        font-size: var(--font-hint);
      }
      .numbers {
        display: flex;
        gap: 2px;
        flex-wrap: wrap;
        max-width: 100%;
      }
      .num {
        min-width: 20px;
        padding: 0 4px;
        line-height: 20px;
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
      }
      .num.current {
        color: #11151c;
        background: var(--accent);
        border-color: var(--accent);
      }
      .muted {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .dot {
        color: var(--accent);
        font-size: calc(var(--font-hint) - 1px);
      }
      .commit {
        margin-left: auto;
        padding: 0 8px;
        line-height: 20px;
        font-size: var(--font-hint);
      }
    `,
  ];

  declare draft: DraftState | null;
  declare text: string;
  declare busy: boolean;
  declare editable: boolean;
  declare hideAction: boolean;
  declare _editing: boolean;

  constructor() {
    super();
    this.draft = null;
    this.text = "";
    this.busy = false;
    this.editable = false;
    this.hideAction = false;
    this._editing = false;
  }

  /** Public entry point for a box header's edit action. */
  beginEdit(): void {
    const editor = this.renderRoot.querySelector("inline-edit") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    editor?.beginEdit?.();
  }

  private select(index: number): void {
    const sw = this.draft;
    if (!sw || this.busy || index < 0 || index >= sw.total || index === sw.index) return;
    this.dispatchEvent(new CustomEvent<number>("select", { detail: index, bubbles: true, composed: true }));
  }

  private commit(): void {
    if (this.busy) return;
    this.dispatchEvent(new CustomEvent("commit", { bubbles: true, composed: true }));
  }

  render() {
    const sw = this.draft;
    const total = sw?.total ?? 0;
    const index = sw?.index ?? 0;
    const numbers = Array.from({ length: total }, (_, i) => i);
    const locked = this.busy || this._editing;
    return html`
      <inline-edit
        .value=${this.text}
        .editable=${this.editable}
        .busy=${this.busy}
        .hideAction=${this.hideAction}
        @editing-change=${(e: CustomEvent<boolean>) => (this._editing = e.detail)}
        @save=${(e: CustomEvent<{ text: string }>) =>
          this.dispatchEvent(new CustomEvent("edit", { detail: e.detail, bubbles: true, composed: true }))}
      ></inline-edit>
      ${total > 0
        ? html`
            <div class="controls">
              <button
                class="arrow"
                title="previous variant"
                ?disabled=${locked || index <= 0}
                @click=${() => this.select(index - 1)}
              >◀</button>
              ${total > 1
                ? html`<div class="numbers">
                    ${numbers.map(
                      (i) => html`<button
                        class="num ${i === index ? "current" : ""}"
                        ?disabled=${locked}
                        @click=${() => this.select(i)}
                      >${i + 1}</button>`,
                    )}
                  </div>`
                : null}
              <span class="muted">${index + 1}/${total}</span>
              <button
                class="arrow"
                title="next variant"
                ?disabled=${locked || index >= total - 1}
                @click=${() => this.select(index + 1)}
              >▶</button>
              ${sw?.dirty ? html`<span class="dot" title="unsaved">●</span>` : null}
              ${sw?.dirty
                ? html`<button class="commit" ?disabled=${locked} @click=${this.commit}>commit</button>`
                : null}
            </div>
          `
        : null}
    `;
  }
}

customElements.define("draft-carousel", DraftCarousel);
