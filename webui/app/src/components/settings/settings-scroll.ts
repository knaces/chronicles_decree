import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles, formStyles } from "../ui/styles";
import { loadProfile } from "../../state/profile";
import { toast } from "../../state/toast";
import { store } from "../../state/store";
import { formatTokens } from "../../state/context";
import { api } from "../../api/client";
import {
  DEFAULT_MCW,
  autoRebuildTurns,
  compressionKeep,
  effectiveScroll,
  saveScroll,
  type EffectiveScroll,
} from "../../state/scroll";
import type { BudgetReport, BudgetShares, ScrollSettings } from "../../api/types";
import { defaultsSource, loadDefaults } from "../../state/defaults";
import { resetSeedFields } from "../../state/seeds";
import "../chat/budget-bar";
import "../ui/ui-help";
import { errorMessage } from "../../api/errors";

type Mode = "simple" | "advanced";

// Settings → Scroll: the single place that writes user.config.scroll.
// Simple = the shipped formula with a Traditional preset; Advanced exposes
// every knob. The preview is planned by the server so the UI cannot drift.
export class SettingsScroll extends LitElement {
  static properties = {
    _scroll: { state: true },
    _source: { state: true },
    _previewMcw: { state: true },
    _preview: { state: true },
    _error: { state: true },
    _saved: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    formStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 860px;
      }
      fieldset {
        display: grid;
        gap: var(--space-2);
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: var(--space-2);
      }

