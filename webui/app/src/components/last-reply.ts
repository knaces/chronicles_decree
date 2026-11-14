import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { streamReply } from "../api/sse";
import { commitNow, selectVariant, armAutosave } from "../state/swipe";
import { latestGenerationByMember } from "../state/generations";
import { sync } from "../state/sync";
import type { PartyJob, SwipeState } from "../api/types";
import "./swipe-carousel";

interface GenerationBox {
  member: number;
  name: string;
  text: string;
  swipe: SwipeState | null;
  job?: PartyJob;
  state: string;
  error?: string;
}

// Current-turn generation surface: one box per universe/party response.
export class LastReply extends LitElement {
  static properties = {
    _swipes: { state: true },
    _jobs: { state: true },
    _order: { state: true },
    _turns: { state: true },
    _streaming: { state: true },
    _buffer: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        padding: 8px 0;
      }
      .boxes {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .box {
        background: var(--panel);
        border: 1px solid var(--border);
        border-left: 3px solid #6f86bf;
        border-radius: 8px;
        padding: 8px;
        content-visibility: auto;
        contain-intrinsic-size: auto 120px;
      }
      .box.party {
        border-left-color: #c58b3e;
      }
      .head {
        display: flex;
        gap: 8px;
        align-items: center;
        font-size: 12px;
        margin-bottom: 2px;
      }
      .name {
        font-weight: 600;
      }
      .state {
        color: var(--muted);
        font-size: 11px;
      }
      .spacer {
        flex: 1;
      }
      .regen {
        padding: 0 6px;
        line-height: 18px;
        font-size: 11px;
      }
      .error {
        color: var(--danger);
        font-size: 12px;
      }
      .empty {
        color: var(--muted);
        font-size: 12px;
        padding: 6px 8px;
      }
    `,
  ];

  declare _swipes: Record<number, SwipeState>;
  declare _jobs: Record<number, PartyJob>;
  declare _order: number[];
  declare _turns: typeof store.turns;
  declare _streaming: boolean;
  declare _buffer: string;
  declare _error: string;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._swipes = store.swipes;
    this._jobs = store.partyJobs;
    this._order = store.partyOrder;
    this._turns = store.turns;
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._error = store.generation.error;
  }

  private boxes(): GenerationBox[] {
    const latest = latestGenerationByMember(store.turns);
    const members = new Set<number>();
    if (store.generation.streaming || store.generation.buffer ||
      latest.has(0) || (store.swipes[0]?.total ?? 0) > 0) {
      members.add(0);
    }
    for (const key of Object.keys(store.partyJobs)) members.add(Number(key));
    for (const [key, swipe] of Object.entries(store.swipes)) {
      if (swipe.total > 0) members.add(Number(key));
    }
    for (const member of latest.keys()) members.add(member);

    const ordered = [0, ...store.partyOrder.filter((m) => m !== 0), ...members]
      .filter((member, index, list) => list.indexOf(member) === index);

    const out: GenerationBox[] = [];
    for (const member of ordered) {
      const swipe = store.swipes[member]?.total ? store.swipes[member] : null;
      const job = store.partyJobs[member];
      const turn = latest.get(member);
      let text = "";
      if (member === 0 && store.generation.streaming) {
        text = store.generation.buffer;
      } else if (swipe) {
        text = swipe.variants[swipe.index] ?? "";
      } else if (job?.text) {
        text = job.text;
      } else {
        text = turn?.text ?? "";
      }
      if (!text && !job && !swipe && !(member === 0 && store.generation.streaming)) {
        continue;
      }
      const state = swipe?.dirty
        ? "swipe"
        : job?.state ?? (member === 0 && store.generation.streaming ? "generating" : "ready");
      out.push({
        member,
        name: member === 0 ? "Universe" : store.memberName(member),
        text,
        swipe,
        job,
        state,
        error: job?.error ?? (member === 0 ? store.generation.error : ""),
      });
    }
    return out;
  }

  private async select(member: number, index: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await selectVariant(chatId, member, index);
    store.setGeneration({ buffer: member === 0 ? store.swipe.variants[store.swipe.index] ?? "" : store.generation.buffer });
  }

  private async commit(member: number): Promise<void> {
    if (!store.activeChatId) return;
    await commitNow(store.activeChatId, member);
  }

  private async regenerate(member: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || store.generation.streaming) return;
    if (member === 0) {
      store.setGeneration({ streaming: true, buffer: "", error: "" });
    } else {
      store.setPartyJob({
        member,
        name: store.memberName(member),
        state: "generating",
        text: "",
      });
    }
    sync.post({ type: "GENERATION_START", chatId });
    try {
      await streamReply(chatId, "regenerate", undefined, {
        onDelta: (chunk) => {
          if (member === 0) {
            store.setGeneration({ buffer: store.generation.buffer + chunk });
          } else {
            const current = store.partyJobs[member];
            store.setPartyJob({
              member,
              name: current?.name ?? store.memberName(member),
              state: "generating",
              text: (current?.text ?? "") + chunk,
            });
          }
        },
        onDone: async (text, swipe) => {
          if (member === 0) store.setGeneration({ streaming: false, buffer: text });
          else {
            store.setPartyJob({ member, name: store.memberName(member), state: "done", text });
          }
          await Promise.all([store.refreshTurns(), store.refreshSwipe(member), store.refreshSwipes()]);
          if (swipe) armAutosave(chatId, member);
          sync.post({ type: "TURN_UPDATE", chatId, payload: { text, member } });
        },
        onPartyStart: (partyMember) => {
          store.setPartyJob({
            member: partyMember,
            name: store.memberName(partyMember),
            state: "generating",
            text: "",
          });
        },
        onPartyDelta: (chunk, partyMember) => {
          const current = store.partyJobs[partyMember];
          store.setPartyJob({
            member: partyMember,
            name: current?.name ?? store.memberName(partyMember),
            state: "generating",
            text: (current?.text ?? "") + chunk,
          });
        },
        onPartyDone: async (text, _swipe, partyMember) => {
          store.setPartyJob({ member: partyMember, name: store.memberName(partyMember), state: "done", text });
          await Promise.all([store.refreshTurns(), store.refreshSwipe(partyMember), store.refreshParty()]);
        },
        onPartyError: (message, partyMember) => {
          store.setPartyJob({
            member: partyMember,
            name: store.memberName(partyMember),
            state: "error",
            text: store.partyJobs[partyMember]?.text ?? "",
            error: message,
          });
        },
        onError: (message) => {
          if (member === 0) store.setGeneration({ streaming: false, error: message });
          else {
            store.setPartyJob({
              member,
              name: store.memberName(member),
              state: "error",
              text: store.partyJobs[member]?.text ?? "",
              error: message,
            });
          }
        },
      }, member);
    } finally {
      if (member === 0 && store.generation.streaming) store.setGeneration({ streaming: false });
    }
  }

  render() {
    const boxes = this.boxes();
    if (boxes.length === 0) {
      return html`<div class="empty">No current generation.</div>`;
    }
    const busy = this._streaming || Object.values(this._jobs).some((job) => job.state === "generating");
    return html`
      <div class="boxes">
        ${boxes.map(
          (box) => html`
            <div class="box ${box.member === 0 ? "" : "party"}">
              <div class="head">
                <span class="name">${box.name}</span>
                <span class="state">${box.state}</span>
                <span class="spacer"></span>
                <button
                  class="regen"
                  ?disabled=${busy}
                  title="regenerate this response"
                  @click=${() => this.regenerate(box.member)}
                >regen</button>
              </div>
              ${box.error ? html`<div class="error">${box.error}</div>` : null}
              <swipe-carousel
                .swipe=${box.swipe}
                .text=${box.text}
                .busy=${box.state === "generating"}
                @select=${(e: CustomEvent<number>) => this.select(box.member, e.detail)}
                @commit=${() => this.commit(box.member)}
              ></swipe-carousel>
            </div>
          `,
        )}
      </div>
    `;
  }
}

customElements.define("last-reply", LastReply);
