import { css, html } from "lit";
import { displayName } from "../../api/naming";
import type { UniverseCard } from "../../api/types";
import { api } from "../../api/client";
import { GuidedStepBase } from "./guided-step-base";
import type { GuidedOutcome } from "./guided-step-base";

/**
 * Universe shell step body: brief -> shell draft -> review. Scenarios and
 * greetings are separate, optional steps. The host owns the connection and
 * step navigation.
 */
export class GuidedUniverseStep extends GuidedStepBase<UniverseCard> {
  static properties = {
    value: { attribute: false },
  };

  static styles = [
    GuidedStepBase.styles,
    css`
      .summary {
        display: grid;
        gap: var(--space-2);
      }
      .summary h2 {
        margin: 0;
        font-size: var(--font-title);
      }
      .tags {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
      }
      .rule-card {
        display: grid;
        gap: 4px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 8px;
      }
      .rule-card h4 {
        margin: 0;
        font-size: var(--font-label);
      }
      .text {
        margin: 0;
        white-space: pre-wrap;
        word-break: break-word;
        font: inherit;
        color: var(--fg);
      }
    `,
  ];

  declare value: UniverseCard | null;

  protected readonly guideKind = "universe" as const;

  private lastValue: UniverseCard | null = null;

  constructor() {
    super();
    this.value = null;
    this.acceptLabel = "Use universe shell";
  }

  protected onConnected(): void {
    this.lastValue = this.value;
    if (this.value) {
      this._drafts = [this.value];
      this._step = "review";
    }
  }

  protected onInputChanged(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("value") && this.value && this.value !== this.lastValue) {
      this.lastValue = this.value;
      this._drafts = [this.value];
      this._step = "review";
    }
  }

  protected emptyBriefError(): string {
    return "Describe the universe you want.";
  }

  protected async requestDrafts(
    brief: string,
    connectionId: number,
    overrides: { template?: string; schema?: string },
  ): Promise<GuidedOutcome<UniverseCard>> {
    const result = await api.guided.card("universe", brief, connectionId, overrides);
    if (!result.universe) {
      return {
        drafts: [],
        error: "The model returned no universe. Try a more specific brief.",
      };
    }
    return { drafts: [result.universe] };
  }

  protected accept = (): void => {
    const card = this._drafts[0];
    if (!card) return;
    this.dispatchEvent(
      new CustomEvent<UniverseCard>("universe-accept", {
        detail: card,
        bubbles: true,
        composed: true,
      }),
    );
  };

  protected renderBrief() {
    return html`
      <p class="lead">
        This step drafts the universe shell: metadata, base instruction sets, and post
        instructions. Scenarios and greeting sets are separate, optional steps. You can save a
        universe with no scenarios.
      </p>
      ${this.renderBriefField(
        "A fog-bound glass harbor with a missing lighthouse keeper and a regulars' truce that is about to break.",
      )}
      ${this.renderPayload()}
      ${this.renderPrompt()}
      ${this.renderError()}
      ${this.renderGenerate("Generate universe shell")}
    `;
  }

  protected renderReview() {
    const card = this._drafts[0];
    if (!card) return html`<p class="lead">No universe shell yet.</p>`;
    return html`
      <p class="lead">
        Review the shell. Scenarios are optional; you can add them next or save the universe as-is.
      </p>
      <div class="summary">
        <h2>${displayName(card.name)}</h2>
        ${card.note ? html`<p class="text">${card.note}</p>` : null}
        ${card.tags?.length
          ? html`<div class="tags">${card.tags.map((tag) => html`<span class="badge">${tag}</span>`)}</div>`
          : null}
        <h3>Instruction sets</h3>
        ${(card.instructions ?? []).map(
          (set) => html`<div class="rule-card">
            <h4>${set.name}</h4>
            <pre class="text">${set.instructions}</pre>
          </div>`,
        )}
        <h3>Post instructions</h3>
        ${(card.post_instructions ?? []).map(
          (set) => html`<div class="rule-card">
            <h4>${set.name}</h4>
            <pre class="text">${set.instructions}</pre>
          </div>`,
        )}
      </div>
      ${this.renderError()}
      ${this.renderReviewActions()}
    `;
  }

  render() {
    return this._step === "brief" ? this.renderBrief() : this.renderReview();
  }
}

customElements.define("guided-universe-step", GuidedUniverseStep);

declare global {
  interface HTMLElementTagNameMap {
    "guided-universe-step": GuidedUniverseStep;
  }
}
