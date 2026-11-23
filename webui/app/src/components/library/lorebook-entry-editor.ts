import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import "../ui/ui-multiselect";
import "../ui/ui-help";
import "../ui/token-count";
import type {
  LorebookBM25,
  LorebookMatch,
  LorebookScope,
  LorebookScoreMatch,
  LorebookSpec,
  LorebookVector,
} from "../../api/types";
import { lorebookMatch, lorebookTriggerSummary } from "../../state/lorebook-summary";
import { errorMessage } from "../../api/errors";

/** Applies a matcher patch and rewrites the canonical nested shape. */
function withMatch(spec: LorebookSpec, patch: Partial<LorebookMatch>): LorebookSpec {
  const next: LorebookSpec = { ...spec, match: { ...lorebookMatch(spec), ...patch } };
  delete next.match_turns;
  delete next.match_token_window;
  delete next.keyword;
  delete next.score_match;
  return next;
}

/** Canonical score block: nested BM25 knobs, flat fields dropped. */
function canonicalScore(score: LorebookScoreMatch): LorebookScoreMatch {
  const next: LorebookScoreMatch = {
    ...score,
    BM25: {
      k: score.BM25?.k ?? score.k,
      b: score.BM25?.b ?? score.b,
      tk: score.BM25?.tk ?? score.tk,
    },
  };
  delete next.k;
  delete next.b;
  delete next.tk;
  return next;
}

function blankSpec(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    match: { keyword: { list: [], fuzzy: true }, score_match: { enabled: true } },
    scope: { chat: true, active_party: true },
  };
}

/** Turn-cadence control state: 0/absent = off, 1 = every turn, N = cadence. */
type CadenceMode = "off" | "every" | "custom";

function cadenceMode(spec: LorebookSpec): CadenceMode {
  const count = spec.on_turn_count ?? 0;
  if (count <= 0) return "off";
  return count === 1 ? "every" : "custom";
}

