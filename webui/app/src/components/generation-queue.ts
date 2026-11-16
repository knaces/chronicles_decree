import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import type { PartyJob, QueueItem } from "../api/types";

// Active generation readout: queued user prompts plus the live round
// (universe reply, then party/universe reactions).
export class GenerationQueue extends LitElement {
  static properties = {
    _items: { state: true },
    _jobs: { state: true },
    _order: { state: true },
    _streaming: { state: true },
    _buffer: { state: true },
    _state: { state: true },
    _retryAfter: { state: true },
    _networkIssue: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        font-size: 12px;
        padding: 4px 8px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .item {
        display: flex;
        gap: 8px;
        color: var(--muted);
      }
      .running,
      .generating,
      .done {
        color: var(--accent);
      }
      .error {
        color: var(--danger);
      }
      .party {
        padding-left: 12px;
      }
    `,
  ];

  declare _items: QueueItem[];
  declare _jobs: Record<number, PartyJob>;
  declare _order: number[];
  declare _streaming: boolean;
  declare _buffer: string;
  declare _state: string;
  declare _retryAfter: number;
  declare _networkIssue: boolean;
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
    this.timer = setInterval(() => this.sync(), 5000);
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    super.disconnectedCallback();
  }

  private sync(): void {
    this._items = store.queue;
    this._jobs = store.partyJobs;
    this._order = store.partyOrder;
    this._streaming = store.generation.streaming;
    this._buffer = store.generation.buffer;
    this._state = store.generation.state ?? "";
    this._retryAfter = store.generation.retryAfter ?? 0;
    this._networkIssue = store.generation.networkIssue ?? false;
  }

  private clearQueue = async (): Promise<void> => {
    if (!store.activeChatId) return;
    await api.chats.clearJobs(store.activeChatId).catch(() => undefined);
  };

  private cancelActive = async (): Promise<void> => {
    if (!store.activeChatId) return;
    await api.chats.cancelActiveJobs(store.activeChatId).catch(() => undefined);
  };

  render() {
    const hasJobs = this._order && this._order.length > 0;
    if (!this._streaming && (!this._items || this._items.length === 0) && !hasJobs) {
      return html``;
    }
    return html`
      ${this._streaming
        ? html`<div class="item running">
            <span>◉</span><span>Universe</span><span>${this._state || "generating"}</span>
            ${this._retryAfter ? html`<span class="muted">retry ${this._retryAfter}s</span>` : null}
            ${this._networkIssue ? html`<span class="error">network issue</span>` : null}
            <span class="muted">${this._buffer.slice(-80)}</span>
          </div>`
        : null}
      ${(this._items ?? []).map(
        (item) => html`
          <div class="item ${item.state}">
            <span>#${item.id}</span>
            <span>${item.state}</span>
            <span class="muted">${item.text.slice(0, 60)}</span>
            ${item.error ? html`<span class="error">${item.error}</span>` : null}
          </div>
        `,
      )}
      ${(this._order ?? []).map((member) => {
        const job = this._jobs[member];
        if (!job) return null;
        return html`
          <div class="item party ${job.state}">
            <span>↳</span>
            <span>${job.name || store.memberName(member)}</span>
            <span>${job.state}</span>
            ${job.text ? html`<span class="muted">${job.text.slice(-80)}</span>` : null}
            ${job.error ? html`<span class="error">${job.error}</span>` : null}
          </div>
        `;
      })}
      <div class="item">
        <button @click=${this.clearQueue}>clear queue</button>
        <button @click=${this.cancelActive}>cancel active</button>
      </div>
    `;
  }
}

customElements.define("generation-queue", GenerationQueue);
