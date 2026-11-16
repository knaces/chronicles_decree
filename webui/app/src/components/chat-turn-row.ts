import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { reasoningOf } from "../state/turn-meta";
import { ownerLabel, formatTurnTime } from "../state/turn-format";
import type { ChatTurn } from "../api/types";
import "./inline-edit";

// One committed history row. Owns its styles because virtual scrollers render
// rows inside their own shadow root, where the host page's CSS cannot reach.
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
      .turn {
        padding: 4px 8px 6px;
        margin: 4px 8px;
        border-left: 3px solid var(--border);
        border-radius: 0 4px 4px 0;
      }
      .turn.focused {
        background: rgba(124, 156, 255, 0.12);
        outline: 1px solid var(--accent);
      }
      .turn.selectable {
        cursor: pointer;
      }
      .turn.selectable:hover {
        outline: 1px dashed var(--accent);
      }
      .turn.selected {
        background: rgba(214, 168, 75, 0.12);
        outline: 1px solid #d6a84b;
      }
      .turn.user {
        border-left-color: var(--accent);
      }
      .turn.assistant {
        border-left-color: #6fbf73;
      }
      .turn.greeting {
        border-left-color: #9a7bd0;
      }
      .turn.system {
        border-left-color: var(--muted);
        color: var(--muted);
      }
      .turn.party {
        border-left-color: #c58b3e;
      }
      .turn.universe {
        border-left-color: #6f86bf;
      }
      .turn.browser .text-body {
        max-height: 220px;
        overflow: auto;
      }
      .turn-head {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        color: var(--muted);
        margin: 0 0 3px;
        min-height: 20px;
      }
      .turn-line {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .turn-line .turn-no {
        color: var(--fg);
        opacity: 0.85;
      }
      .turn-line .owner {
        color: var(--fg);
        font-weight: 600;
      }
      .turn-line .time {
        color: var(--muted);
      }
      .turn-line .badge {
        display: inline-block;
        margin-left: 6px;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
        font-size: 10px;
        color: var(--muted);
        line-height: 15px;
      }
      .icons {
        display: flex;
        flex: 0 0 auto;
        gap: 2px;
        align-items: center;
        margin-left: auto;
        opacity: 0.55;
      }
      .turn:hover .icons,
      .icons:focus-within {
        opacity: 1;
      }
      .icons .icon {
        padding: 0 4px;
        line-height: 16px;
        font-size: 12px;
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
      .thinking {
        margin: 2px 0 4px;
        border: 1px dashed var(--border);
        border-radius: 6px;
        padding: 2px 6px;
        font-size: 11px;
        color: var(--muted);
      }
      .thinking summary {
        cursor: pointer;
        color: var(--muted);
      }
      .thinking-text {
        white-space: pre-wrap;
        margin-top: 4px;
        max-height: 260px;
        overflow: auto;
        font-style: italic;
      }
      .summary {
        font-size: 11px;
        color: var(--muted);
        margin-bottom: 2px;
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

  /** Starts editing from the header action. */
  private beginEdit(): void {
    const editor = this.renderRoot.querySelector("inline-edit") as
      | (HTMLElement & { beginEdit?: () => void })
      | null;
    editor?.beginEdit?.();
  }

  render() {
    const turn = this.turn;
    const reasoning = reasoningOf(turn.meta);
    const summary = turn.summary ?? "";
    return html`
      <div
        class="turn ${turn.role} ${turn.origin ?? ""} ${this.focused ? "focused" : ""} ${this.browser ? "browser" : ""} ${this.selectionMode ? "selectable" : ""} ${this.selected ? "selected" : ""}"
        title=${summary}
        @click=${this.selectionMode
          ? () => this.emit("select-turn", turn)
          : undefined}
      >
        <div class="turn-head">
          <span class="turn-line">
            <span class="turn-no">#${turn.id}</span><span>: </span><span class="owner">${ownerLabel(turn)}</span><span> - </span><span class="time">${formatTurnTime(turn.ts)}</span>${turn.origin ? html`<span class="badge">${turn.origin}</span>` : null}${turn.compressed ? html`<span class="badge">compressed</span>` : null}
          </span>
          <div class="icons">
            ${this.selectionMode
              ? null
              : this.browser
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
          </div>
        </div>
        ${this.browser && summary ? html`<div class="summary">${summary}</div>` : null}
        ${reasoning
          ? html`<details class="thinking">
              <summary>thinking · ${reasoning.length} chars</summary>
              <div class="thinking-text">${reasoning}</div>
            </details>`
          : null}
        <div class="text-body">
          <inline-edit
            .value=${turn.text}
            .editable=${!this.browser && !this.draftDirty && !this.selectionMode}
            .hideAction=${true}
            @save=${(e: CustomEvent<{ text: string }>) =>
              this.emit("save-turn", { turn, text: e.detail.text })}
          ></inline-edit>
        </div>
      </div>
    `;
  }
}

customElements.define("chat-turn-row", ChatTurnRow);