// Shared editor for one lorebook entry. Used by the chat lorebook screen,
// the universe Lorebook tab, and the character Content sheet.
//
// Layout follows the trigger engine, not the raw schema: status row first
// (enabled/transient/ignore budget), then the entry text, then the three
// trigger methods in priority order (turn cadence -> keyword/BM25 ->
// probability). Placement/scope and vector retrieval are secondary.
//
// Emits:
// - spec-change (LorebookSpec): the whole entry spec after every edit
// - name-change (string): the entry name on blur/enter
// - save ({name, spec}): only when showActions is true
// - remove: only when showActions is true
export class LorebookEntryEditor extends LitElement {
  static properties = {
    spec: { type: Object },
    name: { type: String },
    entryKey: { type: String },
    nameEditable: { type: Boolean },
    hideName: { type: Boolean },
    hideHead: { type: Boolean },
    textLabel: { type: String },
    showActions: { type: Boolean },
    triggersCollapsed: { type: Boolean },
    busy: { type: Boolean },
    _draft: { state: true },
    _nameDraft: { state: true },
    _compressing: { state: true },
    _preview: { state: true },
    _compressError: { state: true },
    _compressRate: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: block;
      }
      .editor {
        display: grid;
        gap: 10px;
        align-content: start;
        min-width: 0;
      }
      .entry-head {
        display: flex;
        align-items: flex-end;
        gap: var(--space-2);
        flex-wrap: wrap;
      }
      .entry-name {
        flex: 1 1 220px;
        max-width: 420px;
      }
      .entry-head .badge {
        margin-bottom: 5px;
      }
      .primary-checks {
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: rgba(255, 255, 255, 0.015);
      }
      .primary-checks .check-row:first-child {
        font-weight: 600;
        color: var(--text);
      }
      .entry-text textarea {
        min-height: 7em;
      }
      .entry-text .token-row {
        display: flex;
        justify-content: flex-end;
        margin-top: 1px;
      }
      .trigger-head {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
        flex-wrap: wrap;
        margin-top: 2px;
      }
      .trigger-title {
        font-size: var(--font-label);
        font-weight: 600;
      }
      .trigger-note {
        display: block;
      }
      summary.section-head {
        cursor: pointer;
        list-style-position: inside;
      }
      summary.section-head .section-title {
        display: inline;
      }
      details[open] > summary.section-head {
        border-bottom: 1px solid var(--border);
      }
    `,
  ];

  declare spec: LorebookSpec | null;
  declare name: string;
  declare entryKey: string;
  declare nameEditable: boolean;
  declare hideName: boolean;
  declare hideHead: boolean;
  declare textLabel: string;
  declare showActions: boolean;
  declare triggersCollapsed: boolean;
  declare busy: boolean;
  declare _draft: LorebookSpec;
  declare _nameDraft: string;
  declare _compressing: boolean;
  declare _preview: string;
  declare _compressError: string;
  declare _compressRate: number;

  constructor() {
    super();
    this.spec = null;
    this.name = "";
    this.entryKey = "";
    this.nameEditable = false;
    this.hideName = false;
    this.hideHead = false;
    this.textLabel = "description";
    this.showActions = false;
    this.triggersCollapsed = false;
    this.busy = false;
    this._draft = blankSpec();
    this._nameDraft = "";
    this._compressing = false;
    this._preview = "";
    this._compressError = "";
    this._compressRate = 0.65;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    // Load a fresh draft when the parent switches to a different entry
    // (or opens a new one). In-place spec changes keep the draft so
    // typing is never overwritten mid-edit.
    if (changed.has("entryKey")) {
      this._draft = this.spec ? { ...this.spec } : blankSpec();
      this._nameDraft = this.name;
    }
  }

  private emitSpec(): void {
    this.dispatchEvent(new CustomEvent<LorebookSpec>("spec-change", {
      detail: this._draft, bubbles: true, composed: true,
    }));
  }

  private setSpec(patch: Partial<LorebookSpec>): void {
    this._draft = { ...this._draft, ...patch };
    this.emitSpec();
  }

  private setMatch(patch: Partial<LorebookMatch>): void {
    this._draft = withMatch(this._draft, patch);
    this.emitSpec();
  }

  private setScope(patch: Partial<LorebookScope>): void {
    this._draft = { ...this._draft, scope: { ...this._draft.scope, ...patch } };
    this.emitSpec();
  }

  private setKeyword(patch: Partial<NonNullable<LorebookMatch["keyword"]>>): void {
    const match = lorebookMatch(this._draft);
    this.setMatch({ keyword: { list: [], fuzzy: true, ...match.keyword, ...patch } });
  }

  private setScore(patch: Partial<LorebookScoreMatch>): void {
    const match = lorebookMatch(this._draft);
    this.setMatch({ score_match: { enabled: true, ...match.score_match, ...patch } });
  }

  private setBM25(patch: Partial<LorebookBM25>): void {
    const score = lorebookMatch(this._draft).score_match ?? {};
    const next = canonicalScore({ ...score, BM25: { ...score.BM25, ...patch } });
    this.setMatch({ score_match: next });
  }

  private setVector(patch: Partial<LorebookVector>): void {
    const score = lorebookMatch(this._draft).score_match ?? {};
    const next = canonicalScore({ ...score, vector: { ...score.vector, ...patch } });
    this.setMatch({ score_match: next });
  }

  /** Cadence select: off / every turn / every N, preserving a custom N. */
  private setCadence(e: Event): void {
    const mode = (e.target as HTMLSelectElement).value as CadenceMode;
    const current = this._draft.on_turn_count ?? 0;
    const next = mode === "off" ? 0 : mode === "every" ? 1 : current > 1 ? current : 2;
    this.setSpec({ on_turn_count: next });
  }

  private number(e: Event): number | undefined {
    const raw = (e.target as HTMLInputElement).value.trim();
    if (!raw) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  }

  // Names are committed on blur/enter, not per keystroke: renaming an
  // existing entry should not thrash the parent's keyed state.
  private inputName(e: Event): void {
    this._nameDraft = (e.target as HTMLInputElement).value;
  }

  private commitName(e: Event): void {
    this.inputName(e);
    this.dispatchEvent(new CustomEvent<string>("name-change", {
      detail: this._nameDraft, bubbles: true, composed: true,
    }));
  }

  private async previewCompression(): Promise<void> {
    const text = (this._draft.description ?? "").trim();
    if (!text) {
      this._compressError = "description is empty";
      return;
    }
    this._compressing = true;
    this._compressError = "";
    try {
      const res = await api.lorebooks.previewCompress(text, this._compressRate);
      this._preview = res.compressed;
    } catch (err) {
      this._compressError = errorMessage(err);
    } finally {
      this._compressing = false;
    }
  }

  private acceptCompression(): void {
    if (!this._preview) return;
    this.setSpec({
      compressed: this._preview,
      compressed_at: Math.floor(Date.now() / 1000),
      compressed_model: "preview",
    });
    this._preview = "";
  }

  private discardCompression(): void {
    this._preview = "";
  }

  private clearCompression(): void {
    this.setSpec({ compressed: "", compressed_at: 0, compressed_model: "" });
    this._preview = "";
  }

  private save(): void {
    this.dispatchEvent(new CustomEvent("save", {
      detail: { name: this._nameDraft.trim(), spec: this._draft },
      bubbles: true,
      composed: true,
    }));
  }

  private removeEntry(): void {
    this.dispatchEvent(new CustomEvent("remove", { bubbles: true, composed: true }));
  }

  render() {
    const spec = this._draft;
    const scope = spec.scope ?? {};
    const match = lorebookMatch(spec);
    const keyword = match.keyword ?? { list: [] as string[] };
    const score = match.score_match ?? {};
    const bm25 = score.BM25 ?? { k: score.k, b: score.b, tk: score.tk };
    const vector = score.vector ?? {};
    const cadence = cadenceMode(spec);
    const summary = lorebookTriggerSummary(spec);
    const enabled = spec.enabled !== false;
    return html`
      <div class="editor">
        ${this.hideHead
          ? null
          : html`<div class="entry-head">
          ${this.hideName
            ? null
            : html`<label class="field entry-name">
                <span>name <ui-help
                  label="entry name"
                  text="Entry name used in the lorebook list and references. Renaming keeps the entry's anchor id."
                ></ui-help></span>
                <input
                  .value=${this._nameDraft}
                  ?disabled=${!this.nameEditable || this.busy}
                  @input=${this.inputName}
                  @change=${this.commitName}
                />
              </label>`}
          <span class="spacer"></span>
          <span class="badge ${enabled ? "accent" : "danger"}" title="Configured trigger methods, in engine priority order">
            ${enabled ? summary.join(" · ") : "disabled"}
          </span>
          ${spec.transient ? html`<span class="badge">transient</span>` : null}
        </div>`}

