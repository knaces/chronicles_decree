// Presentational pieces of the context inspector: header, tabs, meter, the
// settings tab, and the block views. The element owns state and actions.
import { html } from "lit";
import { store } from "../state/store";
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
import type { ContextBlock, ContextPayload, ContextSettings, CompressorSettings } from "../api/types";

/** State and actions the views read from `context-inspector`. */
export interface ContextHost {
  _tab: ContextTab;
  _open: Record<number, boolean>;
  _busy: boolean;
  _saving: boolean;
  _profileCompressor: CompressorConfig | null;
  _maxTokens: string;
  _rebuildTurns: string;
  _compEnabled: string;
  _rate: string;
  _keepTurns: string;
  _minChars: string;
  _chunkSize: string;
  _chunkOverlap: string;
  _model: string;
  _quantize: string;
  refresh(): Promise<void>;
  popOut(): void;
  close(): void;
  save(): Promise<void>;
  reset(): Promise<void>;
  toggle(index: number): void;
}

export function renderContextHeader(host: ContextHost) {
  return html`
    <header>
      <h3>Context</h3>
      <span class="muted">${store.chatInfo ? `${store.chatInfo.universe}${store.chatInfo.scenario ? " / " + store.chatInfo.scenario : ""}` : "no chat"}</span>
      <span class="spacer"></span>
      <button ?disabled=${host._busy || store.activeChatId === null} @click=${host.refresh}>refresh</button>
      <button title="Open in a child window" @click=${host.popOut}>pop out</button>
      <button @click=${host.close}>close</button>
    </header>
  `;
}

export function renderContextTabs(host: ContextHost) {
  return html`
    <ui-tabs
      .tabs=${[
        { id: "settings", label: "Settings" },
        { id: "static", label: "Static" },
        { id: "volatile", label: "Volatile" },
      ]}
      .active=${host._tab}
      panel-prefix="ctx-panel-"
      @tab-change=${(e: CustomEvent<string>) => (host._tab = e.detail as ContextTab)}
    ></ui-tabs>
  `;
}

export function renderContextMeter(payload: ContextPayload | null) {
  if (!payload) return null;
  const metrics = contextMetrics(payload);
  return html`
    <div class="meter">
      <budget-bar .budget=${payload.budget ?? null}></budget-bar>
      <div class="facts">
        <span>${formatTokens(metrics.used)} / ${formatTokens(metrics.max)} tokens (${metrics.percent}%)</span>
        <span>rebuild in ${metrics.rebuildIn} turn(s) of ${payload.rebuild_turns}</span>
        <span>compressed turns: ${metrics.compressedTurns}</span>
        <span>summary head: ${formatTokens(metrics.summaryTokens)} tokens</span>
        <span>lore: ${formatTokens(payload.budget?.hard.lore ?? payload.lore_baked_tokens ?? 0)}${payload.lore_budget ? ` / ${formatTokens(payload.lore_budget)}` : ""}</span>
      </div>
      ${(payload.warnings ?? payload.budget?.warnings ?? []).map(
        (warning) => html`<div class="hint" style="color:var(--danger)">${warning}</div>`,
      )}
      ${payload.lore_warning
        ? html`<div class="hint" style="color:var(--danger)">${payload.lore_warning}</div>`
        : null}
    </div>
  `;
}

