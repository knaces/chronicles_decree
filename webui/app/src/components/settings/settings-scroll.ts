import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles, formStyles } from "../ui/styles";
import { loadProfile } from "../../state/profile";
import { toast } from "../../state/toast";
import {
  effectiveScroll,
  saveScroll,
  type EffectiveLore,
  type EffectiveScroll,
} from "../../state/scroll";
import { defaultsSource, loadDefaults } from "../../state/defaults";
import { resetSeedFields } from "../../state/seeds";
import type { ScrollSettings } from "../../api/types";
import "../ui/ui-help";
import { errorMessage } from "../../api/errors";

// Settings → Scroll: profile-wide lore and grouping. Budget, rebuild cadence,
// and cache lifecycle are connection-owned; the chat Context inspector is the
// live budget surface (there is no Settings preview).
export class SettingsScroll extends LitElement {
  static properties = {
    _scroll: { state: true },
    _source: { state: true },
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
      .bad {
        color: var(--danger);
      }
    `,
  ];

  declare _scroll: EffectiveScroll;
  declare _source: string;
  declare _error: string;
  declare _saved: string;
  declare _busy: boolean;

  constructor() {
    super();
    this._source = "defaults/configs/scroll.json";
    this._error = "";
    this._saved = "";
    this._busy = false;
    this._scroll = effectiveScroll(undefined);
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(forceProfile = false): Promise<void> {
    try {
      const [defaults, profile] = await Promise.all([
        loadDefaults().catch(() => null),
        loadProfile(forceProfile),
      ]);
      this._source = defaultsSource(defaults, "user.scroll") || "defaults/configs/scroll.json";
      this._scroll = effectiveScroll(profile.config.scroll as ScrollSettings | undefined);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private setLore(patch: Partial<EffectiveLore>): void {
    this._scroll = {
      ...this._scroll,
      lore: { ...this._scroll.lore, ...patch },
    };
  }

  private async save(): Promise<void> {
    this._busy = true;
    this._error = "";
    this._saved = "";
    try {
      await saveScroll(this._scroll);
      this._saved = "saved";
      toast("Scroll settings saved", "success");
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    } finally {
      this._busy = false;
    }
  }

  /** Resets the lore and grouping leaves to the shipped seed values. */
  private async reset(): Promise<void> {
    this._busy = true;
    this._error = "";
    this._saved = "";
    try {
      await resetSeedFields("scroll", ["lore", "turn_grouping", "party_turn_grouping"]);
      await this.load(true);
      this._saved = "lore and grouping reset to shipped";
      toast("Lore and grouping reset to shipped defaults", "success");
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private openConnections(): void {
    this.dispatchEvent(
      new CustomEvent("open-generation-pane", {
        detail: "connections",
        bubbles: true,
        composed: true,
      }),
    );
  }

  private numberField(
    label: string,
    value: number,
    onChange: (value: number) => void,
    hint: string,
    opts: { min?: number; max?: number } = {},
  ) {
    return html`
      <label>${label} <ui-help label=${label} text=${hint}></ui-help>
        <input
          type="number"
          min=${opts.min ?? 0}
          max=${opts.max ?? undefined}
          step="1"
          .value=${String(value)}
          @change=${(e: Event) => {
            const n = Number((e.target as HTMLInputElement).value);
            onChange(Number.isFinite(n) ? n : 0);
          }}
        />
      </label>
    `;
  }

  render() {
    const lore = this._scroll.lore;
    return html`
      <fieldset>
        <legend>Lore budget (profile-wide)</legend>
        <div class="hint">
          Hard requirements are reserved first (INSTRUCT → CT → MRT → LB); the remainder is split
          into history buckets. Lore is starved last and never silently dropped.
        </div>
        <div class="hint">
          Shipped defaults: <code>${this._source}</code>. This profile stores the full value;
          <strong>reset</strong> restores the shipped lore and grouping.
        </div>
        <div class="grid">
          ${this.numberField(
            "Lore token ceiling",
            lore.tokens,
            (value) => this.setLore({ tokens: value }),
            "0 = token side ignored",
          )}
          ${this.numberField(
            "Lore percent of MCW",
            lore.percent,
            (value) => this.setLore({ percent: value }),
            "0 = percent side ignored",
            { min: 0, max: 80 },
          )}
          ${this.numberField(
            "Transient share (%)",
            lore.transient_percent,
            (value) => this.setLore({ transient_percent: value }),
            "soft split of the lore allocation",
            { min: 0, max: 100 },
          )}
          ${this.numberField(
            "Append token cap",
            lore.append_tokens,
            (value) => this.setLore({ append_tokens: value }),
            "0 = token side ignored",
          )}
          ${this.numberField(
            "Append share of ceiling (%)",
            lore.append_percent,
            (value) => this.setLore({ append_percent: value }),
            "living appends between rebuilds",
            { min: 0, max: 100 },
          )}
          <label>Allow overage <ui-help label="allow lore overage" text="Keep regular matched lore past the allocation and charge it to the available-token pool; otherwise trim regular entries. ignore_budget entries are always kept."></ui-help>
            <select
              .value=${lore.allow_overage ? "true" : "false"}
              @change=${(e: Event) =>
                this.setLore({ allow_overage: (e.target as HTMLSelectElement).value === "true" })}
            >
              <option value="false">trim to the ceiling</option>
              <option value="true">keep entries and charge AT</option>
            </select>
            <span class="hint">ignore_budget entries are hard inserts and always kept</span>
          </label>
        </div>
        <div class="hint">
          LB is actual usage, never the allocation: underuse is not charged, and an allowed
          overage reduces AT. ignore_budget entries are pulled first; regular entries use a soft
          static/transient split. Living appends trigger an early rebuild when the append budget
          is exhausted.
        </div>
      </fieldset>

      <fieldset>
        <legend>Grouping (profile-wide)</legend>
        <div class="grid">
          <label>Turn grouping <ui-help label="turn grouping" text="full round groups one user prompt with all replies; party rows group consecutive user/party rows and keep main replies separate."></ui-help>
            <select
              .value=${this._scroll.turn_grouping}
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
              .value=${this._scroll.party_turn_grouping}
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
        </div>
      </fieldset>

      <div class="hint">
        Budget, rebuild cadence, and cache lifecycle are per connection:
        <strong>Generation → Connections → Scroll</strong>.
      </div>

      <div class="actions">
        <button ?disabled=${this._busy} @click=${this.openConnections}>open connections</button>
        <button ?disabled=${this._busy} @click=${this.save}>save</button>
        <button ?disabled=${this._busy} @click=${this.reset}>reset lore &amp; grouping</button>
        ${this._saved ? html`<span class="hint">${this._saved}</span>` : null}
        ${this._error ? html`<span class="bad">${this._error}</span>` : null}
      </div>
    `;
  }
}

customElements.define("settings-scroll", SettingsScroll);
