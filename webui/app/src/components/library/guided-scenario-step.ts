import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type {
  GuidedCatalog,
  GuidedScenarioSource,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import {
  buildScenarioSource,
  cloneScenario,
  fitsGuidedContext,
  guidedFitWarning,
  GUIDED_EXAMPLE_LIMIT,
  sampleScenarios,
  scenarioNameError,
} from "../../state/guided-scenario";
import "./scenario-fields";
import "./guided-help";
import "../ui/ui-toggle";

type Step = "brief" | "review";

function exampleText(scenario: UniverseScenario): string {
  const parts: string[] = [];
  if (scenario.note) parts.push(scenario.note);
  if (scenario.instruction) parts.push(scenario.instruction);
  if (scenario.post_instruction) parts.push(scenario.post_instruction);
  if (scenario.first_messages?.length) parts.push(scenario.first_messages.join("\n\n"));
  return parts.join("\n\n");
}

/**
 * One scenario step body: brief + references + review. The host owns the
 * connection and the step navigation; this component generates greeting-free
 * scenarios and emits `scenarios-accept` with the reviewed list.
 *
 * Greetings are a separate step. Any first_messages that arrive are dropped by
 * the server; this body never asks for them.
 */
export class GuidedScenarioStep extends LitElement {
  static properties = {
    card: { attribute: false },
    connectionId: { attribute: false },
    value: { attribute: false },
    showCount: { type: Boolean, attribute: "show-count" },
    acceptLabel: { type: String, attribute: "accept-label" },
    _brief: { state: true },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _examples: { state: true },
    _step: { state: true },
    _drafts: { state: true },
    _selected: { state: true },
    _busy: { state: true },
    _error: { state: true },
    _tokens: { state: true },
    _encoding: { state: true },
    _contextSize: { state: true },
    _outputCap: { state: true },
    _previewBusy: { state: true },
    _guideTemplate: { state: true },
    _guideSchema: { state: true },
    _catalog: { state: true },
    _count: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-3);
        min-width: 0;
      }
      .lead {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .refs {
        display: grid;
        gap: var(--space-2);
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius);
      }
      .ref-row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-label);
      }
      .inline {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: var(--font-label);
      }
      .inline input {
        width: 62px;
      }
      .examples {
        display: grid;
        gap: 6px;
      }
      .example {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      .example summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .example pre {
        margin: 6px 0 0;
        white-space: pre-wrap;
        font: inherit;
        color: var(--fg);
        max-height: 220px;
        overflow: auto;
      }
      .payload {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        flex-wrap: wrap;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .payload .tokens {
        color: var(--fg);
        font-weight: 600;
      }
      .payload .warn {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
      .error {
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
      .drafts {
        display: grid;
        gap: 4px;
      }
      .draft-row {
        display: flex;
        gap: 6px;
        align-items: center;
        padding: 4px 6px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        cursor: pointer;
      }
      .draft-row.selected {
        border-color: var(--accent);
        background: var(--accent-soft);
      }
      .draft-row .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .draft-row button {
        padding: 2px 6px;
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .prompt {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      .prompt summary,
      details.help summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .prompt textarea {
        min-height: 160px;
        max-height: 420px;
        font-family: var(--font-mono, monospace);
        font-size: var(--font-hint);
      }
      .prompt textarea.schema {
        min-height: 90px;
      }
      details.help {
        border-top: 1px solid var(--border);
        padding-top: 6px;
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare connectionId: number;
  declare value: UniverseScenario | null;
  declare showCount: boolean;
  declare acceptLabel: string;
  declare _brief: string;
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _examples: UniverseScenario[];
  declare _step: Step;
  declare _drafts: UniverseScenario[];
  declare _selected: number;
  declare _busy: boolean;
  declare _error: string;
  declare _tokens: number | null;
  declare _encoding: string;
  declare _contextSize: number;
  declare _outputCap: number;
  declare _previewBusy: boolean;
  declare _guideTemplate: string;
  declare _guideSchema: string;
  declare _catalog: GuidedCatalog | null;
  declare _count: number;

  private previewTimer?: ReturnType<typeof setTimeout>;
  private previewSeq = 0;
  private requestSeq = 0;
  private baseTemplate = "";
  private baseSchema = "";
  private lastCard: UniverseCard | null = null;
  private lastValue: UniverseScenario | null = null;

  constructor() {
    super();
    this.card = null;
    this.connectionId = 0;
    this.value = null;
    this.showCount = false;
    this.acceptLabel = "Accept scenario";
    this._brief = "";
    this._includeLore = false;
    this._includeCharacters = false;
    this._examples = [];
    this._step = "brief";
    this._drafts = [];
    this._selected = 0;
    this._busy = false;
    this._error = "";
    this._tokens = null;
    this._encoding = "";
    this._contextSize = 0;
    this._outputCap = 0;
    this._previewBusy = false;
    this._guideTemplate = "";
    this._guideSchema = "";
    this._catalog = null;
    this._count = 1;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.lastCard = this.card;
    this.lastValue = this.value;
    this._examples = sampleScenarios(this.card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    this._includeLore = Object.keys(this.card?.lorebook ?? {}).length > 0;
    this._includeCharacters = (this.card?.characters?.length ?? 0) > 0;
    if (this.value) {
      this._drafts = [cloneScenario(this.value)];
      this._step = "review";
    }
    void api.guided
      .get()
      .then((view) => {
        this._catalog = view.catalog;
        const guide = view.scopes.find((scope) => scope.kind === "scenario");
        if (!guide) return;
        this.baseTemplate = guide.template;
        this.baseSchema = guide.schema;
        this._guideTemplate = guide.template;
        this._guideSchema = guide.schema;
        this.schedulePreview();
      })
      .catch(() => undefined);
  }

  disconnectedCallback(): void {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("value")) {
      if (this.value && this.value !== this.lastValue) {
        this.lastValue = this.value;
        this._drafts = [cloneScenario(this.value)];
        this._selected = 0;
        this._step = "review";
      }
    }
    if (changed.has("card") && this.card !== this.lastCard) {
      this.lastCard = this.card;
      this._examples = sampleScenarios(this.card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
      this._includeLore = Object.keys(this.card?.lorebook ?? {}).length > 0;
      this._includeCharacters = (this.card?.characters?.length ?? 0) > 0;
      if (this._step === "brief") this.schedulePreview();
    }
    if (changed.has("connectionId")) this.schedulePreview();
  }

  private source(): GuidedScenarioSource {
    return buildScenarioSource(this.card ?? { name: "" }, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      examples: this._examples,
    });
  }

  private promptOverrides(): { template?: string; schema?: string } {
    const body: { template?: string; schema?: string } = {};
    if (this._guideTemplate !== this.baseTemplate && this._guideTemplate.trim()) {
      body.template = this._guideTemplate;
    }
    if (this._guideSchema !== this.baseSchema && this._guideSchema.trim()) {
      body.schema = this._guideSchema;
    }
    return body;
  }

  private schedulePreview(): void {
    if (this._step !== "brief") return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this._previewBusy = this._brief.trim().length > 0;
    this.previewTimer = setTimeout(() => void this.refreshPreview(), 350);
  }

  private async refreshPreview(): Promise<void> {
    if (this._step !== "brief") return;
    if (!this._brief.trim() || !this.connectionId) {
      this._tokens = null;
      this._previewBusy = false;
      return;
    }
    const seq = ++this.previewSeq;
    this._previewBusy = true;
    try {
      const result = await api.guided.preview({
        kind: "scenario",
        input: this._brief,
        connection_id: this.connectionId,
        scenario: this.source(),
        ...this.promptOverrides(),
      });
      if (seq !== this.previewSeq) return;
      this._tokens = result.tokens;
      this._encoding = result.encoding;
      this._contextSize = result.context_size ?? 0;
      this._outputCap = result.output_cap ?? 0;
    } catch {
      if (seq === this.previewSeq) this._tokens = null;
    } finally {
      if (seq === this.previewSeq) this._previewBusy = false;
    }
  }

  private overContext(): boolean {
    return this._tokens !== null && !fitsGuidedContext(this._tokens, this._contextSize, this._outputCap);
  }

  private reroll = (): void => {
    this._examples = sampleScenarios(this.card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    this.schedulePreview();
  };

  private async generate(): Promise<void> {
    if (this._busy) return;
    if (!this._brief.trim()) {
      this._error = "Describe the scenario you want.";
      return;
    }
    if (!this.connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const seq = ++this.requestSeq;
    this._busy = true;
    this._error = "";
    const count = this.showCount ? Math.max(1, Math.min(4, Math.round(this._count) || 1)) : 1;
    const source = this.source();
    const overrides = this.promptOverrides();
    try {
      const results = await Promise.allSettled(
        Array.from({ length: count }, () =>
          api.guided.card("scenario", this._brief, this.connectionId, {
            scenario: source,
            ...overrides,
          }),
        ),
      );
      if (seq !== this.requestSeq) return;
      const added: UniverseScenario[] = [];
      const failures: string[] = [];
      for (const result of results) {
        if (result.status === "fulfilled" && result.value.scenario) {
          added.push(cloneScenario(result.value.scenario));
        } else if (result.status === "fulfilled") {
          failures.push("The model returned no scenario.");
        } else {
          failures.push(errorMessage(result.reason));
        }
      }
      if (!added.length) {
        this._error = failures[0] ?? "The model returned no scenario.";
        return;
      }
      this._drafts = added;
      this._selected = 0;
      this._step = "review";
      if (failures.length) {
        this._error = failures[0] + (failures.length > 1 ? ` (+${failures.length - 1} more)` : "");
      }
    } catch (err) {
      if (seq === this.requestSeq) this._error = errorMessage(err);
    } finally {
      if (seq === this.requestSeq) this._busy = false;
    }
  }

  private back = (): void => {
    this.requestSeq += 1;
    this._busy = false;
    this._step = "brief";
    this._error = "";
    this.schedulePreview();
  };

  private accept = (): void => {
    if (!this._drafts.length) return;
    const names = new Set<string>();
    for (const draft of this._drafts) {
      const error = scenarioNameError(this.card ?? { name: "" }, draft.name);
      if (error) {
        this._error = error;
        return;
      }
      if (names.has(draft.name)) {
        this._error = `scenario name "${draft.name}" is repeated in this batch`;
        return;
      }
      names.add(draft.name);
    }
    this.dispatchEvent(
      new CustomEvent<UniverseScenario[]>("scenarios-accept", {
        detail: this._drafts.map(cloneScenario),
        bubbles: true,
        composed: true,
      }),
    );
    this._drafts = [];
    this._selected = 0;
    this._step = "brief";
    this._error = "";
  };

  private editDraft(patch: Partial<UniverseScenario>): void {
    const next = [...this._drafts];
    if (!next[this._selected]) return;
    next[this._selected] = { ...next[this._selected], ...patch };
    this._drafts = next;
  }

  private removeDraft(index: number): void {
    const next = [...this._drafts];
    next.splice(index, 1);
    this._drafts = next;
    if (!next.length) {
      this._step = "brief";
      return;
    }
    this._selected = Math.min(this._selected, next.length - 1);
  }

  private renderBrief() {
    const loreCount = Object.keys(this.card?.lorebook ?? {}).length;
    const castCount = this.card?.characters?.length ?? 0;
    return html`
      <p class="lead">
        A scenario is a single-select finetune layered onto this universe. This step writes the
        scenario only; greetings are a separate insertion step, so you can save the scenario with an
        empty greeting list.
      </p>
      <label class="field">
        <span>Brief</span>
        <textarea
          .value=${this._brief}
          placeholder="A quiet late-night arrival: the harbor is fogged in, the keeper is missing, and the regulars are deciding whether to open the doors."
          @input=${(e: Event) => {
            this._brief = (e.target as HTMLTextAreaElement).value;
            this.schedulePreview();
          }}
        ></textarea>
      </label>
      <div class="refs">
        <div class="ref-row">
          <ui-toggle
            .checked=${this._includeLore}
            .disabled=${loreCount === 0}
            .label=${`Include lore (${loreCount})`}
            @change=${(e: Event) => {
              this._includeLore = Boolean((e as CustomEvent<boolean>).detail);
              this.schedulePreview();
            }}
          ></ui-toggle>
          <ui-toggle
            .checked=${this._includeCharacters}
            .disabled=${castCount === 0}
            .label=${`Include characters (${castCount})`}
            @change=${(e: Event) => {
              this._includeCharacters = Boolean((e as CustomEvent<boolean>).detail);
              this.schedulePreview();
            }}
          ></ui-toggle>
          ${this.showCount
            ? html`<label class="inline">
                count
                <input
                  type="number"
                  min="1"
                  max="4"
                  .value=${String(this._count)}
                  @change=${(e: Event) =>
                    (this._count = Number((e.target as HTMLInputElement).value) || 1)}
                />
              </label>`
            : null}
        </div>
        ${this._examples.length
          ? html`<div class="examples">
              <div class="ref-row">
                <span class="hint">Examples from this universe (up to 3):</span>
                <button type="button" @click=${this.reroll}>reroll</button>
              </div>
              ${this._examples.map(
                (item) => html`<details class="example">
                  <summary>${item.name}</summary>
                  <pre>${exampleText(item)}</pre>
                </details>`,
              )}
            </div>`
          : null}
        <div class="payload">
          <span>Payload:</span>
          <span class="tokens">
            ${this._tokens === null
              ? this._previewBusy
                ? "counting…"
                : "—"
              : `${this._tokens.toLocaleString()} tok`}
          </span>
          ${this._encoding ? html`<span>${this._encoding}</span>` : null}
          ${this._contextSize > 0
            ? html`<span>of ${this._contextSize.toLocaleString()} ctx</span>`
            : null}
          ${this.overContext()
            ? html`<span class="warn">${guidedFitWarning(this._outputCap)}</span>`
            : null}
        </div>
      </div>
      <details class="prompt">
        <summary>Prompt template (advanced)</summary>
        <p class="hint">
          Loaded from your profile guide. Edits here apply to this run only and are not saved;
          change the profile copy in Settings → Profile.
        </p>
        <label class="field">
          <span>Template</span>
          <textarea
            .value=${this._guideTemplate}
            spellcheck="false"
            @input=${(e: Event) => {
              this._guideTemplate = (e.target as HTMLTextAreaElement).value;
              this.schedulePreview();
            }}
          ></textarea>
        </label>
        <label class="field">
          <span>Schema</span>
          <textarea
            class="schema"
            .value=${this._guideSchema}
            spellcheck="false"
            @input=${(e: Event) => {
              this._guideSchema = (e.target as HTMLTextAreaElement).value;
              this.schedulePreview();
            }}
          ></textarea>
        </label>
        <div class="actions">
          <button
            type="button"
            @click=${() => {
              this._guideTemplate = this.baseTemplate;
              this._guideSchema = this.baseSchema;
              this.schedulePreview();
            }}
          >revert to profile</button>
        </div>
        <details class="help">
          <summary>Template reference</summary>
          <guided-help .catalog=${this._catalog} .kind=${"scenario"}></guided-help>
        </details>
      </details>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this.connectionId || this.overContext()}
          @click=${this.generate}
        >${this._busy ? "Drafting…" : "Generate scenario"}</button>
      </div>
    `;
  }

  private renderReview() {
    const draft = this._drafts[this._selected];
    return html`
      <p class="lead">
        Review the scenario. Greetings are optional and belong to the next step; this scenario can
        be saved with an empty greeting list.
      </p>
      ${this._drafts.length > 1
        ? html`<div class="drafts">
            ${this._drafts.map(
              (item, index) => html`<div
                class="draft-row ${index === this._selected ? "selected" : ""}"
                @click=${() => (this._selected = index)}
              >
                <span class="name">${item.name || "(unnamed)"}</span>
                <button
                  type="button"
                  title="remove"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this.removeDraft(index);
                  }}
                >×</button>
              </div>`,
            )}
          </div>`
        : null}
      ${draft
        ? html`<scenario-fields
            .value=${draft}
            hide-greetings
            @scenario-change=${(e: CustomEvent<Partial<UniverseScenario>>) =>
              this.editDraft(e.detail)}
          ></scenario-fields>`
        : null}
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="actions">
        <button type="button" ?disabled=${this._busy} @click=${this.back}>Back</button>
        <button type="button" class="primary" ?disabled=${!this._drafts.length} @click=${this.accept}>
          ${this.acceptLabel}
        </button>
      </div>
    `;
  }

  render() {
    return this._step === "brief" ? this.renderBrief() : this.renderReview();
  }
}

customElements.define("guided-scenario-step", GuidedScenarioStep);

declare global {
  interface HTMLElementTagNameMap {
    "guided-scenario-step": GuidedScenarioStep;
  }
}