export function numberField(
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

export function renderContextSettings(
  host: ContextHost,
  payload: ContextPayload | null,
  context: ContextSettings,
  compressor: CompressorSettings,
) {
  return html`
    <div class="panel" role="tabpanel" id="ctx-panel-settings">
      <fieldset>
        <legend>Window budget (this chat)</legend>
        <div class="settings-grid">
          ${numberField(
            "Max context window",
            host._maxTokens,
            payload ? `inherit (${payload.max_window})` : "inherit",
            (value) => (host._maxTokens = value),
          )}
          ${numberField(
            "Max turns before rebuild",
            host._rebuildTurns,
            payload ? `inherit (${payload.rebuild_turns})` : "inherit",
            (value) => (host._rebuildTurns = value),
            "1",
          )}
        </div>
        <div class="hint">
          Blank inherits: the max context window falls back to the connection's context size
          (then the default 48k), and rebuild turns to the profile budget (then auto by window).
          ${context.max_tokens ? ` chat tokens: ${context.max_tokens}.` : ""}
          ${context.rebuild_turns ? ` chat rebuild turns: ${context.rebuild_turns}.` : ""}
        </div>
      </fieldset>

      <fieldset>
        <legend>Chat compression (browser LLMLingua-2)</legend>
        <div class="settings-grid">
          <label>Enabled <ui-help label="chat compression" text="Per-chat override for the browser compressor; inherit follows the profile setting."></ui-help>
            <select
              .value=${host._compEnabled}
              @change=${(e: Event) => (host._compEnabled = (e.target as HTMLSelectElement).value)}
            >
              <option value="">inherit (${host._profileCompressor?.enabled ? "on" : "off"})</option>
              <option value="true">on</option>
              <option value="false">off</option>
            </select>
          </label>
          ${numberField(
            "Rate (fraction kept)",
            host._rate,
            host._profileCompressor ? `inherit (${host._profileCompressor.rate})` : "inherit",
            (value) => (host._rate = value),
            "0",
          )}
          ${numberField(
            "Keep newest N turns raw",
            host._keepTurns,
            host._profileCompressor ? `inherit (${host._profileCompressor.keepTurns})` : "inherit",
            (value) => (host._keepTurns = value),
          )}
          ${numberField(
            "Minimum characters per turn",
            host._minChars,
            host._profileCompressor ? `inherit (${host._profileCompressor.minChars})` : "inherit",
            (value) => (host._minChars = value),
          )}
          <label>Chunk size (tokens) <ui-help label="chunk size" text="Token window per compression pass; inherit follows the profile."></ui-help>
            <select
              .value=${host._chunkSize}
              @change=${(e: Event) => (host._chunkSize = (e.target as HTMLSelectElement).value)}
            >
              <option value="">inherit (${host._profileCompressor?.chunkSize ?? 256})</option>
              ${COMPRESSOR_CHUNK_SIZES.map(
                (size) => html`<option value=${size}>${size}</option>`,
              )}
            </select>
          </label>
          ${numberField(
            "Chunk overlap (%)",
            host._chunkOverlap,
            host._profileCompressor ? `inherit (${host._profileCompressor.chunkOverlap}%)` : "inherit",
            (value) => (host._chunkOverlap = value),
            "0",
            "30",
          )}
          <label>Model id <ui-help label="model id" text="Browser ONNX checkpoint id for this chat; blank inherits the profile checkpoint."></ui-help>
            <input
              .value=${host._model}
              placeholder=${host._profileCompressor?.model ?? "inherit"}
              @change=${(e: Event) => (host._model = (e.target as HTMLInputElement).value)}
            />
          </label>
          <label>Quantization <ui-help label="quantization" text="Export precision for this chat; inherit follows the profile."></ui-help>
            <select
              .value=${host._quantize}
              @change=${(e: Event) => (host._quantize = (e.target as HTMLSelectElement).value)}
            >
              <option value="">inherit (${host._profileCompressor?.quantize ?? "auto"})</option>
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
        <button ?disabled=${host._saving || !store.activeChatId} @click=${host.save}>save</button>
        <button ?disabled=${host._saving || !store.activeChatId} @click=${host.reset}>reset to inherited</button>
        ${host._saving ? html`<span class="hint">saving…</span>` : null}
      </div>
    </div>
  `;
}

export function renderContextBlocks(host: ContextHost, tab: ContextTab) {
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
        ? groups.map((group) => renderContextSection(host, group))
        : html`<div class="empty">No ${tab} blocks in the current window.</div>`}
      <div class="facts">
        <span>Pulling the context can rebuild the window, exactly like the next reply would.</span>
      </div>
    </div>
  `;
}

export function renderContextSection(host: ContextHost, group: ContextSectionGroup) {
  return html`
    <div class="section">
      <div class="section-head">
        <span>${group.section}</span>
        <span class="spacer"></span>
        <span>${group.blocks.length} block(s) · ${formatTokens(group.tokens)} tok</span>
      </div>
      ${group.blocks.map((block) => renderContextBlock(host, block, group))}
    </div>
  `;
}

export function renderContextBlock(
  host: ContextHost,
  block: ContextBlock,
  group: ContextSectionGroup,
) {
  const index = CONTEXT_SECTIONS.indexOf(group.section) * 1000 + group.blocks.indexOf(block);
  const open = !!host._open[index];
  const meta: string[] = [];
  if (block.name) meta.push(block.name);
  if (block.role) meta.push(block.role);
  if (block.member !== null && block.member !== undefined) meta.push(`member ${block.member}`);
  if (block.turn_id) meta.push(`turn ${block.turn_id}`);
  return html`
    <div class="row" @click=${() => host.toggle(index)}>
      <span class="chip ${block.compressed ? "compressed" : ""}">${block.compressed ? `${block.source} · compressed` : block.source}</span>
      <div class="main">
        <div class="title">${meta.join(" · ")}</div>
        <div class="text ${open ? "open" : ""}">${block.text}</div>
      </div>
      <span class="tokens">${block.tokens} tok</span>
    </div>
  `;
}
