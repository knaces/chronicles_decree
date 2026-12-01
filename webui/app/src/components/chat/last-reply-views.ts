// Tail markup: committed turns with their action row and live/pending party
// boxes. The element owns subscriptions, snapshots, and actions; these
// functions render and call back into it.
import { html } from "lit";
import type { ChatTurn } from "../../api/types";
import { canSwipe, greetingTurn } from "./last-reply-boxes";
import type { PendingBox } from "./last-reply-boxes";
import "./turn-view";
import "./inline-edit";
import "../ui/ui-rich-text";

/** Tail state and actions the markup dispatches. */
export interface TailHost {
  selectionMode: boolean;
  selectedIds: number[];
  _streaming: boolean;
  _error: string;
  _greetings: string[];
  _greetingIndex: number;
  emit(name: string, turn: ChatTurn): void;
  saveTurn(detail: { turn: ChatTurn; text: string }): void;
  beginEdit(event: Event): void;
  swipeGreeting(delta: number): void;
}

/** Committed tail turns: the newest reply, a trailing prompt, or a greeting. */
export function renderTailTurns(host: TailHost, turns: ChatTurn[]) {
  return turns.map((turn) => {
    const selected = host.selectionMode && (host.selectedIds ?? []).includes(turn.id);
    const isPrompt = turn.role === "user";
    const isGreeting = greetingTurn(turn);
    return html`
      <turn-view
        .turn=${turn}
        .editable=${!host._streaming && !host.selectionMode}
        .selectionMode=${host.selectionMode}
        .selected=${selected}
        .actionsVisible=${true}
        .note=${isPrompt ? "awaiting reply" : ""}
        @select-turn=${(e: CustomEvent<ChatTurn>) => {
          e.stopPropagation();
          host.emit("select-turn", e.detail);
        }}
        @save-turn=${(e: CustomEvent<{ turn: ChatTurn; text: string }>) => {
          e.stopPropagation();
          host.saveTurn(e.detail);
        }}
      >
        <div slot="actions" class="regen-row">
          ${host.selectionMode
            ? html`<span class="selection-hint">${selected ? "selected" : "click to select"}</span>`
            : html`
                <button class="regen" title="Edit this ${isPrompt ? "prompt" : isGreeting ? "greeting" : "turn"}" @click=${host.beginEdit}>edit</button>
                <button class="regen" title="Turn data (original / compressed / summary / payload)" @click=${() => host.emit("open-turn-detail", turn)}>details</button>
                ${isGreeting
                  ? html`
                      <button
                        class="regen"
                        title="Previous greeting"
                        ?disabled=${host._streaming || host._greetings.length < 2}
                        @click=${() => host.swipeGreeting(-1)}
                      >‹</button>
                      <span class="greeting-index">
                        greeting ${Math.max(0, host._greetingIndex) + 1}/${host._greetings.length || 1}
                      </span>
                      <button
                        class="regen"
                        title="Next greeting"
                        ?disabled=${host._streaming || host._greetings.length < 2}
                        @click=${() => host.swipeGreeting(1)}
                      >›</button>
                    `
                  : isPrompt
                    ? html`<button
                        class="regen"
                        title="Generate a reply to this prompt"
                        ?disabled=${host._streaming}
                        @click=${() => host.emit("continue-turn", turn)}
                      >generate reply</button>`
                    : html`
                        ${canSwipe(turn)
                          ? html`<button
                              class="regen"
                              title="Swipe: regenerate alternatives for this message (the reply is left out of the prompt)"
                              ?disabled=${host._streaming}
                              @click=${() => host.emit("swipe-turn", turn)}
                            >swipe</button>`
                          : null}
                        <button
                          class="regen"
                          title="New message: generate another reply with this one kept in context"
                          ?disabled=${host._streaming}
                          @click=${() => host.emit("continue-turn", turn)}
                        >new message</button>
                      `}
                <button
                  class="regen"
                  title="Branch chat from this turn"
                  ?disabled=${host._streaming}
                  @click=${() => host.emit("branch-turn", turn)}
                >branch</button>
                <button
                  class="regen danger"
                  title="Delete turn"
                  ?disabled=${host._streaming}
                  @click=${() => host.emit("delete-turn", turn)}
                >delete</button>
              `}
        </div>
      </turn-view>
    `;
  });
}

/** Reserved slots and live party streams (their turn has not landed yet). */
export function renderPendingBoxes(boxes: PendingBox[]) {
  return boxes.map(
    (box) => html`
      <div class="turn pending ${box.role}">
        <div class="turn-head">
          <span class="turn-line">
            <span class="owner">${box.name}</span><span> - </span><span class="time">${box.state}</span>
            <span class="badge">${box.state === "ready" ? "ready" : "pending"}</span>
          </span>
        </div>
        ${box.error ? html`<div class="error">${box.error}</div>` : null}
        ${box.reasoning
          ? html`<details class="thinking" open>
              <summary>thinking · ${box.reasoning.length} chars</summary>
              <div class="thinking-text">${box.reasoning}</div>
            </details>`
          : null}
        <div class="text turn-text">
          ${box.text.trim()
            ? html`<rich-text .text=${box.text}></rich-text>`
            : html`<div class="typing" aria-label="generating"><span></span><span></span><span></span></div>`}
        </div>
      </div>
    `,
  );
}
