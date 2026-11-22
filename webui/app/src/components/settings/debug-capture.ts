import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { formatLogTime } from "../../state/log";
import { toast } from "../../state/toast";
import {
  captureChars,
  clearCaptures,
  formatCaptureDuration,
  requestCaptures,
  subscribeCapture,
  type CaptureJob,
} from "../../state/capture";

// Bounded capture of recent generation jobs: request body, lifecycle
// timeline, and per-member stream progress. Fed by api/sse.ts, so it shows
// both jobs started in this window and (relayed) the master's jobs.
export class DebugCapture extends LitElement {
  static properties = {
    _jobs: { state: true },
    _selected: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        grid-template-columns: 280px minmax(0, 1fr);
        gap: var(--space-2);
        height: 100%;
        min-height: 0;
      }
      .pane {
        min-height: 0;
        overflow: auto;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
      }
      .list {
        display: flex;
        flex-direction: column;
      }
      .job {
        display: grid;
        gap: 2px;
        text-align: left;
        padding: 7px 9px;
        border: 0;
        border-bottom: 1px solid var(--border);
        border-radius: 0;
        background: transparent;
        color: inherit;
      }
      .job:hover {
        background: var(--bg);
      }
      .job.selected {
        background: var(--bg);
        box-shadow: inset 2px 0 0 var(--accent);
      }
      .job .top {
        display: flex;
        gap: 6px;
        align-items: center;
        justify-content: space-between;
      }
      .job .kind {
        font-weight: 600;
        font-size: var(--font-label);
      }
      .job .meta {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .pill {
        display: inline-block;
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 6px;
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .pill.running,
      .pill.queued {
        color: #d6a84b;
        border-color: #7a642f;
      }
      .pill.done {
        color: #6fbf73;
        border-color: #3f6b45;
      }
      .pill.error,
      .pill.cancelled {
        color: var(--danger);
        border-color: #6e3434;
      }
      .detail {
        padding: 10px;
        display: grid;
        gap: 10px;
        align-content: start;
      }
      .detail h4 {
        margin: 0;
        font-size: var(--font-hint);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-label);
      }
      .head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        padding: var(--space-2);
        border-bottom: 1px solid var(--border);
      }
      .row .spacer,
      .head .spacer {
        flex: 1;
      }
      .meta {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      pre {
        margin: 0;
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--bg);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: var(--font-hint);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        max-height: 34vh;
        overflow: auto;
      }
      .stream {
        display: grid;
        gap: var(--space-1);
      }
      .stream .head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        font-size: var(--font-label);
      }
      .events {
        display: grid;
        gap: 2px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: var(--font-hint);
      }
      .event {
        display: grid;
        grid-template-columns: 82px 92px 52px minmax(0, 1fr);
        gap: 6px;
        padding: 2px 4px;
        border-radius: var(--radius-sm);
      }
      .event:nth-child(odd) {
        background: var(--bg);
      }
      .event .name {
        font-weight: 600;
      }
      .event .event-detail {
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .empty,
      .hint {
        color: var(--muted);
        font-size: var(--font-label);
        padding: 10px;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
    `,
  ];

  declare _jobs: CaptureJob[];
  declare _selected: string;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._jobs = [];
    this._selected = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeCapture((jobs) => this.apply(jobs));
    // A popped-out window starts empty; ask the master for its history.
    requestCaptures();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private apply(jobs: CaptureJob[]): void {
    this._jobs = [...jobs];
    if (!this._selected || !jobs.some((job) => job.key === this._selected)) {
      this._selected = jobs.length ? jobs[jobs.length - 1].key : "";
    }
  }

  private selected(): CaptureJob | undefined {
    return this._jobs.find((job) => job.key === this._selected);
  }

  private memberLabel(member: number): string {
    if (member <= 0) return "scene";
    return store.memberName(member);
  }

  private requestText(job: CaptureJob): string {
    if (job.attached) return "";
    if (job.requestTruncated) {
      return `request body omitted (${job.requestBytes} bytes, over the capture cap)`;
    }
    if (job.request === undefined) return "no request body";
    try {
      return JSON.stringify(job.request, null, 2);
    } catch {
      return String(job.request);
    }
  }

  private async copy(text: string, label: string): Promise<void> {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copied`, "success");
    } catch {
      toast("clipboard unavailable", "error");
    }
  }

  private clear(): void {
    clearCaptures();
  }

  private renderList() {
    if (this._jobs.length === 0) {
      return html`<div class="empty">
        No generation captured yet. Send a reply, regenerate, or continue a chat; the last
        eight jobs appear here.
      </div>`;
    }
    return html`
      <div class="list">
        ${[...this._jobs].reverse().map((job) => {
          const selected = job.key === this._selected;
          return html`
            <button
              class="job ${selected ? "selected" : ""}"
              @click=${() => (this._selected = job.key)}
            >
              <span class="top">
                <span class="kind">${job.kind}</span>
                <span class="pill ${job.state}">${job.state}</span>
              </span>
              <span class="meta">
                chat #${job.chatId} · ${formatLogTime(job.startedAt)} · ${formatCaptureDuration(job)}
              </span>
              <span class="meta">
                ${captureChars(job)} chars${job.attached ? " · attached" : ""}${job.jobId ? ` · ${job.jobId.slice(0, 10)}` : ""}
              </span>
            </button>
          `;
        })}
      </div>
    `;
  }

  private renderDetail(job: CaptureJob | undefined) {
    if (!job) {
      return html`<div class="hint">Select a captured job.</div>`;
    }
    const streams = Object.values(job.streams).sort((a, b) => a.member - b.member);
    const request = this.requestText(job);
    return html`
      <div class="detail">
        <div class="row">
          <strong>${job.kind}</strong>
          <span class="pill ${job.state}">${job.state}</span>
          <span class="meta">${job.path}</span>
          <span class="spacer"></span>
          <button ?disabled=${!request || job.attached} @click=${() => void this.copy(request, "request")}>
            copy request
          </button>
        </div>
        ${job.error ? html`<div class="error">${job.error}</div>` : null}
        <section>
          <h4>Request</h4>
          ${job.attached
            ? html`<div class="hint">
                Attached to a running job; its original request body was sent by another window.
              </div>`
            : request.startsWith("request body omitted")
              ? html`<div class="hint">${request}</div>`
              : html`<pre>${request}</pre>`}
        </section>
        <section>
          <h4>Streams</h4>
          ${streams.length === 0
            ? html`<div class="hint">No text received yet.</div>`
            : streams.map(
                (stream) => html`
                  <div class="stream">
                    <div class="head">
                      <strong>${this.memberLabel(stream.member)}</strong>
                      <span class="pill ${stream.state === "generating" ? "running" : stream.state}">
                        ${stream.state}
                      </span>
                      <span class="hint">
                        ${stream.chars} chars${stream.reasoningChars ? ` · ${stream.reasoningChars} reasoning` : ""}${stream.textTruncated ? " · tail only" : ""}
                      </span>
                      <span class="spacer"></span>
                      <button ?disabled=${!stream.text} @click=${() => void this.copy(stream.text, "text")}>
                        copy text
                      </button>
                    </div>
                    ${stream.error ? html`<div class="error">${stream.error}</div>` : null}
                    ${stream.text ? html`<pre>${stream.text}</pre>` : null}
                  </div>
                `,
              )}
        </section>
        <section>
          <h4>Timeline</h4>
          ${job.events.length === 0
            ? html`<div class="hint">No lifecycle events yet.</div>`
            : html`<div class="events">
                ${[...job.events].reverse().map(
                  (event) => html`
                    <div class="event">
                      <span class="meta">${formatLogTime(event.ts)}</span>
                      <span class="name">${event.event}</span>
                      <span class="meta">${event.member > 0 ? this.memberLabel(event.member) : "scene"}</span>
                      <span class="event-detail">${event.detail ?? (event.chars ? `${event.chars} chars` : "")}</span>
                    </div>
                  `,
                )}
              </div>`}
        </section>
      </div>
    `;
  }

  render() {
    return html`
      <div class="pane">
        <div class="head">
          <strong>Capture</strong>
          <span class="spacer"></span>
          <button ?disabled=${this._jobs.length === 0} @click=${this.clear}>clear</button>
        </div>
        ${this.renderList()}
      </div>
      <div class="pane">${this.renderDetail(this.selected())}</div>
    `;
  }
}

customElements.define("debug-capture", DebugCapture);