      .priority {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .priority b {
        color: var(--text);
      }
      .live {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
      }
      .ok {
        color: var(--success, #34d399);
      }
      .bad {
        color: var(--danger);
      }
    `,
  ];

  declare _scroll: EffectiveScroll;
  declare _source: string;
  declare _previewMcw: string;
  declare _preview: BudgetReport | null;
  declare _error: string;
  declare _saved: string;
  declare _busy: boolean;

  private previewTimer?: ReturnType<typeof setTimeout>;
  private previewSeq = 0;
  private _cleared: string[] = [];

  constructor() {
    super();
    this._source = "defaults/configs/scroll.json";
    this._previewMcw = String(DEFAULT_MCW);
    this._preview = null;
    this._error = "";
    this._saved = "";
    this._busy = false;
    this._scroll = effectiveScroll(undefined);
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
    this.previewSeq++;
  }

  /** Plans the draft budget on the server (debounced while editing). */
  private schedulePreview(): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => {
      this.previewTimer = undefined;
      void this.refreshPreview();
    }, 120);
  }

  private async refreshPreview(): Promise<void> {
    const seq = ++this.previewSeq;
    try {
      const report = await api.scroll.preview({
        mcw: Number(this._previewMcw) || DEFAULT_MCW,
        budget: this._scroll.budget,
      });
      if (seq !== this.previewSeq) return;
      this._preview = report;
    } catch {
      if (seq === this.previewSeq) this._preview = null;
    }
  }

  private async load(forceProfile = false): Promise<void> {
    try {
      const [defaults, profile] = await Promise.all([
        loadDefaults().catch(() => null),
        loadProfile(forceProfile),
      ]);
      this._source = defaultsSource(defaults, "user.scroll") || "defaults/configs/scroll.json";
      this._scroll = effectiveScroll(profile.config.scroll as ScrollSettings | undefined);
      this._cleared = [];
      void this.refreshPreview();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private setBudget(patch: Partial<EffectiveScroll["budget"]>): void {
    this._scroll = {
      ...this._scroll,
      budget: { ...this._scroll.budget, ...patch },
    };
    this.schedulePreview();
  }

  private setPreviewMcw(value: number): void {
    this._previewMcw = String(value);
    this.schedulePreview();
  }

  private setShare(key: keyof BudgetShares, percent: number | null): void {
    const shares = { ...this._scroll.budget.shares };
    if (percent === null) {
      delete shares[key];
      const path = `budget.shares.${key}`;
      if (!this._cleared.includes(path)) this._cleared = [...this._cleared, path];
    } else {
      shares[key] = Math.min(1, Math.max(0, percent / 100));
      this._cleared = this._cleared.filter((path) => path !== `budget.shares.${key}`);
    }
    this.setBudget({ shares });
  }

  private async save(): Promise<void> {
    this._busy = true;
    this._error = "";
    this._saved = "";
    try {
      // The profile stores the full Scroll object. Only leaves the editor
      // removed need a dotted clear because merge keeps absent keys.
      await saveScroll(this._scroll, this._cleared);
      this._cleared = [];
      this._saved = "saved";
      toast("Scroll settings saved", "success");
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    } finally {
      this._busy = false;
    }
  }

  /** Resets the budget subtree to the shipped seed values. */
  private async resetBudget(): Promise<void> {
    this._busy = true;
    this._error = "";
    this._saved = "";
    try {
      await resetSeedFields("scroll", ["budget"]);
      await this.load(true);
      this._saved = "budget reset to shipped";
      toast("Budget reset to shipped defaults", "success");
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private numberField(
    label: string,
    value: number,
    onChange: (value: number) => void,
    hint?: string,
    opts: { min?: number; max?: number; step?: number } = {},
  ) {
    return html`
      <label>${label}${hint ? html` <ui-help label=${label} text=${hint}></ui-help>` : null}
        <input
          type="number"
          min=${opts.min ?? 0}
          max=${opts.max ?? undefined}
          step=${opts.step ?? 1}
          .value=${String(value)}
          @change=${(e: Event) => {
            const n = Number((e.target as HTMLInputElement).value);
            onChange(Number.isFinite(n) ? n : 0);
          }}
        />
      </label>
    `;
  }

  private percentShareField(key: keyof BudgetShares, label: string) {
    const value = this._scroll.budget.shares[key];
    return html`
      <label>${label} <ui-help label=${label} text="Share of the allocation; blank uses the formula, 0 turns the section off."></ui-help>
        <input
          type="number"
          min="0"
          max="100"
          step="1"
          placeholder="formula"
          .value=${value === undefined ? "" : String(Math.round(value * 100))}
          @change=${(e: Event) => {
            const raw = (e.target as HTMLInputElement).value.trim();
            this.setShare(key, raw === "" ? null : Number(raw));
          }}
        />
      </label>
    `;
  }

  render() {
    const budget = this._scroll.budget;
    const mode: Mode = budget.mode;
    const traditional = mode === "simple" && budget.preset === "traditional";
    const previewMcw = Number(this._previewMcw) || DEFAULT_MCW;
    const report = this._preview;
    const live = store.context?.budget ?? null;
    const rbt = budget.rebuild_turns > 0 ? budget.rebuild_turns : autoRebuildTurns(previewMcw);
    return html`
      <fieldset>
        <legend>Scroll budget</legend>
        <div class="hint">
          Hard requirements are reserved first (INSTRUCT → CT → MRT → LB); the remainder is
          split into append headroom (R), verbatim (V), compression (C), and summary (S).
          Lore is starved last and never silently dropped.
        </div>
        <div class="hint">
          Shipped defaults: <code>${this._source}</code>. This profile stores the full value;
          <strong>reset budget</strong> restores the shipped budget block.
        </div>
        <div class="grid">
          <label>Mode <ui-help label="budget mode" text="Simple uses the preset formula; Advanced exposes per-section shares and hard-block reserves."></ui-help>
            <select .value=${mode} @change=${(e: Event) => this.setBudget({ mode: (e.target as HTMLSelectElement).value as Mode })}>
              <option value="simple">Simple</option>
              <option value="advanced">Advanced</option>
            </select>
          </label>
          ${mode === "simple"
            ? html`
                <label>Preset <ui-help label="budget preset" text="Balanced compresses older turns; Traditional keeps verbatim history only."></ui-help>
                  <select
                    .value=${budget.preset}
                    @change=${(e: Event) =>
                      this.setBudget({ preset: (e.target as HTMLSelectElement).value as "balanced" | "traditional" })}
                  >
                    <option value="balanced">Balanced</option>
                    <option value="traditional">Traditional (verbatim only)</option>
                  </select>
                </label>
              `
            : null}
          <label>Compression <ui-help label="compression level" text="Keep rate for older turns, and the switch shared by the browser and server compressors. Traditional disables it."></ui-help>
            <select
              .value=${budget.compression}
              ?disabled=${traditional}
              @change=${(e: Event) =>
                this.setBudget({ compression: (e.target as HTMLSelectElement).value as EffectiveScroll["budget"]["compression"] })}
            >
              <option value="high">High (keeps 50%)</option>
              <option value="middle">Middle (keeps 65%)</option>
              <option value="low">Low (keeps 80%)</option>
              <option value="off">Off</option>
            </select>
            <span class="hint">${traditional ? "disabled by Traditional" : `keep ${Math.round(compressionKeep(budget.compression) * 100)}%`}</span>
          </label>
          ${this.numberField(
            "Rebuild turns",
            budget.rebuild_turns,
            (value) => this.setBudget({ rebuild_turns: value }),
            `0 = auto (${rbt} at ${formatTokens(previewMcw)})`,
            { min: 0, max: 256 },
          )}
        </div>
        <div class="priority">
          <span>priority</span>
          <b>INSTRUCT</b><span>→</span><b>CT</b><span>→</span><b>MRT</b><span>→</span><b>LB</b><span>→</span><b>AT</b>
        </div>
      </fieldset>

      <fieldset>
        <legend>History allocation</legend>
        <div class="grid">
          ${this.numberField(
            "Current turn tokens",
            budget.current_turn_tokens,
            (value) => this.setBudget({ current_turn_tokens: value }),
            "0 = use the percent",
          )}
          ${this.numberField(
            "Current turn percent",
            budget.current_turn_percent,
            (value) => this.setBudget({ current_turn_percent: value }),
            "clamped 512..4000",
            { min: 0, max: 100 },
          )}
          ${this.numberField(
            "Recent rounds (MRT)",
            budget.recent_rounds,
            (value) => this.setBudget({ recent_rounds: value }),
            "uncapped; always kept verbatim",
          )}
        </div>
        <div class="hint">
          The most recent rounds plus the current turn are volatile prompt text. They are never
          trimmed by the allocator, only by the final provider hard limit.
        </div>
      </fieldset>

      <fieldset>
        <legend>Lore (LB)</legend>
        <div class="grid">
          ${this.numberField(
            "Lore token ceiling",
            budget.lore_tokens,
            (value) => this.setBudget({ lore_tokens: value }),
            "0 = token side ignored",
          )}
          ${this.numberField(
            "Lore percent of MCW",
            budget.lore_percent,
            (value) => this.setBudget({ lore_percent: value }),
            "0 = percent side ignored",
            { min: 0, max: 80 },
          )}
          ${this.numberField(
            "Transient share (%)",
            budget.lore_transient_percent,
            (value) => this.setBudget({ lore_transient_percent: value }),
            "soft split of the lore allocation",
            { min: 0, max: 100 },
          )}
          ${this.numberField(
            "Append token cap",
            budget.lore_append_tokens,
            (value) => this.setBudget({ lore_append_tokens: value }),
            "0 = token side ignored",
          )}
          ${this.numberField(
            "Append share of ceiling (%)",
            budget.lore_append_percent,
            (value) => this.setBudget({ lore_append_percent: value }),
            "living appends between rebuilds",
            { min: 0, max: 100 },
          )}
          <label>Allow overage <ui-help label="allow lore overage" text="Keep regular matched lore past the allocation and charge it to the available-token pool; otherwise trim regular entries. ignore_budget entries are always kept."></ui-help>
            <select
              .value=${budget.allow_lore_overage ? "true" : "false"}
              @change=${(e: Event) => this.setBudget({ allow_lore_overage: (e.target as HTMLSelectElement).value === "true" })}
            >
              <option value="false">trim to the ceiling</option>
              <option value="true">keep entries and charge AT</option>
            </select>
            <span class="hint">ignore_budget entries are hard inserts and always kept</span>
          </label>
        </div>
        <div class="hint">
          LB is actual usage, never the allocation: underuse is not charged, and an allowed overage
          reduces AT. At ${formatTokens(previewMcw)} the allocation is ${formatTokens(report?.lore_budget ?? 0)}.
          ignore_budget entries are pulled first; regular entries use a soft static/transient split.
          Living appends trigger an early rebuild when the append budget is exhausted.
        </div>
      </fieldset>

      ${mode === "advanced"
        ? html`
            <fieldset>
              <legend>Advanced shares</legend>
              <div class="grid">
                ${this.numberField(
                  "Ramp min (MCW)",
                  budget.ramp_min,
                  (value) => this.setBudget({ ramp_min: value }),
                  "scale 0 below this",
                )}
                ${this.numberField(
                  "Ramp max (MCW)",
                  budget.ramp_max,
                  (value) => this.setBudget({ ramp_max: value }),
                  "scale 1 at or above",
                )}
                ${this.percentShareField("reserved", "Reserved (R) %")}
                ${this.percentShareField("verbatim", "Verbatim (V) %")}
                ${this.percentShareField("compression", "Compression (C) %")}
                <label>Summary (S)
                  <select
                    .value=${budget.shares.summary === undefined
                      ? ""
                      : budget.shares.summary > 0
                        ? "on"
                        : "off"}
                    @change=${(e: Event) => {
                      const value = (e.target as HTMLSelectElement).value;
                      this.setShare("summary", value === "" ? null : value === "on" ? 100 : 0);
                    }}
                  >
                    <option value="">formula (on)</option>
                    <option value="on">on</option>
                    <option value="off">off</option>
                  </select>
                  <span class="hint">summary fills the remainder</span>
                </label>
              </div>
              <div class="hint">
                Shares are applied to AT, not MCW. Summary is the remainder; an explicit 0 disables
                the bucket. R + V + C must not exceed 100%.
              </div>
            </fieldset>
          `
        : null}

      <fieldset>
        <legend>Preview</legend>
        <div class="grid">
          ${this.numberField(
            "Sample max context window",
            previewMcw,
            (value) => this.setPreviewMcw(value),
            "per-chat override wins over the connection",
          )}
        </div>
        <budget-bar .budget=${report}></budget-bar>
        <div class="hint">
          The preview leaves per-chat hard blocks at zero. The live bar below uses the open chat's
          actual payload when available.
        </div>
        ${live
          ? html`
              <div class="live">
                <div class="hint">Live chat budget (authoritative)</div>
                <budget-bar .budget=${live}></budget-bar>
              </div>
            `
          : html`<div class="hint">No open chat; open one to see the live budget.</div>`}
      </fieldset>

      <fieldset>
        <legend>Grouping and cache</legend>
        <div class="grid">
          <label>Turn grouping <ui-help label="turn grouping" text="full round groups one user prompt with all replies; party rows group consecutive user/party rows and keep main replies separate."></ui-help>
            <select
              .value=${this._scroll.turn_grouping ?? "full_round"}
              @change=${(e: Event) =>
                (this._scroll = {
                  ...this._scroll,
                  turn_grouping: (e.target as HTMLSelectElement).value as "full_round" | "party_rows",
                })}
            >
              <option value="full_round">full round</option>
              <option value="party_rows">party rows</option>
            </select>
          </label>
          <label>Party turn grouping <ui-help label="party turn grouping" text="Logical grouping used for party payloads; party rows is the default."></ui-help>
            <select
              .value=${this._scroll.party_turn_grouping ?? "party_rows"}
              @change=${(e: Event) =>
                (this._scroll = {
                  ...this._scroll,
                  party_turn_grouping: (e.target as HTMLSelectElement).value as "full_round" | "party_rows",
                })}
            >
              <option value="full_round">full round</option>
              <option value="party_rows">party rows</option>
            </select>
          </label>
          ${this.numberField(
            "Idle TTL (seconds)",
            this._scroll.cache.ttl_secs ?? 86400,
            (value) => (this._scroll = { ...this._scroll, cache: { ...this._scroll.cache, ttl_secs: value } }),
            "Cache entries idle longer than this are treated as stale and rebuilt.",
          )}
          ${this.numberField(
            "Death TTL (seconds)",
            this._scroll.cache.death_secs ?? 604800,
            (value) => (this._scroll = { ...this._scroll, cache: { ...this._scroll.cache, death_secs: value } }),
            "Cache entries unused longer than this are discarded entirely.",
          )}
          <label>Prompt cache key <ui-help label="prompt cache key" text="Send a stable per-chat cache key when the provider supports it (auto follows connection capability)."></ui-help>
            <select
              .value=${this._scroll.cache.prompt_cache_key ?? "auto"}
              @change=${(e: Event) =>
                (this._scroll = {
                  ...this._scroll,
                  cache: {
                    ...this._scroll.cache,
                    prompt_cache_key: (e.target as HTMLSelectElement).value as "auto" | "on" | "off",
                  },
                })}
            >
              <option value="auto">auto</option>
              <option value="on">on</option>
              <option value="off">off</option>
            </select>
          </label>
          <label>Previous response id <ui-help label="previous response id" text="Continue from the provider previous response id when supported (auto follows connection capability)."></ui-help>
            <select
              .value=${this._scroll.cache.previous_response_id ?? "auto"}
              @change=${(e: Event) =>
                (this._scroll = {
                  ...this._scroll,
                  cache: {
                    ...this._scroll.cache,
                    previous_response_id: (e.target as HTMLSelectElement).value as "auto" | "on" | "off",
                  },
                })}
            >
              <option value="auto">auto</option>
              <option value="on">on</option>
              <option value="off">off</option>
            </select>
          </label>
        </div>
        <div class="hint">
          One cache per chat + connection identity (base URL, secret account, model). Closed chats
          rebuild on re-entry; idle and hard TTLs bound the local cache.
        </div>
      </fieldset>

      <div class="actions">
        <button ?disabled=${this._busy} @click=${this.save}>save</button>
        <button ?disabled=${this._busy} @click=${this.resetBudget}>reset budget</button>
        ${this._saved ? html`<span class="hint">${this._saved}</span>` : null}
        ${this._error ? html`<span class="bad">${this._error}</span>` : null}
      </div>
    `;
  }
}

customElements.define("settings-scroll", SettingsScroll);