        <div class="check-grid primary-checks">
          <label class="check-row">
            <input type="checkbox" .checked=${spec.transient === true}
              @change=${(e: Event) => this.setSpec({ transient: (e.target as HTMLInputElement).checked })} />
            transient <ui-help
              label="transient"
              text="Re-rolled and rendered every pull in the late transient block instead of being baked into the cached prefix. Use it for state that should track the moment."
            ></ui-help>
          </label>
          <label class="check-row">
            <input type="checkbox" .checked=${spec.ignore_budget === true}
              @change=${(e: Event) => this.setSpec({ ignore_budget: (e.target as HTMLInputElement).checked })} />
            ignore budget <ui-help
              label="ignore budget"
              text="Hard insert: always keep this reference when it matches, even over the lore allocation. Reserve it for references that must never be dropped."
            ></ui-help>
          </label>
        </div>
        <span class="hint">The switch on the entry row enables or disables it; the trigger methods below decide when it fires. No method configured means always on. <ui-help
          label="entry switch"
          text="The entry-row switch is the absolute gate: a disabled entry never triggers, whatever its turn, keyword or probability methods say."
        ></ui-help></span>

        <label class="field entry-text">
          ${this.textLabel
            ? html`<span>${this.textLabel} <ui-help
                label=${this.textLabel}
                text="Content inserted into the prompt when this entry triggers. Keep it focused; long text competes with history for budget."
              ></ui-help></span>`
            : null}
          <textarea aria-label=${this.textLabel || "content"} .value=${spec.description}
            @input=${(e: Event) => this.setSpec({ description: (e.target as HTMLTextAreaElement).value })}></textarea>
          <span class="token-row"><token-count
            .text=${spec.description}
            label=${this.textLabel || "entry text"}
          ></token-count></span>
        </label>

