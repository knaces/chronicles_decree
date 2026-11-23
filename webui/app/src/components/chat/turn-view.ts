import { LitElement, html } from "lit";
import { sharedStyles } from "../ui/styles";
import { turnStyles } from "./turn-styles";
import { reasoningOf } from "../../state/turn-meta";
import { ownerLabel, formatTurnTime } from "../../state/turn-format";
import type { ChatTurn } from "../../api/types";
import "./inline-edit";

// One committed message: header line, optional thinking block, and editable
// body. Used by the history row and by the tail surface so both render the
// exact same message shape. Parents provide their own action buttons through
// the `actions` slot (history icons vs tail text actions).
//
// Emits:
// - select-turn (ChatTurn) when clicked in selection mode
// - save-turn ({turn, text}) when the inline editor saves
export class TurnView extends LitElement {
  static properties = {
    turn: { attribute: false },
    browser: { type: Boolean },
    focused: { type: Boolean },
    editable: { type: Boolean },
    selectionMode: { type: Boolean },
    selected: { type: Boolean },
    actionsVisible: { type: Boolean },
    reasoningOpen: { type: Boolean },
    note: { type: String },
  };

  static styles = [sharedStyles, turnStyles];

  declare turn: ChatTurn;
  declare browser: boolean;
  declare focused: boolean;
  declare editable: boolean;
  declare selectionMode: boolean;
  declare selected: boolean;
  declare actionsVisible: boolean;
  declare reasoningOpen: boolean;
  declare note: string;

  constructor() {
    super();
    this.turn = {
      id: 0,
      ts: 0,
      role: "system",
      member: null,
      text: "",
      compressed: false,
      position: 0,
    };
    this.browser = false;
    this.focused = false;
    this.editable = true;
    this.selectionMode = false;
    this.selected = false;
    this.actionsVisible = false;
    this.reasoningOpen = false;
    this.note = "";
  }

  /** Opens the inline editor from a parent header action. */
  beginEdit(): void {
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
        class="turn ${turn.role} ${turn.origin ?? ""} ${this.focused ? "focused" : ""} ${this.browser ? "browser" : ""} ${this.selectionMode ? "selectable" : ""} ${this.selected ? "selected" : ""} ${this.actionsVisible ? "actions-visible" : ""}"
        title=${summary}
        @click=${this.selectionMode
          ? () =>
              this.dispatchEvent(
                new CustomEvent<ChatTurn>("select-turn", {
                  detail: turn,
                  bubbles: true,
                  composed: true,
                }),
              )
          : undefined}
      >
        <div class="turn-head">
          <span class="turn-line">
            <span class="turn-no">#${turn.id}</span><span>: </span><span class="owner">${ownerLabel(turn)}</span><span> - </span><span class="time">${formatTurnTime(turn.ts)}</span>${turn.origin
              ? html`<span class="badge">${turn.origin}</span>`
              : null}${turn.compressed ? html`<span class="badge">compressed</span>` : null}${turn.meta?.prompt?.stale
              ? html`<span class="badge danger">prompt stale</span>`
              : null}${this.note
              ? html`<span class="badge">${this.note}</span>`
              : null}
          </span>
          <div class="turn-actions"><slot name="actions"></slot></div>
        </div>
        ${this.browser && summary
          ? html`<div class="turn-summary">${summary}</div>`
          : null}
        ${reasoning
          ? html`<details class="thinking" ?open=${this.reasoningOpen}>
              <summary>thinking · ${reasoning.length} chars</summary>
              <div class="thinking-text">${reasoning}</div>
            </details>`
          : null}
        <div class="turn-text">
          <inline-edit
            .value=${turn.text}
            .editable=${this.editable}
            .hideAction=${true}
            @save=${(e: CustomEvent<{ text: string }>) =>
              this.dispatchEvent(
                new CustomEvent("save-turn", {
                  detail: { turn, text: e.detail.text },
                  bubbles: true,
                  composed: true,
                }),
              )}
            @editing-change=${(e: CustomEvent<boolean>) =>
              this.dispatchEvent(
                new CustomEvent("turn-editing-change", {
                  detail: { turn, editing: e.detail },
                  bubbles: true,
                  composed: true,
                }),
              )}
          ></inline-edit>
        </div>
      </div>
    `;
  }
}

customElements.define("turn-view", TurnView);
