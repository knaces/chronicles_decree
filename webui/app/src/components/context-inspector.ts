import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { toast } from "../state/toast";
import { loadCompressorConfig } from "../state/config";
import {
  contextMetrics,
  formatTokens,
  groupsForTab,
  CONTEXT_SECTIONS,
  type ContextSectionGroup,
  type ContextTab,
} from "../state/context";
import {
  COMPRESSOR_CHUNK_SIZES,
  COMPRESSOR_QUANTIZE_OPTIONS,
  type CompressorConfig,
} from "../state/compressor";
import type { ContextBlock, ContextSettings, CompressorSettings } from "../api/types";
import "./ui-tabs";

// Context surface: what is baked, what is compressed, what is volatile,
// how close the next rebuild is, and the per-chat budget/compression
// overrides that shape it.
export class ContextInspector extends LitElement {
  static properties = {
    _open: { state: true },
    _busy: { state: true },
    _tab: { state: true },
    _loaded: { state: true },
    _saving: { state: true },
    _profileCompressor: { state: true },
    _maxTokens: { state: true },
    _minTokens: { state: true },
    _rebuildTurns: { state: true },
    _compEnabled: { state: true },
    _rate: { state: true },
    _keepTurns: { state: true },
    _minChars: { state: true },
    _chunkSize: { state: true },
    _chunkOverlap: { state: true },
    _model: { state: true },
    _quantize: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        gap: 8px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 10px 12px;
        max-height: 92vh;
        overflow: auto;
        font-size: 12px;
      }
      :host(.plain) {
        max-height: none;
        border: none;
        border-radius: 0;
      }
      header {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      header h3 {
        margin: 0;
        font-size: 15px;
      }
      .spacer {
        flex: 1;
      }
      .meter {
        display: grid;
        gap: 4px;
      }
      .bar {
        height: 8px;
        border-radius: 999px;
        background: var(--bg);
        border: 1px solid var(--border);
        overflow: hidden;
      }
      .bar > span {
        display: block;
        height: 100%;
        background: var(--accent);
      }
      .facts {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        color: var(--muted);
        font-size: 11px;
      }
      .panel {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-height: 0;
      }
      .section {
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
      }
      .section-head {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 4px 8px;
        background: var(--bg);
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      .row {
        display: grid;
        grid-template-columns: auto 1fr auto;
        gap: 8px;
        align-items: start;
        padding: 5px 8px;
        border-top: 1px solid var(--border);
        cursor: pointer;
      }
      .row:hover {
        background: rgba(124, 156, 255, 0.05);
      }
      .chip {
        font-size: 10px;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
        color: var(--muted);
        white-space: nowrap;
      }
      .chip.compressed {
        border-color: var(--accent);
        color: var(--accent);
      }
      .main {
        min-width: 0;
      }
      .title {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .text {
        color: var(--muted);
        white-space: pre-wrap;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
      }
      .text.open {
        -webkit-line-clamp: unset;
        max-height: 240px;
        overflow: auto;
      }
      .tokens {
        color: var(--muted);
        font-size: 11px;
        white-space: nowrap;
      }
      .empty {
        color: var(--muted);
        padding: 10px 2px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        display: grid;
        gap: 6px;
      }
      legend {
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      .settings-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 3px 5px;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
      }
    `,
  ];

  declare _open: Record<number, boolean>;
  declare _busy: boolean;
  declare _tab: ContextTab;
  declare _loaded: boolean;
  declare _saving: boolean;
  declare _profileCompressor: CompressorConfig | null;
  declare _maxTokens: string;
  declare _minTokens: string;
  declare _rebuildTurns: string;
  declare _compEnabled: string;
  declare _rate: string;
  declare _keepTurns: string;
  declare _minChars: string;
  declare _chunkSize: string;
  declare _chunkOverlap: string;
  declare _model: string;
  declare _quantize: string;
  private unsubscribe?: () => void;
  /** Signature of the chat overrides last mirrored into the form. */
  private lastSettings = "";

  constructor() {
    super();
    this._open = {};
    this._busy = false;
    this._tab = "settings";
    this._loaded = false;
    this._saving = false;
    this._profileCompressor = null;
    this._maxTokens = "";
    this._minTokens = "";
    this._rebuildTurns = "";
    this._compEnabled = "";
    this._rate = "";
    this._keepTurns = "";
    this._minChars = "";
    this._chunkSize = "";
    this._chunkOverlap = "";
    this._model = "";
    this._quantize = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => {
      this.syncIfChanged();
      this.requestUpdate();
    });
    void this.load();
    if (!store.context) void this.refresh();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private async load(): Promise<void> {
    this._profileCompressor = await loadCompressorConfig().catch(() => null);
    this.syncIfChanged();
    this._loaded = true;
  }

  /** Re-mirrors the form only when the stored overrides actually changed. */
  private syncIfChanged(): void {
    const signature = JSON.stringify([
      store.chatInfo?.id,
      store.chatInfo?.context,
      store.chatInfo?.compressor,
    ]);
    if (signature === this.lastSettings) return;
    this.lastSettings = signature;
    this.syncSettings();
  }

  /** Mirrors the chat's raw overrides into the form fields. */
  private syncSettings(): void {
    const context = store.chatInfo?.context;
    const compressor = store.chatInfo?.compressor;
    this._maxTokens = numberText(context?.max_tokens);
    this._minTokens = numberText(context?.min_tokens);
    this._rebuildTurns = numberText(context?.rebuild_turns);
    this._compEnabled =
      typeof compressor?.enabled === "boolean" ? String(compressor.enabled) : "";
    this._rate = numberText(compressor?.rate);
    this._keepTurns = numberText(compressor?.keep_turns);
    this._minChars = numberText(compressor?.min_chars);
    this._chunkSize = numberText(compressor?.chunk_size);
    this._chunkOverlap = numberText(compressor?.chunk_overlap);
    this._model = compressor?.model ?? "";
    this._quantize = compressor?.quantize ?? "";
  }

  private async refresh(): Promise<void> {
    this._busy = true;
    try {
      await store.refreshContext();
    } finally {
      this._busy = false;
    }
  }

  private toggle(index: number): void {
    this._open = { ...this._open, [index]: !this._open[index] };
  }

  private popOut(): void {
    this.dispatchEvent(new CustomEvent("open-context-window", { bubbles: true, composed: true }));
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  /** Builds the sparse settings patch; blank fields clear the override. */
  private settingsPatch(): Record<string, unknown> {
    const context: Record<string, unknown> = { clear: [] };
    const clearContext = context.clear as string[];
    if (this._maxTokens.trim() === "") clearContext.push("max_tokens");
    else context.max_tokens = Number(this._maxTokens);
    if (this._minTokens.trim() === "") clearContext.push("min_tokens");
    else context.min_tokens = Number(this._minTokens);
    if (this._rebuildTurns.trim() === "") clearContext.push("rebuild_turns");
    else context.rebuild_turns = Number(this._rebuildTurns);

    const compressor: Record<string, unknown> = { clear: [] };
    const clearCompressor = compressor.clear as string[];
    if (this._compEnabled === "") clearCompressor.push("enabled");
    else compressor.enabled = this._compEnabled === "true";
    if (this._rate.trim() === "") clearCompressor.push("rate");
    else compressor.rate = Number(this._rate);
    if (this._keepTurns.trim() === "") clearCompressor.push("keep_turns");
    else compressor.keep_turns = Number(this._keepTurns);
    if (this._minChars.trim() === "") clearCompressor.push("min_chars");
    else compressor.min_chars = Number(this._minChars);
    if (this._chunkSize.trim() === "") clearCompressor.push("chunk_size");
    else compressor.chunk_size = Number(this._chunkSize);
    if (this._chunkOverlap.trim() === "") clearCompressor.push("chunk_overlap");
    else compressor.chunk_overlap = Number(this._chunkOverlap);
    if (this._model.trim() === "") clearCompressor.push("model");
    else compressor.model = this._model.trim();
    if (this._quantize.trim() === "") clearCompressor.push("quantize");
    else compressor.quantize = this._quantize.trim();

    return { context, compressor };
  }

  private async save(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    this._saving = true;
    try {
      const info = await api.chats.updateSettings(chatId, this.settingsPatch());
      store.setChatInfo(info);
      this.syncSettings();
      await this.refresh();
      toast("context settings saved", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this._saving = false;
    }
  }

  private async reset(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    this._saving = true;
    try {
      const info = await api.chats.updateSettings(chatId, {
        context: { clear: ["max_tokens", "min_tokens", "rebuild_turns"] },
        compressor: { clear: ["enabled", "rate", "keep_turns", "min_chars", "chunk_size", "chunk_overlap", "model", "quantize"] },
      });
      store.setChatInfo(info);
      this.syncSettings();
      await this.refresh();
      toast("context settings reset to inherited", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      this._saving = false;
    }
  }

  private numberField(
    label: string,
    value: string,
    placeholder: string,
    set: (value: string) => void,
    min = "0",
    max = "",
  ) {
    return html`
      <label>${label}
        <input
          type="number"
          min=${min}
          max=${max}
          .value=${value}
          placeholder=${placeholder}
          @change=${(e: Event) => set((e.target as HTMLInputElement).value)}
        />
      </label>
    `;
  }

  render() {
    const payload = store.context;
    const metrics = contextMetrics(payload);
    const context = (store.chatInfo?.context ?? {}) as ContextSettings;
    const compressor = (store.chatInfo?.compressor ?? {}) as CompressorSettings;
    return html`
      <header>
        <h3>Context</h3>
        <span class="muted">${store.chatInfo ? `${store.chatInfo.universe}${store.chatInfo.scenario ? " / " + store.chatInfo.scenario : ""}` : "no chat"}</span>
        <span class="spacer"></span>
        <button ?disabled=${this._busy || store.activeChatId === null} @click=${this.refresh}>refresh</button>
        <button title="Open in a child window" @click=${this.popOut}>pop out</button>
        <button @click=${this.close}>close</button>
      </header>

      <ui-tabs
        .tabs=${[
          { id: "settings", label: "Settings" },
          { id: "static", label: "Static" },
          { id: "volatile", label: "Volatile" },
        ]}
        .active=${this._tab}
        panel-prefix="ctx-panel-"
        @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail as ContextTab)}
      ></ui-tabs>

      ${payload
        ? html`
            <div class="meter">
              <div class="bar"><span style=${`width:${metrics.percent}%`}></span></div>
              <div class="facts">
                <span>${formatTokens(metrics.used)} / ${formatTokens(metrics.max)} tokens (${metrics.percent}%)</span>
                <span>rebuild in ${metrics.rebuildIn} turn(s) of ${payload.rebuild_turns}</span>
                <span>compressed turns: ${metrics.compressedTurns}</span>
                <span>summary head: ${formatTokens(metrics.summaryTokens)} tokens</span>
                <span>baked lore: ${formatTokens(payload.lore_baked_tokens ?? 0)}${payload.lore_budget ? ` / ${formatTokens(payload.lore_budget)}` : ""}</span>
              </div>
              ${payload.budget_warning
                ? html`<div class="hint" style="color:var(--danger)">${payload.budget_warning}</div>`
                : null}
              ${payload.lore_warning
                ? html`<div class="hint" style="color:var(--danger)">${payload.lore_warning}</div>`
                : null}
            </div>
          `
        : null}

      ${this._tab === "settings"
        ? html`
            <div class="panel" role="tabpanel" id="ctx-panel-settings">
              <fieldset>
                <legend>Window budget (this chat)</legend>
                <div class="settings-grid">
                  ${this.numberField(
                    "Min tokens (target fill)",
                    this._minTokens,
                    payload ? `inherit (${payload.min_window})` : "inherit",
                    (value) => (this._minTokens = value),
                  )}
                  ${this.numberField(
                    "Max tokens",
                    this._maxTokens,
                    payload ? `inherit (${payload.max_window})` : "inherit",
                    (value) => (this._maxTokens = value),
                  )}
                  ${this.numberField(
                    "Max turns before rebuild",
                    this._rebuildTurns,
                    payload ? `inherit (${payload.rebuild_turns})` : "inherit",
                    (value) => (this._rebuildTurns = value),
                    "1",
                  )}
                </div>
                <div class="hint">
                  Blank inherits: min tokens falls back to the connection's target fill (24k), max tokens to
                  its context size (then the default window), and rebuild turns to the server default.
                  ${context.max_tokens ? ` chat tokens: ${context.max_tokens}.` : ""}
                  ${context.min_tokens ? ` chat min: ${context.min_tokens}.` : ""}
                  ${context.rebuild_turns ? ` chat rebuild turns: ${context.rebuild_turns}.` : ""}
                </div>
              </fieldset>

              <fieldset>
                <legend>Chat compression (browser LLMLingua-2)</legend>
                <div class="settings-grid">
                  <label>Enabled
                    <select
                      .value=${this._compEnabled}
                      @change=${(e: Event) => (this._compEnabled = (e.target as HTMLSelectElement).value)}
                    >
                      <option value="">inherit (${this._profileCompressor?.enabled ? "on" : "off"})</option>
                      <option value="true">on</option>
                      <option value="false">off</option>
                    </select>
                  </label>
                  ${this.numberField(
                    "Rate (fraction kept)",
                    this._rate,
                    this._profileCompressor ? `inherit (${this._profileCompressor.rate})` : "inherit",
                    (value) => (this._rate = value),
                    "0",
                  )}
                  ${this.numberField(
                    "Keep newest N turns raw",
                    this._keepTurns,
                    this._profileCompressor ? `inherit (${this._profileCompressor.keepTurns})` : "inherit",
                    (value) => (this._keepTurns = value),
                  )}
                  ${this.numberField(
                    "Minimum characters per turn",
                    this._minChars,
                    this._profileCompressor ? `inherit (${this._profileCompressor.minChars})` : "inherit",
                    (value) => (this._minChars = value),
                  )}
                  <label>Chunk size (tokens)
                    <select
                      .value=${this._chunkSize}
                      @change=${(e: Event) => (this._chunkSize = (e.target as HTMLSelectElement).value)}
                    >
                      <option value="">inherit (${this._profileCompressor?.chunkSize ?? 256})</option>
                      ${COMPRESSOR_CHUNK_SIZES.map(
                        (size) => html`<option value=${size}>${size}</option>`,
                      )}
                    </select>
                  </label>
                  ${this.numberField(
                    "Chunk overlap (%)",
                    this._chunkOverlap,
                    this._profileCompressor ? `inherit (${this._profileCompressor.chunkOverlap}%)` : "inherit",
                    (value) => (this._chunkOverlap = value),
                    "0",
                    "30",
                  )}
                  <label>Model id
                    <input
                      .value=${this._model}
                      placeholder=${this._profileCompressor?.model ?? "inherit"}
                      @change=${(e: Event) => (this._model = (e.target as HTMLInputElement).value)}
                    />
                  </label>
                  <label>Quantization
                    <select
                      .value=${this._quantize}
                      @change=${(e: Event) => (this._quantize = (e.target as HTMLSelectElement).value)}
                    >
                      <option value="">inherit (${this._profileCompressor?.quantize ?? "auto"})</option>
                      ${COMPRESSOR_QUANTIZE_OPTIONS.map(
                        (option) => html`<option value=${option.value}>${option.label}</option>`,
                      )}
                    </select>
                  </label>
                </div>
                <div class="hint">
                  Blank fields inherit the profile compression settings (Settings → Compression);
                  changes apply to this chat only.
                  ${compressor.model ? ` chat model: ${compressor.model}.` : ""}
                  ${compressor.quantize ? ` quantize: ${compressor.quantize}.` : ""}
                </div>
              </fieldset>

              <div class="actions">
                <button ?disabled=${this._saving || !store.activeChatId} @click=${this.save}>save</button>
                <button ?disabled=${this._saving || !store.activeChatId} @click=${this.reset}>reset to inherited</button>
                ${this._saving ? html`<span class="hint">saving…</span>` : null}
              </div>
            </div>
          `
        : this.renderBlocks(this._tab)}
    `;
  }

  private renderBlocks(tab: ContextTab) {
    const payload = store.context;
    const groups = groupsForTab(payload, tab);
    if (!payload) {
      return html`<div class="empty" role="tabpanel" id=${`ctx-panel-${tab}`}>
        No context yet${store.activeChatId === null ? "." : " — refresh to pull it."}
      </div>`;
    }
    return html`
      <div class="panel" role="tabpanel" id=${`ctx-panel-${tab}`}>
        ${groups.length
          ? groups.map((group) => this.renderSection(group))
          : html`<div class="empty">No ${tab} blocks in the current window.</div>`}
        <div class="facts">
          <span>Pulling the context can rebuild the window, exactly like the next reply would.</span>
        </div>
      </div>
    `;
  }

  private renderSection(group: ContextSectionGroup) {
    return html`
      <div class="section">
        <div class="section-head">
          <span>${group.section}</span>
          <span class="spacer"></span>
          <span>${group.blocks.length} block(s) · ${formatTokens(group.tokens)} tok</span>
        </div>
        ${group.blocks.map((block) => this.renderBlock(block, group))}
      </div>
    `;
  }

  private renderBlock(block: ContextBlock, group: ContextSectionGroup) {
    const index = CONTEXT_SECTIONS.indexOf(group.section) * 1000 + group.blocks.indexOf(block);
    const open = !!this._open[index];
    const meta: string[] = [];
    if (block.name) meta.push(block.name);
    if (block.role) meta.push(block.role);
    if (block.member !== null && block.member !== undefined) meta.push(`member ${block.member}`);
    if (block.turn_id) meta.push(`turn ${block.turn_id}`);
    return html`
      <div class="row" @click=${() => this.toggle(index)}>
        <span class="chip ${block.compressed ? "compressed" : ""}">${block.compressed ? `${block.source} · compressed` : block.source}</span>
        <div class="main">
          <div class="title">${meta.join(" · ")}</div>
          <div class="text ${open ? "open" : ""}">${block.text}</div>
        </div>
        <span class="tokens">${block.tokens} tok</span>
      </div>
    `;
  }
}

function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

customElements.define("context-inspector", ContextInspector);
