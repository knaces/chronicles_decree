import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { store } from "../../state/store";
import { api } from "../../api/client";
import { toast } from "../../state/toast";
import { loadCompressorConfig } from "../../state/config";
import { type ContextTab } from "../../state/context";
import { type CompressorConfig } from "../../state/compressor";
import type { ContextSettings, CompressorSettings } from "../../api/types";
import "../ui/ui-tabs";
import "./budget-bar";
import {
  renderContextBlocks,
  renderContextHeader,
  renderContextMeter,
  renderContextSettings,
  renderContextTabs,
} from "./context-views";
import { overrideStyles } from "../settings/override-views";
import { errorMessage } from "../../api/errors";
import { clearFields, sparseFields, type SparseField } from "../../state/overrides";

// Context surface: what is baked, what is compressed, what is volatile,
// how close the next rebuild is, and the per-chat budget/compression
// overrides that shape it. State and actions live here; the pieces are
// rendered by `context-views.ts`.
export class ContextInspector extends LitElement {
  static properties = {
    _open: { state: true },
    _busy: { state: true },
    _tab: { state: true },
    _loaded: { state: true },
    _saving: { state: true },
    _profileCompressor: { state: true },
    _maxTokens: { state: true },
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
    uiStyles,
    overrideStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        gap: var(--space-2);
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 10px 12px;
        max-height: 92vh;
        overflow: auto;
        font-size: var(--font-label);
      }
      :host(.plain) {
        max-height: none;
        border: none;
        border-radius: 0;
      }
      header {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      header h3 {
        margin: 0;
        font-size: var(--font-title);
      }
      .meter {
        display: grid;
        gap: var(--space-1);
      }
      .bar {
        height: 8px;
        border-radius: var(--radius-pill);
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
        font-size: var(--font-hint);
      }
      .panel {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        min-height: 0;
      }
      .section {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
      }
      .section-head {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        padding: 4px 8px;
        background: var(--bg);
        font-size: var(--font-hint);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      .row {
        display: grid;
        grid-template-columns: auto 1fr auto;
        gap: var(--space-2);
        align-items: start;
        padding: 5px 8px;
        border-top: 1px solid var(--border);
        cursor: pointer;
      }
      .row:hover {
        background: rgba(124, 156, 255, 0.05);
      }
      .chip {
        font-size: calc(var(--font-hint) - 1px);
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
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
        font-size: var(--font-hint);
        white-space: nowrap;
      }
      .empty {
        color: var(--muted);
        padding: 10px 2px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        display: grid;
        gap: 6px;
      }
      legend {
        font-size: var(--font-hint);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      .settings-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 6px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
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

  async refresh(): Promise<void> {
    this._busy = true;
    try {
      await store.refreshContext();
    } finally {
      this._busy = false;
    }
  }

  toggle(index: number): void {
    this._open = { ...this._open, [index]: !this._open[index] };
  }

  popOut(): void {
    this.dispatchEvent(new CustomEvent("open-context-window", { bubbles: true, composed: true }));
  }

  close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  /** Field descriptor for the context section: blank text clears, numbers parse. */
  private contextFields(): SparseField[] {
    return [
      { key: "max_tokens", value: this._maxTokens, blank: textBlank, encode: (value) => Number(value) },
      { key: "rebuild_turns", value: this._rebuildTurns, blank: textBlank, encode: (value) => Number(value) },
    ];
  }

  /** Field descriptor for the compressor section. */
  private compressorFields(): SparseField[] {
    return [
      { key: "enabled", value: this._compEnabled, encode: (value) => value === "true" },
      { key: "rate", value: this._rate, blank: textBlank, encode: (value) => Number(value) },
      { key: "keep_turns", value: this._keepTurns, blank: textBlank, encode: (value) => Number(value) },
      { key: "min_chars", value: this._minChars, blank: textBlank, encode: (value) => Number(value) },
      { key: "chunk_size", value: this._chunkSize, blank: textBlank, encode: (value) => Number(value) },
      { key: "chunk_overlap", value: this._chunkOverlap, blank: textBlank, encode: (value) => Number(value) },
      { key: "model", value: this._model, blank: textBlank, encode: (value) => String(value).trim() },
      { key: "quantize", value: this._quantize, blank: textBlank, encode: (value) => String(value).trim() },
    ];
  }

  /** Builds the sparse settings patch; blank fields clear the override. */
  private settingsPatch(): Record<string, unknown> {
    return {
      context: sparseFields(this.contextFields()),
      compressor: sparseFields(this.compressorFields()),
    };
  }

  async save(): Promise<void> {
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
      toast(errorMessage(err), "error");
    } finally {
      this._saving = false;
    }
  }

  async reset(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    this._saving = true;
    try {
      const info = await api.chats.updateSettings(chatId, {
        context: clearFields(this.contextFields()),
        compressor: clearFields(this.compressorFields()),
      });
      store.setChatInfo(info);
      this.syncSettings();
      await this.refresh();
      toast("context settings reset to inherited", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      this._saving = false;
    }
  }

  render() {
    const payload = store.context;
    const context = (store.chatInfo?.context ?? {}) as ContextSettings;
    const compressor = (store.chatInfo?.compressor ?? {}) as CompressorSettings;
    return html`
      ${renderContextHeader(this)}
      ${renderContextTabs(this)}
      ${renderContextMeter(payload)}
      ${this._tab === "settings"
        ? renderContextSettings(this, payload, context, compressor)
        : renderContextBlocks(this, this._tab)}
    `;
  }
}

function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

function textBlank(value: unknown): boolean {
  return String(value).trim() === "";
}

customElements.define("context-inspector", ContextInspector);
