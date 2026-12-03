import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles } from "../ui/styles";
import { store } from "../../state/store";
import { loadCompressorConfig, saveCompressorConfig } from "../../state/config";
import "../ui/ui-help";
import {
  COMPRESSOR_CHUNK_SIZES,
  COMPRESSOR_MODELS,
  COMPRESSOR_PROFILES,
  COMPRESSOR_SERVER_MODELS,
  SERVER_COMPRESSOR_QUANTIZE_OPTIONS,
  compressorKeepRate,
  compressorModelLabel,
  formatForceTokens,
  parseForceTokens,
  quantizeOptionsFor,
  type CompressorChunkSize,
  type CompressorProfile,
  type CompressorQuantize,
  type ServerCompressorQuantize,
} from "../../state/compressor";

// Compression tab: full clientside worker config.
export class SettingsCompression extends LitElement {
  static properties = {
    _enabled: { state: true },
    _profile: { state: true },
    _rate: { state: true },
    _keep: { state: true },
    _minChars: { state: true },
    _chunkSize: { state: true },
    _chunkOverlap: { state: true },
    _model: { state: true },
    _quantize: { state: true },
    _serverEnabled: { state: true },
    _serverProvider: { state: true },
    _serverEndpoint: { state: true },
    _serverModel: { state: true },
    _serverQuantize: { state: true },
    _serverMaxPerScan: { state: true },
    _serverForceTokens: { state: true },
    _serverDropConsecutive: { state: true },
    _serverTimeout: { state: true },
    _loaded: { state: true },
    _status: { state: true },
  };