        <details class="section">
          <summary class="section-head">
            <span class="section-title">compressed rendering</span>
            ${spec.compressed ? html`<span class="badge accent">active</span>` : null}
          </summary>
          <div class="hint">
            Optional shorter text used in prompts. Trigger matching still uses the original description.
            Preview, then accept or discard; nothing is saved until you accept.
          </div>
          <label class="field">
            <span>compressed text <ui-help
              label="compressed text"
              text="Shorter variant used in the prompt; trigger matching always uses the original description."
            ></ui-help> <token-count .text=${spec.compressed ?? ""} label="compressed text"></token-count></span>
            <textarea .value=${spec.compressed ?? ""}
              @input=${(e: Event) => this.setSpec({ compressed: (e.target as HTMLTextAreaElement).value })}></textarea>
          </label>
          <div class="row-actions">
            <label class="field inline">rate <ui-help
              label="compression rate"
              text="Fraction of the original tokens kept by the compressor. Higher values keep more text."
            ></ui-help>
              <input type="number" min="0.1" max="0.9" step="0.05"
                .value=${String(this._compressRate)}
                @change=${(e: Event) => (this._compressRate = Number((e.target as HTMLInputElement).value) || 0.65)} />
            </label>
            <button type="button" ?disabled=${this._compressing} @click=${() => void this.previewCompression()}>
              ${this._compressing ? "compressing." : "compress preview"}
            </button>
            <button type="button" ?disabled=${!this._preview} @click=${this.acceptCompression}>use preview</button>
            <button type="button" ?disabled=${!this._preview} @click=${this.discardCompression}>discard</button>
            <button type="button" ?disabled=${!spec.compressed} @click=${this.clearCompression}>clear compression</button>
          </div>
          ${this._preview
            ? html`<div class="group">
                <div class="group-head"><span class="group-title">preview (not saved)</span></div>
                <div class="plain">${this._preview}</div>
              </div>`
            : null}
          ${this._compressError ? html`<div class="error">${this._compressError}</div>` : null}
        </details>

        <details class="section" ?open=${!this.triggersCollapsed}>
          <summary class="section-head">
            <span class="section-title">triggers</span>
            <span class="hint">${enabled ? summary.join(" · ") : "disabled"}</span>
          </summary>
          <div class="section-body">
        <div class="trigger-head">
          <span class="trigger-title">trigger methods</span>
          <span class="hint">checked in priority order; the first one that matches fires</span>
        </div>

        <section class="group">
          <div class="group-head">
            <span class="group-index">1</span>
            <span class="group-title">turn cadence</span>
            <span class="hint">fires from the turn count alone</span>
          </div>
          <div class="grid-2">
            <label class="field">cadence <ui-help
              label="turn cadence"
              text="Turn-count trigger: off, every turn, or every N turns. Every turn is the explicit always-on form."
            ></ui-help>
              <select .value=${cadence} @change=${this.setCadence}>
                <option value="off">off</option>
                <option value="every">every turn</option>
                <option value="custom">every N turns</option>
              </select>
            </label>
            ${cadence === "custom"
              ? html`<label class="field">N (every N turns) <ui-help
                  label="turn interval"
                  text="Number of turns between firings (minimum 2)."
                ></ui-help>
                  <input type="number" min="2" .value=${String(spec.on_turn_count ?? 2)}
                    @change=${(e: Event) => this.setSpec({ on_turn_count: this.number(e) })} />
                </label>`
              : null}
          </div>
          <span class="hint">off = no turn trigger (stored as 0). every turn is the explicit form of the always-on default.</span>
        </section>

        <section class="group">
          <div class="group-head">
            <span class="group-index">2</span>
            <span class="group-title">keyword search</span>
            <span class="hint">scans the scoped window for these terms</span>
          </div>
          <label class="field">keywords <ui-help
            label="keywords"
            text="Terms scanned in the scoped window. Matching is case-insensitive; fuzzy matching also accepts close forms."
          ></ui-help>
            <ui-multiselect
              .values=${keyword.list ?? []}
              placeholder="add a keyword…"
              @change=${(e: CustomEvent<string[]>) =>
                this.setKeyword({ list: e.detail })}
            ></ui-multiselect>
          </label>
          <div class="check-grid">
            <label class="check-row">
              <input type="checkbox" .checked=${keyword.fuzzy !== false}
                @change=${(e: Event) => this.setKeyword({ fuzzy: (e.target as HTMLInputElement).checked })} />
              fuzzy keywords <ui-help
                label="fuzzy keywords"
                text="Accept near matches (plurals, partial words) in addition to exact tokens."
              ></ui-help>
            </label>
          </div>
          <div class="grid-3">
            <label class="field">match turns <ui-help
              label="match turns"
              text="Recent turns the keyword scan reads (0 = the whole scoped history)."
            ></ui-help>
              <input type="number" min="0" .value=${String(match.match_turns ?? 4)}
                @change=${(e: Event) => this.setMatch({ match_turns: this.number(e) })} />
            </label>
            <label class="field">token window <ui-help
              label="token window"
              text="Token cap for the scanned history (0 = no cap)."
            ></ui-help>
              <input type="number" min="0" .value=${String(match.match_token_window ?? 2000)}
                @change=${(e: Event) => this.setMatch({ match_token_window: this.number(e) })} />
            </label>
            <label class="field">cooldown (turns) <ui-help
              label="cooldown"
              text="Turns that must pass after a firing before this entry may fire again (0 = no cooldown)."
            ></ui-help>
              <input type="number" min="0" .value=${String(spec.match_cooldown ?? 0)}
                @change=${(e: Event) => this.setSpec({ match_cooldown: this.number(e) })} />
            </label>
          </div>
          <span class="hint">The window and cooldown are shared by keyword and score matching.</span>
        </section>

