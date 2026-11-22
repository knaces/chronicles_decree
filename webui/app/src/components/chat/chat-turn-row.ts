import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import type { ChatTurn } from "../../api/types";
import "./turn-view";

// One committed history row. The message shape lives in `turn-view`; this
// wrapper owns the history-specific action cluster (details, edit, branch,
// move, delete) and forwards the events the history panel handles.
export class ChatTurnRow extends LitElement {
  static properties = {
    turn: { attribute: false },
    prevId: { type: Number },
    downBefore: { type: Number },
    focused: { type: Boolean },
    draftDirty: { type: Boolean },
    browser: { type: Boolean },
    selectionMode: { type: Boolean },
    selected: { type: Boolean },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .icons {
        display: flex;
        flex-wrap: wrap;
        gap: 2px;
        align-items: center;
        justify-content: flex-end;
      }
      .icons .icon {
        padding: 0 4px;
        line-height: 16px;
        font-size: var(--font-label);
        border-color: transparent;
        background: transparent;
        color: var(--muted);
      }
      .icons .icon:hover:not(:disabled) {
        color: var(--accent);
        border-color: var(--border);
      }
      .icons .icon.danger:hover:not(:disabled) {
        color: var(--danger);
        border-color: var(--danger);
      }
    `,
  ];

  declare turn: ChatTurn;
  declare prevId: number;
  declare downBefore: number;
  declare focused: boolean;
  declare draftDirty: boolean;
  declare browser: boolean;
  declare selectionMode: boolean;
  declare selected: boolean;

  constructor() {
    super();
    this.turn = { id: 0, ts: 0, role: "system", member: null, text: "", compressed: false, position: 0 };
    this.prevId = 0;
    this.downBefore = -1;
    this.focused = false;
    this.draftDirty = false;
    this.browser = false;
    this.selectionMode = false;
    this.selected = false;
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  /** Starts editing through the shared turn view. */
  private beginEdit(): void {
    const view = this.renderRoot.querySelector("turn-view") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    view?.beginEdit?.();
  }

  render() {
    const turn = this.turn;
    return html`
      <turn-view
        .turn=${turn}
        .browser=${this.browser}
        .focused=${this.focused}
        .editable=${!this.browser && !this.draftDirty && !this.selectionMode}
        .selectionMode=${this.selectionMode}
        .selected=${this.selected}
      >
        <div slot="actions" class="icons">
          ${this.selectionMode
            ? null
            : html`
                <button
                  class="icon"
                  title="Turn data (original / compressed / summary / payload)"
                  @click=${() => this.emit("open-turn-detail", turn)}
                >ⓘ</button>
                ${this.browser
                  ? html`<button
                      class="icon"
                      title="Jump to this turn in history"
                      @click=${() => this.emit("jump-turn", turn)}
                    >↗</button>`
                  : html`
                      <button
                        class="icon"
                        title="Edit this turn"
                        ?disabled=${this.draftDirty}
                        @click=${() => this.beginEdit()}
                      >✎</button>
                      <button
                        class="icon"
                        title="Branch chat from this turn"
                        ?disabled=${this.draftDirty}
                        @click=${() => this.emit("branch-turn", turn)}
                      >⧉</button>
                      ${this.prevId > 0
                        ? html`<button
                            class="icon"
                            title="Move up"
                            ?disabled=${this.draftDirty}
                            @click=${() => this.emit("move-turn", { turn, before: this.prevId })}
                          >↑</button>`
                        : null}
                      ${this.downBefore >= 0
                        ? html`<button
                            class="icon"
                            title="Move down"
                            ?disabled=${this.draftDirty}
                            @click=${() => this.emit("move-turn", { turn, before: this.downBefore })}
                          >↓</button>`
                        : null}
                      <button
                        class="icon danger"
                        title="Delete turn"
                        ?disabled=${this.draftDirty}
                        @click=${() => this.emit("delete-turn", turn)}
                      >✕</button>
                    `}
              `}
        </div>
      </turn-view>
    `;
  }
}

customElements.define("chat-turn-row", ChatTurnRow);
