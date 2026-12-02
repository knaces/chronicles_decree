import { css, html } from "lit";
import { errorMessage } from "../../api/errors";
import { api } from "../../api/client";
import type { UniverseCard, UniverseScenario } from "../../api/types";
import {
  buildScenarioSource,
  cloneScenario,
  GUIDED_EXAMPLE_LIMIT,
  sampleScenarios,
  scenarioNameError,
} from "../../state/guided-scenario";
import { GuidedStepBase } from "./guided-step-base";
import type { GuidedOutcome } from "./guided-step-base";
import "./scenario-fields";
import "../ui/ui-toggle";

function exampleText(scenario: UniverseScenario): string {
  const parts: string[] = [];
  if (scenario.note) parts.push(scenario.note);
  if (scenario.instruction) parts.push(scenario.instruction);
  if (scenario.post_instruction) parts.push(scenario.post_instruction);
  if (scenario.first_messages?.length) parts.push(scenario.first_messages.join("\n\n"));
  return parts.join("\n\n");
}

function scenarioCount(value: number): number {
  return Math.max(1, Math.min(4, Math.round(value) || 1));
}

/**
 * One scenario step body: brief + references + review. The host owns the
 * connection and the step navigation; this component generates greeting-free
 * scenarios and emits `scenarios-accept` with the reviewed list.
 *
 * Greetings are a separate step. Any first_messages that arrive are dropped by
 * the server; this body never asks for them.
 */
export class GuidedScenarioStep extends GuidedStepBase<UniverseScenario> {
  static properties = {
    card: { attribute: false },
    value: { attribute: false },
    showCount: { type: Boolean, attribute: "show-count" },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _examples: { state: true },
    _selected: { state: true },
    _count: { state: true },
  };

  static styles = [
    GuidedStepBase.styles,
    css`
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
    `,
  ];

  declare card: UniverseCard | null;
  declare value: UniverseScenario | null;
  declare showCount: boolean;
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _examples: UniverseScenario[];
  declare _selected: number;
  declare _count: number;

  protected readonly guideKind = "scenario" as const;

  private lastCard: UniverseCard | null = null;
  private lastValue: UniverseScenario | null = null;

  constructor() {
    super();
    this.card = null;
    this.value = null;
    this.showCount = false;
    this.acceptLabel = "Accept scenario";
    this._includeLore = false;
    this._includeCharacters = false;
    this._examples = [];
    this._selected = 0;
    this._count = 1;
  }

  protected onConnected(): void {
    this.lastCard = this.card;
    this.lastValue = this.value;
    this.seedFromCard();
    if (this.value) {
      this._drafts = [cloneScenario(this.value)];
      this._step = "review";
    }
  }

  protected onInputChanged(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("value") && this.value && this.value !== this.lastValue) {
      this.lastValue = this.value;
      this._drafts = [cloneScenario(this.value)];
      this._selected = 0;
      this._step = "review";
    }
    if (changed.has("card") && this.card !== this.lastCard) {
      this.lastCard = this.card;
      this.seedFromCard();
      if (this._step === "brief") this.schedulePreview();
    }
  }

  protected emptyBriefError(): string {
    return "Describe the scenario you want.";
  }

  protected previewExtras() {
    return { scenario: this.source() };
  }

  protected async requestDrafts(
    brief: string,
    connectionId: number,
    overrides: { template?: string; schema?: string },
  ): Promise<GuidedOutcome<UniverseScenario>> {
    const count = this.showCount ? scenarioCount(this._count) : 1;
    const source = this.source();
    const results = await Promise.allSettled(
      Array.from({ length: count }, () =>
        api.guided.card("scenario", brief, connectionId, {
          scenario: source,
          ...overrides,
        }),
      ),
    );
    const drafts: UniverseScenario[] = [];
    const failures: string[] = [];
    for (const result of results) {
      if (result.status === "fulfilled" && result.value.scenario) {
        drafts.push(cloneScenario(result.value.scenario));
      } else if (result.status === "fulfilled") {
        failures.push("The model returned no scenario.");
      } else {
        failures.push(errorMessage(result.reason));
      }
    }
    const warning = failures.length
      ? failures[0] + (failures.length > 1 ? ` (+${failures.length - 1} more)` : "")
      : undefined;
    if (!drafts.length) {
      return { drafts: [], error: warning ?? "The model returned no scenario." };
    }
    return { drafts, error: warning };
  }

  private seedFromCard(): void {
    this._examples = sampleScenarios(this.card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    this._includeLore = Object.keys(this.card?.lorebook ?? {}).length > 0;
    this._includeCharacters = (this.card?.characters?.length ?? 0) > 0;
  }

  private source() {
    return buildScenarioSource(this.card ?? { name: "" }, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      examples: this._examples,
    });
  }

  private reroll = (): void => {
    this._examples = sampleScenarios(this.card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    this.schedulePreview();
  };

  protected accept = (): void => {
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

  protected renderBrief() {
    const loreCount = Object.keys(this.card?.lorebook ?? {}).length;
    const castCount = this.card?.characters?.length ?? 0;
    return html`
      <p class="lead">
        A scenario is a single-select finetune layered onto this universe. This step writes the
        scenario only; greetings are a separate insertion step, so you can save the scenario with an
        empty greeting list.
      </p>
      ${this.renderBriefField(
        "A quiet late-night arrival: the harbor is fogged in, the keeper is missing, and the regulars are deciding whether to open the doors.",
      )}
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
        ${this.renderPayload()}
      </div>
      ${this.renderPrompt()}
      ${this.renderError()}
      ${this.renderGenerate("Generate scenario")}
    `;
  }

  protected renderReview() {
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
            hide-scope
            @scenario-change=${(e: CustomEvent<Partial<UniverseScenario>>) =>
              this.editDraft(e.detail)}
          ></scenario-fields>`
        : null}
      ${this.renderError()}
      ${this.renderReviewActions(this._drafts.length > 0)}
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