        <section class="group">
          <div class="group-head">
            <label class="check-row">
              <input type="checkbox" .checked=${score.enabled !== false}
                @change=${(e: Event) => this.setScore({ enabled: (e.target as HTMLInputElement).checked })} />
              enabled
            </label>
            <span class="group-index">3</span>
            <span class="group-title">score match</span>
            <span class="hint">BM25 plus (reserved) vector retrieval, fused through RRF</span>
          </div>
          <div class="subgroup">
            <div class="group-head">
              <span class="trigger-title">BM25</span>
            </div>
            <div class="grid-3">
              <label class="field">k <ui-help
                label="BM25 k"
                text="BM25 term-frequency saturation (k1). 1.2 is the usual default."
              ></ui-help>
                <input type="number" step="0.1" .value=${String(bm25.k ?? 1.2)}
                  @change=${(e: Event) => this.setBM25({ k: this.number(e) })} />
              </label>
              <label class="field">b <ui-help
                label="BM25 b"
                text="BM25 length normalization. 0.4 keeps long entries from being penalized too hard."
              ></ui-help>
                <input type="number" step="0.1" .value=${String(bm25.b ?? 0.4)}
                  @change=${(e: Event) => this.setBM25({ b: this.number(e) })} />
              </label>
              <label class="field">top K <ui-help
                label="BM25 top K"
                text="How many BM25 matches contribute to the fused ranking."
              ></ui-help>
                <input type="number" min="1" .value=${String(bm25.tk ?? 4)}
                  @change=${(e: Event) => this.setBM25({ tk: this.number(e) })} />
              </label>
            </div>
          </div>
          <div class="subgroup">
            <div class="group-head">
              <span class="trigger-title">RRF</span>
              <span class="hint">fusion constant across BM25 and vector ranks</span>
            </div>
            <div class="grid-3">
              <label class="field">k <ui-help
                label="RRF k"
                text="Reciprocal-rank fusion constant. Higher values flatten the difference between adjacent ranks."
              ></ui-help>
                <input type="number" min="1" .value=${String(vector.k ?? 60)}
                  @change=${(e: Event) => this.setVector({ k: this.number(e) })} />
              </label>
            </div>
          </div>
          <div class="subgroup">
            <div class="group-head">
              <span class="trigger-title">vector retrieval (reserved)</span>
              <span class="hint">stored per entry; not evaluated yet</span>
            </div>
            <div class="grid-2">
              <label class="field">similarity threshold <ui-help
                label="similarity threshold"
                text="Reserved for vector retrieval: minimum cosine similarity to accept a match (not evaluated yet)."
              ></ui-help>
                <input type="number" min="0" max="1" step="0.05" .value=${String(vector.st ?? 0.7)}
                  @change=${(e: Event) => this.setVector({ st: this.number(e) })} />
              </label>
              <label class="field">max results <ui-help
                label="max results"
                text="Reserved for vector retrieval: how many matches it may contribute (not evaluated yet)."
              ></ui-help>
                <input type="number" min="1" .value=${String(vector.tk ?? 8)}
                  @change=${(e: Event) => this.setVector({ tk: this.number(e) })} />
              </label>
            </div>
          </div>
        </section>

