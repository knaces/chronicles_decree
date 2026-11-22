import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { api } from "../../api/client";
import { toast } from "../../state/toast";
import { isCancellableJob, jobKindLabel, jobStateLabel } from "../../state/jobs";
import type { JobView, PartyJob, QueueItem } from "../../api/types";
import { errorMessage } from "../../api/errors";

// Active generation readout: queued user prompts plus the live round
// (universe reply, then party/universe reactions).
export class GenerationQueue extends LitElement {
  static properties = {
    _items: { state: true },
    _jobs: { state: true },
    _serverJobs: { state: true },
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
        font-size: var(--font-label);
        padding: 4px 8px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .item {
        display: flex;
        gap: var(--space-2);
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
      .cancel {
        margin-left: auto;
        padding: 0 4px;
        background: none;
        border: none;
        color: var(--danger);
        cursor: pointer;
        font-size: var(--font-label);
      }
      .cancel:hover {
        text-decoration: underline;
      }
      button:disabled {
        opacity: 0.45;
        cursor: default;
        text-decoration: none;
      }
    `,
  ];

  declare _items: QueueItem[];
  declare _jobs: Record<number, PartyJob>;
  declare _serverJobs: JobView[];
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
    void store.refreshJobs();
    this.timer = setInterval(() => {
      void store.refreshJobs();
      this.sync();
    }, 5000);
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
    this._serverJobs = store.activeJobs;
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
    await store.refreshJobs();
  };

  private cancelActive = async (): Promise<void> => {
    if (!store.activeChatId) return;
    await api.chats.cancelActiveJobs(store.activeChatId).catch(() => undefined);
    await store.refreshJobs();
  };

  private cancelJob = async (jobId: string): Promise<void> => {
    const chatId = store.activeChatId;
    if (!chatId) return;
    try {
      await api.chats.cancelJob(chatId, jobId);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
    await store.refreshJobs();
  };

  /**
   * Active server jobs not already shown as the live universe row.
   */
  private otherJobs(): JobView[] {
    // Keep the main reply job out of the active-jobs list for its whole
    // lifetime, not only while its text is streaming. Once the main text is
    // done, the remaining party phases are terminal work for this row; the
    // bottom "cancel active" action is the explicit way to stop them.
    const attached = store.generation.jobId;
    return (this._serverJobs ?? []).filter(
      (job) => isCancellableJob(job) && job.id !== attached,
    );
  }

  render() {
    const hasJobs = this._order && this._order.length > 0;
    const otherJobs = this.otherJobs();
    if (
      !this._streaming &&
      (!this._items || this._items.length === 0) &&
      !hasJobs &&
      otherJobs.length === 0
    ) {
      return html``;
    }
    const liveJobId = this._streaming ? store.generation.jobId : "";
    const queued =
      (this._items ?? []).some((item) => item.state === "pending" || item.state === "running") ||
      otherJobs.some((job) => job.state === "queued");
    const active =
      this._streaming ||
      otherJobs.some((job) => job.state === "running") ||
      (this._order ?? []).some((member) => this._jobs[member]?.state === "generating");
    return html`
      ${this._streaming
        ? html`<div class="item running">
            <span>◉</span><span>Universe</span><span>${this._state || "generating"}</span>
            ${this._retryAfter ? html`<span class="muted">retry ${this._retryAfter}s</span>` : null}
            ${this._networkIssue ? html`<span class="error">network issue</span>` : null}
            <span class="muted">${this._buffer.slice(-80)}</span>
            ${liveJobId
              ? html`<button
                  class="cancel"
                  title="Cancel this job"
                  @click=${() => this.cancelJob(liveJobId)}
                >
                  ✕
                </button>`
              : null}
          </div>`
        : null}
      ${otherJobs.map(
        (job) => html`
          <div class="item ${job.state === "queued" ? "pending" : "running"}">
            <span>${jobKindLabel(job)}</span>
            <span>${jobStateLabel(job)}</span>
            <span class="muted">${(job.prompt_text ?? "").slice(0, 60)}</span>
            <button
              class="cancel"
              title="Cancel this job"
              @click=${() => this.cancelJob(job.id)}
            >
              ✕
            </button>
          </div>
        `,
      )}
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
        if (member <= 0) return null;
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
        <button ?disabled=${!queued} @click=${this.clearQueue}>clear queue</button>
        <button ?disabled=${!active} @click=${this.cancelActive}>cancel active</button>
      </div>
    `;
  }
}

customElements.define("generation-queue", GenerationQueue);
