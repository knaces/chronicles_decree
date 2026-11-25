import { css, html } from "lit";
import { api } from "../../api/client";
import type { UniverseCard, UniverseScenario } from "../../api/types";
import { buildGreetingSource } from "../../state/guided-scenario";
import { GuidedStepBase } from "./guided-step-base";
import type { GuidedOutcome } from "./guided-step-base";
import "../ui/ui-toggle";

/**
 * One greeting step body for a scenario. This is the optional insertion step:
 * the host may skip it and keep an empty first_messages array. It only
 * generates greetings; it never changes the scenario instruction.
 */
export class GuidedGreetingStep extends GuidedStepBase<string> {
  static properties = {
    card: { attribute: false },
    scenario: { attribute: false },
    existing: { attribute: false },
    _includeLore: { state: true },
    _includeCharacters: { state: true },
    _existing: { state: true },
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
      .greetings {
        display: grid;
        gap: 6px;
      }
      .greeting {
        display: flex;
        gap: 6px;
        align-items: flex-start;
      }
      .greeting textarea {
        flex: 1;
        min-width: 0;
        min-height: 120px;
      }
      .greeting button {
        padding: 2px 6px;
      }
    `,
  ];

  declare card: UniverseCard | null;
  declare scenario: UniverseScenario | null;
  declare existing: string[];
  declare _includeLore: boolean;
  declare _includeCharacters: boolean;
  declare _existing: string[];

  protected readonly guideKind = "greeting" as const;

  private lastExisting: string[] = [];

  constructor() {
    super();
    this.card = null;
    this.scenario = null;
    this.existing = [];
    this.acceptLabel = "Use greetings";
    this._includeLore = false;
    this._includeCharacters = false;
    this._existing = [];
  }

  protected onConnected(): void {
    this._includeLore = Object.keys(this.card?.lorebook ?? {}).length > 0;
    this._includeCharacters = (this.card?.characters?.length ?? 0) > 0;
    this._existing = this.seedExisting();
    this.lastExisting = this._existing;
  }

  protected onInputChanged(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("existing") && this.existing !== this.lastExisting) {
      this.lastExisting = this.existing;
      this._existing = [...(this.existing ?? this.scenario?.first_messages ?? [])];
      if (this._step === "brief") this.schedulePreview();
    }
    if (changed.has("scenario")) {
      this._existing = this.seedExisting();
      this.lastExisting = this._existing;
      this._step = "brief";
      this._drafts = [];
      this._error = "";
      this.schedulePreview();
    }
  }

  protected allowsEmptyBrief(): boolean {
    return true;
  }

  protected previewExtras() {
    return { greeting: this.source() };
  }

  protected async requestDrafts(
    brief: string,
    connectionId: number,
    overrides: { template?: string; schema?: string },
  ): Promise<GuidedOutcome<string>> {
    const result = await api.guided.card("greeting", brief, connectionId, {
      greeting: this.source(),
      ...overrides,
    });
    const greetings = (result.greetings ?? []).map((text) => text.trim()).filter(Boolean);
    if (!greetings.length) {
      return { drafts: [], error: "The model returned no greetings. Try another angle." };
    }
    return { drafts: greetings };
  }

  private seedExisting(): string[] {
    return [...(this.existing.length ? this.existing : this.scenario?.first_messages ?? [])];
  }

  private source() {
    return buildGreetingSource(this.card ?? { name: "" }, this.scenario ?? { name: "" }, {
      includeLore: this._includeLore,
      includeCharacters: this._includeCharacters,
      existing: this._existing,
    });
  }

  private setGreeting(index: number, value: string): void {
    const next = [...this._drafts];
    next[index] = value;
    this._drafts = next;
  }

  private addGreeting(): void {
    this._drafts = [...this._drafts, ""];
  }

  private removeGreeting(index: number): void {
    const next = [...this._drafts];
    next.splice(index, 1);
    this._drafts = next;
  }

  protected accept = (): void => {
    const greetings = this._drafts.map((text) => text.trim()).filter(Boolean);
    if (!greetings.length) {
      this._error = "Add at least one greeting, or skip this optional step.";
      return;
    }
    this.dispatchEvent(
      new CustomEvent<string[]>("greetings-accept", {
        detail: greetings,
        bubbles: true,
        composed: true,
      }),
    );
    this._drafts = [];
    this._step = "brief";
    this._error = "";
  };

  protected renderBrief() {
    const loreCount = Object.keys(this.card?.lorebook ?? {}).length;
    const castCount = this.card?.characters?.length ?? 0;
    return html`
      <p class="lead">
        A greeting is the first assistant turn committed into history: the opening scene the reader
        replies to. Each greeting is a distinct entry point, not a plot outline. This step is
        optional; the scenario can keep an empty greeting list and be filled later.
      </p>
      ${this.renderBriefField(
        "Late-night arrival; the keeper is missing and the regulars are deciding whether to open the doors.",
        "Brief (optional)",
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
        </div>
        ${this._existing.length
          ? html`<span class="hint">
              Existing greetings are sent as angles to avoid: ${this._existing.length}.
            </span>`
          : null}
        ${this.renderPayload()}
      </div>
      ${this.renderPrompt()}
      ${this.renderError()}
      ${this.renderGenerate("Generate greetings")}
    `;
  }

  protected renderReview() {
    return html`
      <p class="lead">
        Review the greeting set. This replacement is optional; use it or skip the step to keep the
        scenario's current greetings (including none).
      </p>
      <div class="greetings">
        ${this._drafts.map(
          (greeting, index) => html`<div class="greeting">
            <textarea
              .value=${greeting}
              placeholder="greeting ${index + 1}"
              @input=${(e: Event) =>
                this.setGreeting(index, (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <button type="button" title="remove greeting" @click=${() => this.removeGreeting(index)}>
              ×
            </button>
          </div>`,
        )}
        <div><button type="button" @click=${this.addGreeting}>+ add greeting</button></div>
      </div>
      ${this.renderError()}
      ${this.renderReviewActions()}
    `;
  }

  render() {
    return this._step === "brief" ? this.renderBrief() : this.renderReview();
  }
}

customElements.define("guided-greeting-step", GuidedGreetingStep);

declare global {
  interface HTMLElementTagNameMap {
    "guided-greeting-step": GuidedGreetingStep;
  }
}
