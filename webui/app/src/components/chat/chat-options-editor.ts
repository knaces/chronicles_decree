import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { ChatDraft, ReasoningEffort } from "../../state/chat-options";
import { clampTo } from "../../state/numbers";
import "../ui/ui-slider";
import "../ui/ui-help";

type NumericKey = Exclude<
  keyof ChatDraft,
  "max_key" | "reasoning_effort" | "request_reasoning" | "stream"
>;

interface SliderDef {
  key: NumericKey;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  hint?: string;
  integer?: boolean;
}

const SAMPLING: SliderDef[] = [
  { key: "temperature", label: "Temperature", min: 0, max: 2, step: 0.05, def: 1, hint: "Higher = more random. Typical 0.7–1.0." },
  { key: "top_p", label: "Top P", min: 0, max: 1, step: 0.01, def: 1, hint: "Nucleus sampling; 1.0 disables the cut." },
  { key: "min_p", label: "Min P", min: 0, max: 1, step: 0.01, def: 0, hint: "Drop tokens below this probability." },
  { key: "top_k", label: "Top K", min: 0, max: 200, step: 1, def: 0, hint: "0 = provider default.", integer: true },
  { key: "top_a", label: "Top A", min: 0, max: 1, step: 0.01, def: 0, hint: "0 = off." },
];

const PENALTIES: SliderDef[] = [
  { key: "repetition_penalty", label: "Repetition penalty", min: 0, max: 2, step: 0.01, def: 1, hint: "1.0 = off; typical 1.0–1.3." },
  { key: "frequency_penalty", label: "Frequency penalty", min: -2, max: 2, step: 0.05, def: 0, hint: "Penalize frequent tokens." },
  { key: "presence_penalty", label: "Presence penalty", min: -2, max: 2, step: 0.05, def: 0, hint: "Penalize tokens already used." },
];

const CONTEXT_PRESETS = [4096, 8192, 16384, 32768, 65536, 131072, 200000];
const MAX_PRESETS = [256, 512, 1024, 2048, 4096, 8192];