  static styles = [
    sharedStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
        max-width: 640px;
      }
      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
      }
      textarea {
        min-height: 76px;
        resize: vertical;
        font-family: var(--mono, monospace);
      }
      .check {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .error {
        font-size: var(--font-label);
        overflow-wrap: anywhere;
      }
    `,
  ];

  declare _enabled: boolean;
  declare _profile: CompressorProfile;
  declare _rate: number;
  declare _keep: number;
  declare _minChars: number;
  declare _chunkSize: CompressorChunkSize;
  declare _chunkOverlap: number;
  declare _model: string;
  declare _quantize: CompressorQuantize;
  declare _serverEnabled: boolean;
  declare _serverProvider: "auto" | "heuristic" | "llmlingua2";
  declare _serverEndpoint: string;
  declare _serverModel: string;
  declare _serverQuantize: ServerCompressorQuantize;
  declare _serverMaxPerScan: number;
  declare _serverForceTokens: string;
  declare _serverDropConsecutive: boolean;
  declare _serverTimeout: number;
  declare _loaded: boolean;
  declare _status: string;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._enabled = false;
    this._profile = "balanced";
    this._rate = 0.65;
    this._keep = 8;
    this._minChars = 80;
    this._chunkSize = 256;
    this._chunkOverlap = 20;
    this._model = "";
    this._quantize = "auto";
    this._serverEnabled = true;
    this._serverProvider = "auto";
    this._serverEndpoint = "";
    this._serverModel = "";
    this._serverQuantize = "auto";
    this._serverMaxPerScan = 4;
    this._serverForceTokens = "";
    this._serverDropConsecutive = true;
    this._serverTimeout = 60;
    this._loaded = false;
    this._status = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    // The worker status/fallback lives on the store: re-render when it moves.
    this.unsubscribe = store.subscribe(() => this.requestUpdate());
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private async load(): Promise<void> {
    const cfg = await loadCompressorConfig();
    this._enabled = cfg.enabled;
    this._profile = cfg.profile;
    this._rate = cfg.rate;
    this._keep = cfg.keepTurns;
    this._minChars = cfg.minChars;
    this._chunkSize = cfg.chunkSize;
    this._chunkOverlap = cfg.chunkOverlap;
    this._model = cfg.model;
    this._quantize = cfg.quantize;
    this._serverEnabled = cfg.server.enabled;
    this._serverProvider = cfg.server.provider;
    this._serverEndpoint = cfg.server.endpoint;
    this._serverModel = cfg.server.model;
    this._serverQuantize = cfg.server.quantize;
    this._serverMaxPerScan = cfg.server.maxPerScan;
    this._serverForceTokens = formatForceTokens(cfg.server.forceTokens);
    this._serverDropConsecutive = cfg.server.dropConsecutive;
    this._serverTimeout = cfg.server.timeoutSecs;
    if (!quantizeOptionsFor(this._model).some((option) => option.value === this._quantize)) {
      this._quantize = "auto";
    }
    this._loaded = true;
  }

  private currentConfig() {
    return {
      enabled: this._enabled,
      profile: this._profile,
      rate:
        this._profile === "custom"
          ? this._rate
          : compressorKeepRate(this._profile, this._rate),
      keepTurns: this._keep,
      minChars: this._minChars,
      chunkSize: this._chunkSize,
      chunkOverlap: this._chunkOverlap,
      model: this._model,
      quantize: this._quantize,
      server: {
        enabled: this._serverEnabled,
        provider: this._serverProvider,
        endpoint: this._serverEndpoint,
        model: this._serverModel,
        quantize: this._serverQuantize,
        timeoutSecs: this._serverTimeout,
        maxPerScan: this._serverMaxPerScan,
        forceTokens: parseForceTokens(this._serverForceTokens),
        dropConsecutive: this._serverDropConsecutive,
      },
    };
  }

  private async save(): Promise<void> {
    const cfg = this.currentConfig();
    await saveCompressorConfig(cfg);
    store.setCompressorConfig(cfg);
    this.dispatchEvent(new CustomEvent("compressor-config", { detail: cfg, bubbles: true, composed: true }));
    this._status = "saved";
  }

  /** Restart the worker after an unavailable/error state. */
  private retry(): void {
    this.dispatchEvent(
      new CustomEvent("compressor-config", {
        detail: this.currentConfig(),
        bubbles: true,
        composed: true,
      }),
    );
    this._status = "retrying…";
  }

  private setProfile(value: CompressorProfile): void {
    this._profile = value;
    if (value === "custom" && (this._rate <= 0 || this._rate > 1)) {
      this._rate = 0.65;
    }
  }

  private setModel(value: string): void {
    this._model = value;
    const allowed = quantizeOptionsFor(value).map((option) => option.value);
    if (!allowed.includes(this._quantize)) this._quantize = "auto";
  }

  private quantizeSelect() {
    const options = quantizeOptionsFor(this._model);
    return html`
      <select
        ?disabled=${!this._loaded}
        .value=${this._quantize}
        @change=${(e: Event) => (this._quantize = (e.target as HTMLSelectElement).value as CompressorQuantize)}
      >
        ${options.map(
          (option) => html`<option value=${option.value} ?selected=${option.value === this._quantize}>
            ${option.label}
          </option>`,
        )}
      </select>
    `;
  }

  private modelSelect(
    value: string,
    set: (value: string) => void,
    models: ReadonlyArray<{ value: string; label: string }> = COMPRESSOR_MODELS,
  ) {
    const known = models.some((model) => model.value === value);
    return html`
      <select ?disabled=${!this._loaded} .value=${value} @change=${(e: Event) => set((e.target as HTMLSelectElement).value)}>
        ${models.map(
          (model) => html`<option value=${model.value} ?selected=${model.value === value}>
            ${model.label}
          </option>`,
        )}
        ${known ? null : html`<option value=${value} ?selected=${true}>custom: ${value}</option>`}
      </select>
    `;
  }

  render() {
    return html`
      <label class="check">
        <input type="checkbox" ?disabled=${!this._loaded} .checked=${this._enabled} @change=${(e: Event) => (this._enabled = (e.target as HTMLInputElement).checked)} />
        enabled (browser compression worker; load happens when enabled)
      </label>
      <label>Profile <ui-help label="compression profile" text="Light keeps 80%, Balanced 65%, Strong 50%. Off is the master disable; Custom uses the rate below."></ui-help>
        <select
          ?disabled=${!this._loaded}
          .value=${this._profile}
          @change=${(e: Event) => this.setProfile((e.target as HTMLSelectElement).value as CompressorProfile)}
        >
          ${COMPRESSOR_PROFILES.map(
            (option) => html`<option value=${option.value} ?selected=${option.value === this._profile}>
              ${option.label}
            </option>`,
          )}
        </select>
      </label>
      <label>Custom keep rate <ui-help label="custom keep rate" text="Fraction of tokens kept for the Custom profile (0.1..0.9); the simple profiles ignore it."></ui-help>
        <input
          type="number"
          min="0.1"
          max="0.9"
          step="0.05"
          ?disabled=${!this._loaded || this._profile !== "custom"}
          .value=${String(this._rate)}
          @change=${(e: Event) => (this._rate = Number((e.target as HTMLInputElement).value))}
        />
      </label>
      <label>Keep newest N turns raw <ui-help label="keep newest turns" text="The newest turns are never compressed; the Scroll always renders them verbatim."></ui-help>
        <input type="number" min="0" ?disabled=${!this._loaded} .value=${String(this._keep)} @change=${(e: Event) => (this._keep = Number((e.target as HTMLInputElement).value))} />
      </label>
      <label>Minimum characters per turn <ui-help label="minimum characters" text="Shorter turns are skipped; compressing them costs more than it saves."></ui-help>
        <input type="number" min="0" ?disabled=${!this._loaded} .value=${String(this._minChars)} @change=${(e: Event) => (this._minChars = Number((e.target as HTMLInputElement).value))} />
      </label>
      <label>Chunk size (model tokens) <ui-help label="chunk size" text="Token window per model pass. Larger windows are slower but see more context."></ui-help>
        <select ?disabled=${!this._loaded} .value=${String(this._chunkSize)} @change=${(e: Event) => (this._chunkSize = Number((e.target as HTMLSelectElement).value) as CompressorChunkSize)}>
          ${COMPRESSOR_CHUNK_SIZES.map(
            (size) => html`<option value=${size} ?selected=${size === this._chunkSize}>${size} tokens</option>`,
          )}
        </select>
      </label>
      <label>Chunk overlap (%) <ui-help label="chunk overlap" text="Context overlap between adjacent windows. It is never duplicated in the output."></ui-help>
        <input type="number" min="0" max="30" step="1" ?disabled=${!this._loaded} .value=${String(this._chunkOverlap)} @change=${(e: Event) => (this._chunkOverlap = Math.max(0, Math.min(30, Number((e.target as HTMLInputElement).value) || 0)))} />
      </label>
      <label>Browser model <ui-help label="browser model" text="ONNX checkpoint used by the browser worker. DistilRoBERTa is the default; TinyBERT/XLM-R are LLMLingua-2 classifiers."></ui-help>
        ${this.modelSelect(this._model, (value) => this.setModel(value))}
      </label>
      <label>Browser quantization <ui-help label="browser quantization" text="Export precision: smaller downloads and faster runs trade accuracy. The list only offers exports the checkpoint ships."></ui-help>
        ${this.quantizeSelect()}
      </label>
      <div class="muted">
        DistilBERT/DistilRoBERTa are base ONNX models scored by token entropy;
        the TinyBERT/XLM-R options are LLMLingua-2 keep/drop classifiers.
        Quantization trades download size and speed for accuracy: DistilRoBERTa
        ships fp32/fp16/q8, DistilBERT also q4/q4f16. Changing it reloads the
        model when saved. Long turns are processed in token windows; the overlap
        is used as context only and never duplicated in the output.
      </div>
      <div class="muted">
        If the chosen checkpoint fails to load (offline download, bad export, browser
        memory), this session retries progressively smaller exports
        (DistilRoBERTa q8 → DistilBERT q8 → TinyBERT fp32). The saved model is never
        changed: save or <em>retry model load</em> starts from your choice again.
      </div>
      ${store.compressorFallback
        ? html`<div class="error">
            Using ${compressorModelLabel(store.compressorFallback.model)} because
            ${compressorModelLabel(store.compressorFallback.requested)} failed
            ${store.compressorFallback.reason ? `(${store.compressorFallback.reason})` : ""}.
            Retry to load the configured model again.
          </div>`
        : null}

      <fieldset>
        <legend>Server-side compression</legend>
        <label class="check">
          <input
            type="checkbox"
            ?disabled=${!this._loaded}
            .checked=${this._serverEnabled}
            @change=${(e: Event) => (this._serverEnabled = (e.target as HTMLInputElement).checked)}
          />
          enabled (background worker; skips already-compressed turns)
        </label>
        <label>Provider <ui-help label="server provider" text="auto probes the bundled Python sidecar and falls back to the pure-Go heuristic."></ui-help>
          <select
            ?disabled=${!this._loaded}
            .value=${this._serverProvider}
            @change=${(e: Event) => (this._serverProvider = (e.target as HTMLSelectElement).value as "auto" | "heuristic" | "llmlingua2")}
          >
            <option value="auto">auto (sidecar when configured, else heuristic)</option>
            <option value="heuristic">heuristic (pure Go, no model)</option>
            <option value="llmlingua2">LLMLingua-2 HTTP sidecar</option>
          </select>
        </label>
        <label>Sidecar endpoint <ui-help label="sidecar endpoint" text="Loopback URL of the Python LLMLingua-2 companion. Leave blank to use the bundled default."></ui-help>
          <input
            ?disabled=${!this._loaded}
            placeholder="http://127.0.0.1:8099/compress"
            .value=${this._serverEndpoint}
            @change=${(e: Event) => (this._serverEndpoint = (e.target as HTMLInputElement).value)}
          />
        </label>
        <label>Server model <ui-help label="server model" text="LLMLingua-2 checkpoint the sidecar loads for compaction."></ui-help>
          ${this.modelSelect(this._serverModel, (value) => (this._serverModel = value), COMPRESSOR_SERVER_MODELS)}
        </label>
        <label>Server quantization <ui-help label="server quantization" text="Precision requested from the sidecar per call (auto/int8/fp16)."></ui-help>
          <select
            ?disabled=${!this._loaded}
            .value=${this._serverQuantize}
            @change=${(e: Event) => (this._serverQuantize = (e.target as HTMLSelectElement).value as ServerCompressorQuantize)}
          >
            ${SERVER_COMPRESSOR_QUANTIZE_OPTIONS.map(
              (option) => html`<option value=${option.value} ?selected=${option.value === this._serverQuantize}>${option.label}</option>`,
            )}
          </select>
        </label>
        <label>Sidecar timeout (seconds) <ui-help label="sidecar timeout" text="How long a single compaction request may take before the heuristic takes over."></ui-help>
          <input
            type="number"
            min="5"
            ?disabled=${!this._loaded}
            .value=${String(this._serverTimeout)}
            @change=${(e: Event) => (this._serverTimeout = Number((e.target as HTMLInputElement).value) || 60)}
          />
        </label>
        <label>Max turns per scan <ui-help label="max turns per scan" text="Cap on turns compacted in one background scan."></ui-help>
          <input
            type="number"
            min="1"
            ?disabled=${!this._loaded}
            .value=${String(this._serverMaxPerScan)}
            @change=${(e: Event) => (this._serverMaxPerScan = Math.max(1, Number((e.target as HTMLInputElement).value) || 1))}
          />
        </label>
        <label>Force tokens for LLMLingua-2 <ui-help label="force tokens" text="Tokens the compressor must keep, one per line."></ui-help> (one per line; \\n for newline)
          <textarea
            ?disabled=${!this._loaded}
            .value=${this._serverForceTokens}
            @change=${(e: Event) => (this._serverForceTokens = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
        </label>
        <label class="check">
          <input
            type="checkbox"
            ?disabled=${!this._loaded}
            .checked=${this._serverDropConsecutive}
            @change=${(e: Event) => (this._serverDropConsecutive = (e.target as HTMLInputElement).checked)}
          />
          drop consecutive tokens (LLMLingua-2)
        </label>
        <div class="muted">
          The built-in heuristic drop-in works without extra software. The named
          LLMLingua-2 models (mBERT Base / XLM-R Large) require a local or remote
          sidecar exposing <code>POST {text, rate, model} → {text}</code>.
          Server quantization applies the next time the sidecar loads the model
          (int8 is CPU dynamic quantization; fp16 prefers CUDA). Force tokens and
          drop-consecutive are passed to LLMLingua-2 on every request.
        </div>
        <div class="muted">
          The Python companion is not shipped as an installed venv. On a packaged
          Windows build run <code>setup-companion.cmd</code> once (or
          <code>chronicles-server -companion-setup -companion-uv</code>);
          Linux/macOS use <code>companion/setup.sh</code>. If the venv lives
          outside <code>companion/.venv</code> (custom path or a read-only install
          directory), set <code>app.companion.venv</code> in
          <code>&lt;data&gt;/defaults/configs/app.json</code>. Until the interpreter
          can import llmlingua, the pure-Go heuristic is used.
        </div>
      </fieldset>

      <div class="muted">
        Scroll grouping, cache TTLs, and the context budget live in Settings → Scroll.
      </div>
      <div class="muted">status: ${store.compressorStatus}${store.compressorBacklog ? ` (${store.compressorBacklog} queued)` : ""}${store.compressorStatus === "loading" && store.compressorProgress > 0 ? ` — ${Math.round(store.compressorProgress * 100)}%${store.compressorProgressFile ? ` (${store.compressorProgressFile})` : ""}` : ""}</div>
      ${store.compressorError ? html`<div class="error">${store.compressorError}</div>` : null}
      ${this._status ? html`<div class="muted">${this._status}</div>` : null}
      <div>
        <button ?disabled=${!this._loaded} @click=${this.save}>save compression</button>
        <button ?disabled=${!this._loaded || !this._enabled} @click=${this.retry}>retry model load</button>
      </div>
    `;
  }
}

customElements.define("settings-compression", SettingsCompression);
