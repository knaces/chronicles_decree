import { LitElement, html, css } from "lit";
import { api } from "../../api/client";
import type { ChatTurn, DraftState, PromptMeta } from "../../api/types";
import { sharedStyles, uiStyles } from "../ui/styles";
import { ownerLabel, formatTurnTime } from "../../state/turn-format";
import { formatCount, formatDateTime } from "../../state/format";
import { cacheSummary, formatCacheRatio } from "../../state/cache-summary";
import { parseRoute } from "../../router";
import "../ui/ui-tabs";
import "../ui/rich-text";
import { errorMessage } from "../../api/errors";

// Fresh, read-only view of one committed turn: original text, the stored
// compression, the <preplan>/summary, thinking, prompt metadata, and the
// exact request payload when debug capture is enabled. Opened as
// ?window=turn-detail&chat=<id>&turn=<id>.
export class TurnDetail extends LitElement {
  static properties = {
    turnId: { attribute: false },
    draftKey: { attribute: false },
    _turn: { state: true },
    _draft: { state: true },
    _tab: { state: true },
    _error: { state: true },
    _loading: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        min-height: 0;
        height: 100%;
        padding: var(--space-2);
        overflow: hidden;
      }
      header {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        flex-wrap: wrap;
      }
      header h3 {
        margin: 0;
        font-size: var(--font-body);
      }
      .meta {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      ui-tabs {
        flex: 0 0 auto;
      }
      .content {
        flex: 1;
        min-height: 0;
        overflow: auto;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--panel);
        padding: 10px;
      }
      .content pre,
      .content .plain {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        margin: 0;
        font: inherit;
      }
      .content .payload {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        margin: 0;
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--bg);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: var(--font-hint);
        max-height: 60vh;
        overflow: auto;
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-label);
      }
      .status-error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .note {
        margin-top: 8px;
        padding: 6px 8px;
        border-left: 2px solid var(--accent);
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .prompt-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: var(--space-2);
      }
      .stat {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
        background: rgba(255, 255, 255, 0.015);
      }
      .stat-label {
        display: block;
        font-size: var(--font-hint);
        color: var(--muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .stat-value {
        display: block;
        margin-top: 2px;
        font-size: var(--font-body);
        font-variant-numeric: tabular-nums;
      }
      .stat-detail {
        display: block;
        margin-top: 2px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .prompt-head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        margin-bottom: 8px;
      }
      @media (max-width: 560px) {
        .prompt-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  declare turnId: number;
  declare draftKey: string;
  declare _turn: ChatTurn | null;
  declare _draft: DraftState | null;
  declare _tab: string;
  declare _error: string;
  declare _loading: boolean;
  private readonly route = parseRoute();

  constructor() {
    super();
    this.turnId = 0;
    this.draftKey = "";
    this._turn = null;
    this._draft = null;
    this._tab = "original";
    this._error = "";
    this._loading = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this.route.turnId && !this.turnId) this.turnId = this.route.turnId;
    if (this.route.draftKey && !this.draftKey) this.draftKey = this.route.draftKey;
    document.title = this.draftKey ? "Draft details" : "Turn details";
    window.addEventListener("focus", this.onFocus);
    void this.load();
  }

  disconnectedCallback(): void {
    window.removeEventListener("focus", this.onFocus);
    super.disconnectedCallback();
  }

  private onFocus = (): void => {
    void this.load();
  };

  private chatId(): number | null {
    return this.route.chatId;
  }

  private async load(): Promise<void> {
    const chatId = this.chatId();
    if (!chatId) {
      this._error = "No chat selected.";
      return;
    }
    if (!this.draftKey && !this.turnId) {
      this._error = "No turn selected.";
      return;
    }
    this._loading = true;
    this._error = "";
    try {
      if (this.draftKey) {
        const groups = await api.chats.groups(chatId);
        const draft = groups.groups
          .flatMap((group) => group.drafts)
          .find((item) => item.draft_key === this.draftKey);
        if (!draft) throw new Error("draft is no longer open");
        this._draft = draft;
        const text = draft.variants[draft.index] ?? draft.variants[0] ?? "";
        const reasoning = (draft.reasons?.[draft.index] ?? "").trim();
        const meta = {
          ...(draft.meta ?? {}),
          prompt: draft.prompts?.[draft.index] ?? draft.meta?.prompt,
          extra: {
            ...(draft.meta?.extra ?? {}),
            ...(reasoning ? { reasoning } : {}),
          },
        };
        this._turn = {
          id: 0,
          ts: Math.floor(Date.now() / 1000),
          role: "assistant",
          member: draft.owner_member ?? null,
          text,
          compressed: false,
          position: draft.position,
          origin:
            draft.kind === "greeting"
              ? "greeting"
              : draft.owner_kind === "party"
                ? "party"
                : "universe",
          meta,
        };
      } else {
        const turn = await api.chats.turn(chatId, this.turnId);
        this._turn = turn;
        this._draft = null;
      }
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._loading = false;
    }
  }

  private close(): void {
    if (this.route.windowKind) {
      window.close();
      return;
    }
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private tabs() {
    return [
      { id: "original", label: "Original" },
      { id: "compressed", label: "Compressed" },
      { id: "summary", label: "Summary" },
      { id: "thinking", label: "Thinking" },
      { id: "prompt", label: "Prompt" },
      { id: "payload", label: "Payload" },
    ];
  }

  private fmtTokens(value?: number): string {
    return formatCount(value ?? 0);
  }

  private fmtDuration(ms?: number): string {
    if (ms === undefined || ms < 0) return "—";
    if (ms < 1000) return `${ms} ms`;
    return `${(ms / 1000).toFixed(2)} s`;
  }

  private fmtStamp(ms?: number): string {
    if (!ms) return "—";
    return formatDateTime(ms, "ms");
  }

  private renderPrompt(turn: ChatTurn) {
    const prompt: PromptMeta | undefined = turn.meta?.prompt;
    if (!prompt) {
      return html`
        <div class="hint">
          No prompt metadata recorded for this turn. It predates metadata storage, or the turn was
          injected rather than generated.
        </div>
      `;
    }
    const cacheRead = prompt.cache_read_tokens ?? 0;
    const cacheCreated = prompt.cache_creation_tokens ?? 0;
    const cache = cacheSummary(prompt);
    const cacheText = cacheRead || cacheCreated
      ? `read ${this.fmtTokens(cacheRead)} · created ${this.fmtTokens(cacheCreated)}`
      : "none reported";
    return html`
      <div class="prompt-head">
        <span class="badge ${prompt.stale ? "danger" : "accent"}">
          ${prompt.stale ? "stale after edit" : "current context"}
        </span>
        ${cache?.reported
          ? html`<span class="badge" title="share of reported cache tokens that were reads">
              cache ${formatCacheRatio(cache)}
            </span>`
          : null}
        ${cache
          ? html`<span class="badge">
              ${cache.source === "usage" ? "provider usage" : "token estimate"}
            </span>`
          : null}
        <span class="hint">
          ${prompt.stale
            ? "The transcript changed after this prompt was sent; the stored request no longer matches the current scene."
            : "The transcript still matches the context this turn was generated from."}
        </span>
      </div>
      <div class="prompt-grid">
        <div class="stat">
          <span class="stat-label">prompt tokens</span>
          <span class="stat-value">${this.fmtTokens(prompt.prompt_tokens)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">completion tokens</span>
          <span class="stat-value">${this.fmtTokens(prompt.completion_tokens)}</span>
          <span class="stat-detail">total ${this.fmtTokens(prompt.total_tokens)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">time to generate</span>
          <span class="stat-value">${this.fmtDuration(prompt.time_to_generate_ms)}</span>
          <span class="stat-detail">first token ${this.fmtDuration(prompt.first_token_ms)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">prompt cache</span>
          <span class="stat-value">${cacheText}</span>
          <span class="stat-detail">${cache?.ratio !== null && cache?.ratio !== undefined
            ? `${formatCacheRatio(cache)} of reported cache tokens were reads`
            : "read tokens are billed at the cached rate"}</span>
        </div>
        <div class="stat">
          <span class="stat-label">generated</span>
          <span class="stat-value">${this.fmtStamp(prompt.generated_at)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">finished</span>
          <span class="stat-value">${this.fmtStamp(prompt.finished_at)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">model</span>
          <span class="stat-value">${prompt.model || "—"}</span>
          <span class="stat-detail">${prompt.connection_id ? `connection #${prompt.connection_id}` : ""}</span>
        </div>
        <div class="stat">
          <span class="stat-label">token source</span>
          <span class="stat-value">${prompt.source === "usage" ? "provider usage" : "tokenizer estimate"}</span>
          <span class="stat-detail">${prompt.source === "usage" ? "exact accounting from the provider" : "local estimate; the provider reported no usage"}</span>
        </div>
        <div class="stat">
          <span class="stat-label">generation job</span>
          <span class="stat-value">${turn.meta?.job_id || "—"}</span>
          <span class="stat-detail">${turn.meta?.job_id ? "follow it in Debug → Capture" : "no job recorded"}</span>
        </div>
      </div>
    `;
  }

  private renderBody(turn: ChatTurn) {
    switch (this._tab) {
      case "compressed":
        if (turn.compressed && turn.compressed_text) {
          return html`<rich-text .text=${turn.compressed_text}></rich-text>`;
        }
        return html`<div class="hint">
          No compressed version for this turn. The background compressor fills it asynchronously
          (the browser worker or the server compressor, depending on settings).
        </div>`;
      case "summary":
        if (turn.summary) return html`<div class="plain">${turn.summary}</div>`;
        return html`<div class="hint">No summary. Summaries come from the extracted <code>&lt;preplan&gt;</code> block.</div>`;
      case "thinking": {
        const reasoning = typeof turn.meta?.extra?.reasoning === "string"
          ? turn.meta.extra.reasoning.trim()
          : "";
        if (reasoning) return html`<div class="plain">${reasoning}</div>`;
        return html`<div class="hint">No thinking recorded for this turn.</div>`;
      }
      case "prompt":
        return this.renderPrompt(turn);
      case "payload":
        return this.renderPayload(turn);
      default:
        return html`<rich-text .text=${turn.text}></rich-text>`;
    }
  }

  private renderPayload(turn: ChatTurn) {
    const prompt: PromptMeta | undefined = turn.meta?.prompt;
    if (!prompt) {
      return html`<div class="hint">No prompt metadata recorded for this turn.</div>`;
    }
    if (prompt.request_truncated) {
      return html`<div class="hint">
        The exact request was larger than the 1 MiB storage cap and was not kept.
        ${prompt.request_bytes ? ` Body size: ${this.fmtTokens(prompt.request_bytes)} bytes.` : ""}
      </div>`;
    }
    if (prompt.request === undefined || prompt.request === null) {
      return html`
        <div class="hint">
          Exact request storage is off. Enable <strong>store exact request payload</strong> in
          Settings → Debug and regenerate this turn to capture it.
        </div>
        <div class="note">The Debug window can still preview the current request without persisting it.</div>
      `;
    }
    return html`
      <div class="hint">
        Exact provider body${prompt.request_bytes ? ` · ${this.fmtTokens(prompt.request_bytes)} bytes` : ""}.
        Auth headers are not included.
      </div>
      <pre class="payload">${JSON.stringify(prompt.request, null, 2)}</pre>
    `;
  }

  render() {
    const turn = this._turn;
    const draft = this._draft;
    return html`
      <header>
        <h3>${draft ? "Draft details" : `Turn details${turn && this.turnId ? ` #${this.turnId}` : ""}`}</h3>
        ${turn
          ? html`<span class="meta">${ownerLabel(turn)} · ${turn.role}${turn.origin ? ` · ${turn.origin}` : ""}${draft ? ` · variant ${draft.index + 1}/${draft.total}` : ` · ${formatTurnTime(turn.ts)}`}</span>`
          : null}
        ${turn?.meta?.prompt?.stale
          ? html`<span class="badge danger">prompt stale</span>`
          : null}
        <span class="spacer"></span>
        <button @click=${() => void this.load()} ?disabled=${this._loading}>refresh</button>
        <button @click=${this.close}>close</button>
      </header>
      <ui-tabs
        .tabs=${this.tabs()}
        .active=${this._tab}
        panel-prefix="turn-detail"
        @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail)}
      ></ui-tabs>
      ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
      <div class="content" id="turn-detail-panel-${this._tab}" role="tabpanel">
        ${this._loading && !turn
          ? html`<div class="hint">Loading…</div>`
          : turn
          ? this.renderBody(turn)
          : html`<div class="hint">No turn loaded.</div>`}
      </div>
    `;
  }
}

customElements.define("turn-detail", TurnDetail);

declare global {
  interface HTMLElementTagNameMap {
    "turn-detail": TurnDetail;
  }
}