function shortNumber(n: number): string {
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000}k`;
  return String(n);
}

// Reusable structured editor for params.chat (ChatOptions). Emits
// chat-options-change with the updated draft; the parent owns saving.
export class ChatOptionsEditor extends LitElement {
  static properties = {
    draft: { attribute: false },
    modelContextWindow: { type: Number, attribute: "model-context-window" },
    modelMaxOutputTokens: { type: Number, attribute: "model-max-output-tokens" },
    hideContextSize: { type: Boolean, attribute: "hide-context-size" },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 8px 10px 10px;
        margin: 0;
        display: grid;
        gap: 6px;
      }
      legend {
        padding: 0 4px;
        font-size: var(--font-hint);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .opt {
        display: grid;
        grid-template-columns: 150px minmax(80px, 1fr) 78px 26px;
        gap: 6px;
        align-items: center;
      }
      .label {
        display: flex;
        gap: 6px;
        align-items: baseline;
        font-size: var(--font-label);
      }
      .state {
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
      }
      input[type="number"],
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 2px 4px;
      }
      input[type="number"] {
        width: 100%;
      }
      .reset {
        padding: 0;
        line-height: 20px;
        border-color: transparent;
        background: transparent;
        color: var(--muted);
      }
      .reset:hover {
        color: var(--danger);
        border-color: var(--danger);
      }
      .limit {
        grid-template-columns: 150px minmax(80px, 1fr) 26px;
      }
      .limits {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
      }
      .limits input[type="number"] {
        width: 110px;
      }
      .limits select {
        max-width: 190px;
      }
      .chips {
        display: flex;
        gap: 3px;
        flex-wrap: wrap;
      }
      .chips button {
        padding: 1px 6px;
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
      }
      .chips button:hover {
        color: var(--accent);
      }
      .reasoning {
        display: grid;
        grid-template-columns: 150px minmax(80px, 1fr);
        gap: 6px;
        align-items: center;
      }
      .toggle {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: var(--font-label);
      }

      @media (max-width: 700px) {
        .opt {
          grid-template-columns: 110px minmax(60px, 1fr) 70px 24px;
        }
        .limit {
          grid-template-columns: 110px minmax(80px, 1fr) 24px;
        }
      }
    `,
  ];

  declare draft: ChatDraft;
  declare modelContextWindow: number;
  declare modelMaxOutputTokens: number;
  /** The connection form's Scroll field owns MCW in Simple mode. */
  declare hideContextSize: boolean;

  constructor() {
    super();
    this.modelContextWindow = 0;
    this.modelMaxOutputTokens = 0;
    this.hideContextSize = false;
    this.draft = {
      context_size: null,
      max_response: null,
      max_key: "max_tokens",
      temperature: null,
      top_p: null,
      min_p: null,
      top_k: null,
      top_a: null,
      repetition_penalty: null,
      frequency_penalty: null,
      presence_penalty: null,
      reasoning_effort: "",
      reasoning_min_tokens: null,
      reasoning_max_tokens: null,
      request_reasoning: false,
      stream: true,
    };
  }

  private emit(next: ChatDraft): void {
    // Keep the local draft authoritative so rapid successive edits
    // (slider drag, preset clicks) never build on a stale parent value.
    this.draft = next;
    this.dispatchEvent(
      new CustomEvent<ChatDraft>("chat-options-change", {
        detail: next,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private set(key: NumericKey, value: number | null): void {
    this.emit({ ...this.draft, [key]: value });
  }

  private setReasoningEffort(value: string): void {
    const allowed = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
    const effort = allowed.has(value) ? (value as ReasoningEffort) : "";
    this.emit({ ...this.draft, reasoning_effort: effort });
  }

  private setRequestReasoning(value: boolean): void {
    this.emit({ ...this.draft, request_reasoning: value });
  }

  private setStreaming(value: boolean): void {
    this.emit({ ...this.draft, stream: value });
  }

  private numberValue(e: Event, def: SliderDef): void {
    const raw = (e.target as HTMLInputElement).value.trim();
    if (!raw) {
      this.set(def.key, null);
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = clampTo(parsed, def.min, def.max);
    this.set(def.key, def.integer ? Math.round(clamped) : clamped);
  }

  private slider(def: SliderDef) {
    const value = this.draft[def.key];
    const shown = value ?? def.def;
    return html`
      <div class="opt">
        <span class="label">
          ${def.label}${def.hint
            ? html` <ui-help label=${def.label} text=${def.hint}></ui-help>`
            : null}
          <span class="state">${value === null ? "default" : ""}</span>
        </span>
        <ui-slider
          .value=${shown}
          min=${def.min}
          max=${def.max}
          step=${def.step}
          aria-label=${def.label}
          @input=${(e: CustomEvent<number>) => {
            const parsed = Number(e.detail);
            this.set(def.key, def.integer ? Math.round(parsed) : parsed);
          }}
        ></ui-slider>
        <input
          type="number"
          min=${def.min}
          max=${def.max}
          step=${def.step}
          .value=${value === null ? "" : String(value)}
          placeholder=${String(def.def)}
          aria-label=${`${def.label} value`}
          @change=${(e: Event) => this.numberValue(e, def)}
        />
        <button
          type="button"
          class="reset"
          title="use provider default"
          ?disabled=${value === null}
          @click=${() => this.set(def.key, null)}
        >×</button>
      </div>
    `;
  }

  private renderLimits() {
    return html`
      <fieldset>
        <legend>Limits</legend>
        ${this.hideContextSize
          ? null
          : html`
              <div class="opt limit">
                <span class="label">Context size <ui-help label="context size" text="Prompt budget (max context window). The Scroll rebuilds near this ceiling; unset falls back to the connection context size, then 48k."></ui-help> <span class="state">${this.draft.context_size === null ? "default" : ""}${this.modelContextWindow > 0 ? ` · model max ${shortNumber(this.modelContextWindow)}` : ""}</span></span>
                <div class="limits">
                  <input
                    type="number"
                    min="0"
                    max=${this.modelContextWindow > 0 ? this.modelContextWindow : undefined}
                    step="1"
                    placeholder="tokens"
                    .value=${this.draft.context_size === null ? "" : String(this.draft.context_size)}
                    @change=${(e: Event) => {
                      const raw = (e.target as HTMLInputElement).value.trim();
                      const n = raw ? Number(raw) : NaN;
                      let value = Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
                      if (value !== null && this.modelContextWindow > 0) {
                        value = Math.min(value, this.modelContextWindow);
                      }
                      this.set("context_size", value);
                    }}
                  />
                  <div class="chips">
                    ${CONTEXT_PRESETS.filter((n) => this.modelContextWindow === 0 || n <= this.modelContextWindow).map(
                      (n) => html`<button type="button" @click=${() => this.set("context_size", n)}>${shortNumber(n)}</button>`,
                    )}
                    ${this.modelContextWindow > 0
                      ? html`<button
                          type="button"
                          title="use the model's maximum input window"
                          @click=${() => this.set("context_size", this.modelContextWindow)}
                        >${shortNumber(this.modelContextWindow)} max</button>`
                      : null}
                  </div>
                </div>
                <button
                  type="button"
                  class="reset"
                  title="use provider default"
                  ?disabled=${this.draft.context_size === null}
                  @click=${() => this.set("context_size", null)}
                >×</button>
              </div>
            `}

        <div class="opt limit">
          <span class="label">Max response <ui-help label="max response" text="Generation cap. The provider receives max_tokens or max_completion_tokens as chosen below; unset falls back to the connection value."></ui-help> <span class="state">${this.draft.max_response === null ? "default" : ""}${this.modelMaxOutputTokens > 0 ? ` · model max ${shortNumber(this.modelMaxOutputTokens)}` : ""}</span></span>
          <div class="limits">
            <input
              type="number"
              min="0"
              max=${this.modelMaxOutputTokens > 0 ? this.modelMaxOutputTokens : undefined}
              step="1"
              placeholder="tokens"
              .value=${this.draft.max_response === null ? "" : String(this.draft.max_response)}
              @change=${(e: Event) => {
                const raw = (e.target as HTMLInputElement).value.trim();
                const n = raw ? Number(raw) : NaN;
                let value = Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
                if (value !== null && this.modelMaxOutputTokens > 0) {
                  value = Math.min(value, this.modelMaxOutputTokens);
                }
                this.set("max_response", value);
              }}
            />
            <select
              .value=${this.draft.max_key}
              title="request field"
              @change=${(e: Event) =>
                this.emit({
                  ...this.draft,
                  max_key: (e.target as HTMLSelectElement).value as ChatDraft["max_key"],
                })}
            >
              <option value="max_tokens">max_tokens</option>
              <option value="max_completion_tokens">max_completion_tokens</option>
            </select>
            <div class="chips">
              ${MAX_PRESETS.map(
                (n) => html`<button type="button" @click=${() => this.set("max_response", n)}>${shortNumber(n)}</button>`,
              )}
            </div>
          </div>
          <button
            type="button"
            class="reset"
            title="use provider default"
            ?disabled=${this.draft.max_response === null}
            @click=${() => this.set("max_response", null)}
          >×</button>
        </div>

        <label class="toggle">
          <input
            type="checkbox"
            .checked=${this.draft.stream}
            @change=${(e: Event) => this.setStreaming((e.target as HTMLInputElement).checked)}
          />
          Streaming (SSE)
        </label>
        <span class="hint">
          Stream the reply as it is generated. Turn this off for providers that answer in one piece;
          reasoning ("thinking") can only be shown live while streaming.
        </span>
      </fieldset>
    `;
  }

  render() {
    return html`
      ${this.renderLimits()}

      <fieldset>
        <legend>Sampling</legend>
        ${SAMPLING.map((def) => this.slider(def))}
      </fieldset>

      <fieldset>
        <legend>Penalties</legend>
        ${PENALTIES.map((def) => this.slider(def))}
      </fieldset>

      <fieldset>
        <legend>Reasoning</legend>
        <div class="reasoning">
          <span class="label">Reasoning effort <ui-help label="reasoning effort" text="Provider hint for how much internal reasoning to spend, from none to max."></ui-help></span>
          <select
            .value=${this.draft.reasoning_effort}
            @change=${(e: Event) => this.setReasoningEffort((e.target as HTMLSelectElement).value)}
          >
            <option value="">default</option>
            <option value="none">none</option>
            <option value="minimal">minimal</option>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="xhigh">xhigh</option>
            <option value="max">max</option>
          </select>
        </div>
        <div class="reasoning">
          <span class="label">Min reasoning tokens <ui-help label="min reasoning tokens" text="Lower bound on the provider reasoning token budget, when supported."></ui-help></span>
          <div class="limits">
            <input
              type="number"
              min="0"
              step="1"
              placeholder="unset"
              .value=${this.draft.reasoning_min_tokens === null ? "" : String(this.draft.reasoning_min_tokens)}
              @change=${(e: Event) => {
                const raw = (e.target as HTMLInputElement).value.trim();
                const n = raw ? Number(raw) : NaN;
                this.set("reasoning_min_tokens", Number.isFinite(n) ? Math.max(0, Math.round(n)) : null);
              }}
            />
            <button
              type="button"
              class="reset"
              title="unset"
              ?disabled=${this.draft.reasoning_min_tokens === null}
              @click=${() => this.set("reasoning_min_tokens", null)}
            >×</button>
          </div>
        </div>
        <div class="reasoning">
          <span class="label">Max reasoning tokens <ui-help label="max reasoning tokens" text="Upper bound on the provider reasoning token budget, when supported."></ui-help></span>
          <div class="limits">
            <input
              type="number"
              min="0"
              step="1"
              placeholder="unset"
              .value=${this.draft.reasoning_max_tokens === null ? "" : String(this.draft.reasoning_max_tokens)}
              @change=${(e: Event) => {
                const raw = (e.target as HTMLInputElement).value.trim();
                const n = raw ? Number(raw) : NaN;
                this.set("reasoning_max_tokens", Number.isFinite(n) ? Math.max(0, Math.round(n)) : null);
              }}
            />
            <button
              type="button"
              class="reset"
              title="unset"
              ?disabled=${this.draft.reasoning_max_tokens === null}
              @click=${() => this.set("reasoning_max_tokens", null)}
            >×</button>
          </div>
        </div>
        <label class="toggle">
          <input
            type="checkbox"
            .checked=${this.draft.request_reasoning}
            @change=${(e: Event) => this.setRequestReasoning((e.target as HTMLInputElement).checked)}
          />
          Request reasoning
        </label>
        <span class="hint">Ask the provider to emit reasoning alongside the answer (providers that support it).</span>
      </fieldset>
    `;
  }
}

customElements.define("chat-options-editor", ChatOptionsEditor);