        <section class="group">
          <div class="group-head">
            <span class="group-index">4</span>
            <span class="group-title">probability</span>
            <span class="hint">last path; fired references are always transient</span>
          </div>
          <div class="grid-2">
            <label class="field">chance (0–100) <ui-help
              label="probability"
              text="Chance of firing when the turn cadence and keyword triggers miss. 0 disables the probability method (like an empty keyword list); blank means the method is not configured at all. A probability firing is always transient."
            ></ui-help>
              <input type="number" min="0" max="100"
                .value=${spec.probability === undefined ? "" : String(spec.probability)}
                @change=${(e: Event) => this.setSpec({ probability: this.number(e) })} />
            </label>
          </div>
          <span class="hint">0 = off (disabled method); blank = not configured. Rolled only when the turn cadence and keywords miss.</span>
        </section>

        <span class="hint trigger-note">
          The entry-row switch is the absolute gate. Methods OR in priority order: turn cadence →
          keyword search → score match → probability. No method configured means
          always-on (the default); turn cadence "every turn" spells that explicitly.
          Empty keywords and probability 0 disable their method; omitting probability leaves
          the no-method default intact.
        </span>
          </div>
        </details>

        <details class="section">
          <summary class="section-head">
            <span class="section-title">placement &amp; scope</span>
            <span class="hint">turn type, priority, scanned sections, recursion</span>
          </summary>
          <div class="section-body">
            <div class="grid-3">
              <label class="field">turn type <ui-help
                label="turn type"
                text="Only fire on user turns, universe turns, or any turn."
              ></ui-help>
                <select .value=${spec.turn_type ?? "user"}
                  @change=${(e: Event) =>
                    this.setSpec({ turn_type: (e.target as HTMLSelectElement).value as LorebookSpec["turn_type"] })}>
                  <option value="user">user</option>
                  <option value="universe">universe</option>
                  <option value="any">any</option>
                </select>
              </label>
              <label class="field">priority <ui-help
                label="priority"
                text="Orders matched references; lower numbers render first."
              ></ui-help>
                <input type="number" .value=${String(spec.priority ?? 1000)}
                  @change=${(e: Event) => this.setSpec({ priority: this.number(e) })} />
              </label>
            </div>
            <div class="check-grid">
              <label class="check-row"><input type="checkbox" .checked=${scope.chat !== false}
                @change=${(e: Event) => this.setScope({ chat: (e.target as HTMLInputElement).checked })} /> chat</label>
              <label class="check-row"><input type="checkbox" .checked=${scope.instructions === true}
                @change=${(e: Event) => this.setScope({ instructions: (e.target as HTMLInputElement).checked })} /> instructions</label>
              <label class="check-row"><input type="checkbox" .checked=${scope.active_party !== false}
                @change=${(e: Event) => this.setScope({ active_party: (e.target as HTMLInputElement).checked })} /> active party</label>
              <label class="check-row"><input type="checkbox" .checked=${scope.lorebooks === true}
                @change=${(e: Event) => this.setScope({ lorebooks: (e.target as HTMLInputElement).checked })} /> lorebooks</label>
            </div>
            <div class="grid-2">
              <label class="field">recursion max <ui-help
                label="recursion max"
                text="How many rounds of references-triggering-references may run (1 = no recursion)."
              ></ui-help>
                <input type="number" min="1" .value=${String(scope.recursion_max ?? 1)}
                  @change=${(e: Event) => this.setScope({ recursion_max: this.number(e) })} />
              </label>
              <label class="field">recursion only <ui-help
                label="recursion only"
                text="Only fire when reached through another reference, never as a first match (0 = off)."
              ></ui-help>
                <input type="number" min="0" .value=${String(scope.recursion_only ?? 0)}
                  @change=${(e: Event) => this.setScope({ recursion_only: this.number(e) })} />
              </label>
            </div>
            <span class="hint">Scanned sections are OR'ed: chat history, instruction text, the active party cast, and other lorebook text.</span>
          </div>
        </details>

        ${this.showActions
          ? html`<div class="actions-bar">
              <button type="button" class="primary" ?disabled=${this.busy} @click=${this.save}>save</button>
              <button type="button" class="danger" ?disabled=${this.busy} @click=${this.removeEntry}>delete entry</button>
            </div>`
          : null}
      </div>
    `;
  }
}

customElements.define("lorebook-entry-editor", LorebookEntryEditor);
