import { LitElement, html, css, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { sharedStyles } from "../ui/styles";
import { toast } from "../../state/toast";
import { matchesSearch } from "../../state/search";
import "../ui/ui-help";
import "../ui/ui-picker";
import type { PickerChangeDetail, PickerOption } from "../ui/ui-picker";
import {
  clearLog,
  formatLogEntry,
  formatLogTime,
  logEntries,
  logVerbose,
  setLogVerbose,
  subscribeLog,
  type LogEntry,
  type LogLevel,
} from "../../state/log";
import { errorMessage } from "../../api/errors";

type LevelFilter = "all" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const MAX_LINES = 600;

// Live client activity log (the Debug window's Terminal tab).
export class DebugTerminal extends LitElement {
  static properties = {
    _entries: { state: true },
    _level: { state: true },
    _source: { state: true },
    _query: { state: true },
    _follow: { state: true },
    _paused: { state: true },
    _pending: { state: true },
    _verbose: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        overflow: hidden;
        background: #0d0f12;
      }
      .bar {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        font-size: var(--font-hint);
      }
      .bar .grow {
        flex: 1;
      }
      .bar label {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        color: var(--muted);
      }
      .bar select,
      .bar input[type="text"] {
        font-size: var(--font-hint);
        padding: 2px 4px;
        max-width: 140px;
      }
      .bar ui-picker {
        width: 150px;
        font-size: var(--font-hint);
      }
      .bar button {
        font-size: var(--font-hint);
        padding: 2px 8px;
      }
      .bar .count {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 6px 8px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11.5px;
        line-height: 1.5;
        color: var(--text);
      }
      .line {
        display: flex;
        gap: var(--space-2);
        white-space: pre-wrap;
        word-break: break-word;
      }
      .line .time {
        color: var(--muted);
        flex: 0 0 auto;
      }
      .line .origin {
        color: #5f6a7d;
        flex: 0 0 auto;
      }
      .line .text {
        flex: 1;
        min-width: 0;
      }
      .line.debug {
        color: #7c8798;
      }
      .line.warn {
        color: #d6a84b;
      }
      .line.error {
        color: var(--danger);
      }
      .empty {
        color: var(--muted);
        font-family: inherit;
      }
    `,
  ];

  declare _entries: LogEntry[];
  declare _level: LevelFilter;
  declare _source: string;
  declare _query: string;
  declare _follow: boolean;
  declare _paused: boolean;
  declare _pending: number;
  declare _verbose: boolean;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._entries = [];
    this._level = "all";
    this._source = "all";
    this._query = "";
    this._follow = true;
    this._paused = false;
    this._pending = 0;
    this._verbose = logVerbose();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeLog((entries) => {
      if (this._paused) {
        this._pending += 1;
        return;
      }
      this._entries = entries;
    });
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  protected updated(_changed: PropertyValues): void {
    if (!this._follow || this._paused) return;
    const body = this.renderRoot.querySelector<HTMLElement>(".body");
    if (body) body.scrollTop = body.scrollHeight;
  }

  private sources(): string[] {
    const seen = new Set<string>();
    for (const entry of this._entries) seen.add(entry.source);
    return [...seen].sort();
  }

  private visible(): LogEntry[] {
    const min = LEVEL_WEIGHT[this._level === "all" ? "debug" : this._level];
    const filtered = this._entries.filter((entry) => {
      if (LEVEL_WEIGHT[entry.level] < min) return false;
      if (this._source !== "all" && entry.source !== this._source) return false;
      return matchesSearch([entry.source, entry.text], this._query);
    });
    return filtered.slice(-MAX_LINES);
  }

  private onScroll(): void {
    if (this._paused) return;
    const body = this.renderRoot.querySelector<HTMLElement>(".body");
    if (!body) return;
    const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    if (nearBottom !== this._follow) this._follow = nearBottom;
  }

  private togglePause(): void {
    this._paused = !this._paused;
    if (!this._paused) {
      this._entries = logEntries();
      this._pending = 0;
      this._follow = true;
    }
  }

  private clear(): void {
    clearLog();
    this._entries = logEntries();
    this._pending = 0;
  }

  private setVerbose(value: boolean): void {
    this._verbose = value;
    setLogVerbose(value);
    this._entries = logEntries();
  }

  private async copy(): Promise<void> {
    const text = this.visible().map(formatLogEntry).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast(`copied ${this.visible().length} lines`, "success");
    } catch (err) {
      toast(`copy failed: ${errorMessage(err)}`, "error");
    }
  }

  render() {
    const lines = this.visible();
    const sourceOptions: PickerOption[] = [
      { key: "all", label: "all sources" },
      ...this.sources().map((source) => ({ key: source, label: source })),
    ];
    return html`
      <div class="bar">
        <select title="level" .value=${this._level} @change=${(e: Event) => (this._level = (e.target as HTMLSelectElement).value as LevelFilter)}>
          <option value="all">all levels</option>
          <option value="info">info+</option>
          <option value="warn">warn+</option>
          <option value="error">errors</option>
        </select>
        <ui-picker
          .items=${sourceOptions}
          .value=${this._source}
          searchable
          search-placeholder="search sources…"
          empty-text="no sources"
          @change=${(e: CustomEvent<PickerChangeDetail>) => (this._source = String(e.detail.key))}
        ></ui-picker>
        <input
          type="text"
          placeholder="filter…"
          .value=${this._query}
          @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
        />
        <label>
          <input
            type="checkbox"
            .checked=${this._verbose}
            @change=${(e: Event) => this.setVerbose((e.target as HTMLInputElement).checked)}
          />
          verbose <ui-help label="verbose logging" text="Record delta, SSE, and sync detail lines that are otherwise skipped."></ui-help>
        </label>
        <label>
          <input
            type="checkbox"
            .checked=${this._follow}
            @change=${(e: Event) => (this._follow = (e.target as HTMLInputElement).checked)}
          />
          follow <ui-help label="follow log" text="Keep the terminal scrolled to the newest line."></ui-help>
        </label>
        <button @click=${this.togglePause}>
          ${this._paused ? `resume${this._pending ? ` (+${this._pending})` : ""}` : "pause"}
        </button>
        <button @click=${this.clear}>clear</button>
        <button @click=${this.copy}>copy</button>
        <span class="grow"></span>
        <span class="count">${lines.length}${this._entries.length > lines.length ? ` / ${this._entries.length}` : ""} lines</span>
      </div>
      <div class="body" @scroll=${this.onScroll}>
        ${lines.length === 0
          ? html`<div class="empty">
              No activity yet. Sends, streams, HTTP calls, and window messages from every Chronicles window show up here.
            </div>`
          : repeat(
              lines,
              (entry) => entry.seq,
              (entry) => html`
                <div class="line ${entry.level}">
                  <span class="time">${formatLogTime(entry.ts)}</span>
                  <span class="origin">${entry.origin}</span>
                  <span class="text">${entry.source}  ${entry.text}</span>
                </div>
              `,
            )}
      </div>
    `;
  }
}

customElements.define("debug-terminal", DebugTerminal);
