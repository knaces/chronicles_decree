import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import type { LorebookScope, LorebookSpec } from "../api/types";

function blankSpec(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    keyword: { list: [], fuzzy: true },
    scope: { chat: true, active_party: true },
  };
}

// Shared editor for one lorebook entry. Used by the chat lorebook screen
// and the universe Lorebook tab.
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
    textLabel: { type: String },
    showActions: { type: Boolean },
    busy: { type: Boolean },
    _draft: { state: true },
    _nameDraft: { state: true },
    _keywordText: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .editor {
        display: grid;
        gap: 8px;
        align-content: start;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 3px 5px;
      }
      textarea {
        min-height: 7em;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
      }
      .two {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
      }
      .checks {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 2px 10px;
      }
      .check {
        display: flex;
        gap: 5px;
        align-items: center;
        font-size: 12px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
      }
      legend {
        font-size: 11px;
        color: var(--muted);
      }
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .muted {
        color: var(--muted);
        font-size: 11px;
      }
    `,
  ];

  declare spec: LorebookSpec | null;
  declare name: string;
  declare entryKey: string;
  declare nameEditable: boolean;
  declare hideName: boolean;
  declare textLabel: string;
  declare showActions: boolean;
  declare busy: boolean;
  declare _draft: LorebookSpec;
  declare _nameDraft: string;
  declare _keywordText: string;

  constructor() {
    super();
    this.spec = null;
    this.name = "";
    this.entryKey = "";
    this.nameEditable = false;
    this.hideName = false;
    this.textLabel = "description";
    this.showActions = false;
    this.busy = false;
    this._draft = blankSpec();
    this._nameDraft = "";
    this._keywordText = "";
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    // Load a fresh draft when the parent switches to a different entry
    // (or opens a new one). In-place spec changes keep the draft so
    // typing is never overwritten mid-edit.
    if (changed.has("entryKey")) {
      this._draft = this.spec ? { ...this.spec } : blankSpec();
      this._nameDraft = this.name;
      this._keywordText = (this._draft.keyword?.list ?? []).join(", ");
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

  private setScope(patch: Partial<LorebookScope>): void {
    this._draft = { ...this._draft, scope: { ...this._draft.scope, ...patch } };
    this.emitSpec();
  }

  private setKeyword(patch: Partial<LorebookSpec["keyword"]>): void {
    this._draft = { ...this._draft, keyword: { ...this._draft.keyword, ...patch } };
    this.emitSpec();
  }

  private setScore(patch: Partial<NonNullable<LorebookSpec["score_match"]>>): void {
    this._draft = { ...this._draft, score_match: { ...this._draft.score_match, ...patch } };
    this.emitSpec();
  }

  private inputKeywords(e: Event): void {
    // Keep the raw text so typing "a, b" is not mangled by a re-render
    // that would drop the trailing comma.
    this._keywordText = (e.target as HTMLInputElement).value;
    this.setKeyword({
      list: this._keywordText.split(",").map((s) => s.trim()).filter(Boolean),
    });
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
    const keyword = spec.keyword ?? { list: [] as string[] };
    const score = spec.score_match ?? {};
    return html`
      <div class="editor">
        <div class="grid">
          ${this.hideName
            ? null
            : html`<label>name
                <input
                  .value=${this._nameDraft}
                  ?disabled=${!this.nameEditable || this.busy}
                  @input=${this.inputName}
                  @change=${this.commitName}
                />
              </label>`}
          <label>turn type
            <select
              .value=${spec.turn_type ?? "user"}
              @change=${(e: Event) =>
                this.setSpec({ turn_type: (e.target as HTMLSelectElement).value as LorebookSpec["turn_type"] })}
            >
              <option value="user">user</option>
              <option value="universe">universe</option>
              <option value="any">any</option>
            </select>
          </label>
          <label>priority
            <input type="number" .value=${String(spec.priority ?? 1000)}
              @change=${(e: Event) => this.setSpec({ priority: this.number(e) })} />
          </label>
        </div>
        <label>${this.textLabel}
          <textarea .value=${spec.description}
            @input=${(e: Event) => this.setSpec({ description: (e.target as HTMLTextAreaElement).value })}></textarea>
        </label>
        <label>keywords (comma)
          <input .value=${this._keywordText}
            @input=${this.inputKeywords} />
        </label>
        <div class="checks">
          <label class="check"><input type="checkbox" .checked=${spec.enabled !== false}
            @change=${(e: Event) => this.setSpec({ enabled: (e.target as HTMLInputElement).checked })} /> enabled</label>
          <label class="check"><input type="checkbox" .checked=${spec.transient === true}
            @change=${(e: Event) => this.setSpec({ transient: (e.target as HTMLInputElement).checked })} /> transient</label>
          <label class="check"><input type="checkbox" .checked=${spec.ignore_budget === true}
            @change=${(e: Event) => this.setSpec({ ignore_budget: (e.target as HTMLInputElement).checked })} /> ignore budget</label>
          <label class="check"><input type="checkbox" .checked=${keyword.fuzzy !== false}
            @change=${(e: Event) => this.setKeyword({ fuzzy: (e.target as HTMLInputElement).checked })} /> fuzzy keywords</label>
        </div>
        <fieldset>
          <legend>Match window</legend>
          <div class="grid">
            <label>match turns
              <input type="number" min="0" .value=${String(spec.match_turns ?? 4)}
                @change=${(e: Event) => this.setSpec({ match_turns: this.number(e) })} />
            </label>
            <label>token window
              <input type="number" min="0" .value=${String(spec.match_token_window ?? 2000)}
                @change=${(e: Event) => this.setSpec({ match_token_window: this.number(e) })} />
            </label>
            <label>cooldown
              <input type="number" min="0" .value=${String(spec.match_cooldown ?? 0)}
                @change=${(e: Event) => this.setSpec({ match_cooldown: this.number(e) })} />
            </label>
            <label>every N turns
              <input type="number" min="0" .value=${String(spec.on_turn_count ?? 0)}
                @change=${(e: Event) => this.setSpec({ on_turn_count: this.number(e) })} />
            </label>
            <label>probability (0–100)
              <input type="number" min="0" max="100" .value=${spec.probability === undefined ? "" : String(spec.probability)}
                @change=${(e: Event) => this.setSpec({ probability: this.number(e) })} />
            </label>
          </div>
        </fieldset>
        <fieldset>
          <legend>Scope</legend>
          <div class="checks">
            <label class="check"><input type="checkbox" .checked=${scope.chat !== false}
              @change=${(e: Event) => this.setScope({ chat: (e.target as HTMLInputElement).checked })} /> chat</label>
            <label class="check"><input type="checkbox" .checked=${scope.instructions === true}
              @change=${(e: Event) => this.setScope({ instructions: (e.target as HTMLInputElement).checked })} /> instructions</label>
            <label class="check"><input type="checkbox" .checked=${scope.active_party !== false}
              @change=${(e: Event) => this.setScope({ active_party: (e.target as HTMLInputElement).checked })} /> active party</label>
            <label class="check"><input type="checkbox" .checked=${scope.lorebooks === true}
              @change=${(e: Event) => this.setScope({ lorebooks: (e.target as HTMLInputElement).checked })} /> lorebooks</label>
          </div>
          <div class="two">
            <label>recursion max
              <input type="number" min="1" .value=${String(scope.recursion_max ?? 1)}
                @change=${(e: Event) => this.setScope({ recursion_max: this.number(e) })} />
            </label>
            <label>recursion only
              <input type="number" min="0" .value=${String(scope.recursion_only ?? 0)}
                @change=${(e: Event) => this.setScope({ recursion_only: this.number(e) })} />
            </label>
          </div>
        </fieldset>
        <fieldset>
          <legend>BM25 score match</legend>
          <div class="grid">
            <label>k
              <input type="number" step="0.1" .value=${String(score.k ?? 1.2)}
                @change=${(e: Event) => this.setScore({ k: this.number(e) })} />
            </label>
            <label>b
              <input type="number" step="0.1" .value=${String(score.b ?? 0.4)}
                @change=${(e: Event) => this.setScore({ b: this.number(e) })} />
            </label>
            <label>top K
              <input type="number" min="1" .value=${String(score.tk ?? 4)}
                @change=${(e: Event) => this.setScore({ tk: this.number(e) })} />
            </label>
          </div>
        </fieldset>
        ${this.showActions
          ? html`<div class="actions">
              <button type="button" ?disabled=${this.busy} @click=${this.save}>save</button>
              <button type="button" ?disabled=${this.busy} @click=${this.removeEntry}>delete entry</button>
              <span class="muted">Conditions run enabled → scope/window → turn type/cadence → keyword/BM25 → probability.</span>
            </div>`
          : null}
      </div>
    `;
  }
}

customElements.define("lorebook-entry-editor", LorebookEntryEditor);
