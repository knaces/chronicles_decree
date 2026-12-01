import { LitElement, css, html, nothing } from "lit";
import type { CSSResultGroup, PropertyDeclarations, TemplateResult } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type {
  GuidedCatalog,
  GuidedRequest,
  GuidedScopeGuide,
} from "../../api/types";
import { fitsGuidedContext, guidedFitWarning } from "../../state/guided-scenario";
import { formatCount } from "../../state/format";
import "./guided-help";

export type GuidedStepKind = GuidedScopeGuide["kind"];
export type GuidedStepPhase = "brief" | "review";

/** Per-run template/schema edits for one guided request. */
export type GuidedOverrides = { template?: string; schema?: string };

/**
 * One generation outcome. `drafts` must stay empty when nothing usable came
 * back; `error` is then the failure message, otherwise it is an optional
 * warning shown on the review page (for example a partial multi-count batch).
 */
export interface GuidedOutcome<Draft> {
  drafts: Draft[];
  error?: string;
}

/**
 * Shared shell for the guided step bodies (universe, scenario, greeting).
 *
 * The base owns the host contract: profile guide load, per-run override diff,
 * debounced preview with request sequencing, server-owned fit text, brief ->
 * review phase, and error/retry. Subclasses keep their own properties, markup,
 * request payload (`previewExtras`), generation (`requestDrafts`), and the
 * accept event.
 */
export abstract class GuidedStepBase<Draft = unknown> extends LitElement {
  static properties: PropertyDeclarations = {
    connectionId: { attribute: false },
    acceptLabel: { type: String, attribute: "accept-label" },
    _brief: { state: true },
    _step: { state: true },
    _drafts: { state: true },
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
  };

  static styles: CSSResultGroup = [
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

  declare connectionId: number;
  declare acceptLabel: string;
  declare _brief: string;
  declare _step: GuidedStepPhase;
  declare _drafts: Draft[];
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

  /** Profile guide scope this step loads and previews. */
  protected abstract readonly guideKind: GuidedStepKind;

  private previewTimer?: ReturnType<typeof setTimeout>;
  private previewSeq = 0;
  protected requestSeq = 0;
  private baseTemplate = "";
  private baseSchema = "";

  constructor() {
    super();
    this.connectionId = 0;
    this.acceptLabel = "Use draft";
    this._brief = "";
    this._step = "brief";
    this._drafts = [];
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
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.onConnected();
    void api.guided
      .get()
      .then((view) => {
        this._catalog = view.catalog;
        const guide = view.scopes.find((scope) => scope.kind === this.guideKind);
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

  willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("connectionId")) this.schedulePreview();
    this.onInputChanged(changed);
  }

  /** Seeds step state from host properties before the guide fetch. */
  protected onConnected(): void {}

  /** Reacts to subclass property changes; call `schedulePreview` when needed. */
  protected onInputChanged(_changed: Map<PropertyKey, unknown>): void {}

  /** Extra body sent with both the preview and the generation request. */
  protected previewExtras(): Pick<GuidedRequest, "scenario" | "greeting"> {
    return {};
  }

  /** The greeting step previews an empty brief; the others need a brief. */
  protected allowsEmptyBrief(): boolean {
    return false;
  }

  protected emptyBriefError(): string {
    return "Describe what you want to create.";
  }

  /** Runs the request(s) and returns the drafts plus an optional warning. */
  protected abstract requestDrafts(
    brief: string,
    connectionId: number,
    overrides: GuidedOverrides,
  ): Promise<GuidedOutcome<Draft>>;

  /** Applies the accepted drafts; the step dispatches its own event. */
  protected abstract accept(): void;

  protected abstract renderBrief(): TemplateResult;

  protected abstract renderReview(): TemplateResult;

  protected setBrief(value: string): void {
    this._brief = value;
    this.schedulePreview();
  }

  protected schedulePreview(): void {
    if (this._step !== "brief") return;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this._previewBusy = this.allowsEmptyBrief() || this._brief.trim().length > 0;
    this.previewTimer = setTimeout(() => void this.refreshPreview(), 350);
  }

  protected overContext(): boolean {
    return (
      this._tokens !== null &&
      !fitsGuidedContext(this._tokens, this._contextSize, this._outputCap)
    );
  }

  private promptOverrides(): GuidedOverrides {
    const body: GuidedOverrides = {};
    if (this._guideTemplate !== this.baseTemplate && this._guideTemplate.trim()) {
      body.template = this._guideTemplate;
    }
    if (this._guideSchema !== this.baseSchema && this._guideSchema.trim()) {
      body.schema = this._guideSchema;
    }
    return body;
  }

  private async refreshPreview(): Promise<void> {
    if (this._step !== "brief") return;
    if ((!this.allowsEmptyBrief() && !this._brief.trim()) || !this.connectionId) {
      this._tokens = null;
      this._previewBusy = false;
      return;
    }
    const seq = ++this.previewSeq;
    this._previewBusy = true;
    try {
      const result = await api.guided.preview({
        kind: this.guideKind,
        input: this._brief,
        connection_id: this.connectionId,
        ...this.previewExtras(),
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

  protected generate = async (): Promise<void> => {
    if (this._busy) return;
    if (!this.allowsEmptyBrief() && !this._brief.trim()) {
      this._error = this.emptyBriefError();
      return;
    }
    if (!this.connectionId) {
      this._error = "Choose a chat connection.";
      return;
    }
    const seq = ++this.requestSeq;
    this._busy = true;
    this._error = "";
    try {
      const outcome = await this.requestDrafts(
        this._brief,
        this.connectionId,
        this.promptOverrides(),
      );
      if (seq !== this.requestSeq) return;
      if (!outcome.drafts.length) {
        this._error = outcome.error ?? "The model returned nothing usable.";
        return;
      }
      this._drafts = outcome.drafts;
      this._error = outcome.error ?? "";
      this._step = "review";
    } catch (err) {
      if (seq === this.requestSeq) this._error = errorMessage(err);
    } finally {
      if (seq === this.requestSeq) this._busy = false;
    }
  };

  protected back = (): void => {
    this.requestSeq += 1;
    this._busy = false;
    this._step = "brief";
    this._error = "";
    this.schedulePreview();
  };

  protected renderBriefField(placeholder: string, label = "Brief"): TemplateResult {
    return html`
      <label class="field">
        <span>${label}</span>
        <textarea
          .value=${this._brief}
          placeholder=${placeholder}
          @input=${(e: Event) => this.setBrief((e.target as HTMLTextAreaElement).value)}
        ></textarea>
      </label>
    `;
  }

  protected renderPayload(): TemplateResult {
    return html`
      <div class="payload">
        <span>Payload:</span>
        <span class="tokens">
          ${this._tokens === null
            ? this._previewBusy
              ? "counting…"
              : "—"
            : `${formatCount(this._tokens)} tok`}
        </span>
        ${this._encoding ? html`<span>${this._encoding}</span>` : null}
        ${this._contextSize > 0
          ? html`<span>of ${formatCount(this._contextSize)} ctx</span>`
          : null}
        ${this.overContext()
          ? html`<span class="warn">${guidedFitWarning(this._outputCap)}</span>`
          : null}
      </div>
    `;
  }

  protected renderPrompt(): TemplateResult {
    return html`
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
          <button type="button" @click=${this.revertGuide}>revert to profile</button>
        </div>
        <details class="help">
          <summary>Template reference</summary>
          <guided-help .catalog=${this._catalog} .kind=${this.guideKind}></guided-help>
        </details>
      </details>
    `;
  }

  private revertGuide = (): void => {
    this._guideTemplate = this.baseTemplate;
    this._guideSchema = this.baseSchema;
    this.schedulePreview();
  };

  protected renderError(): TemplateResult | typeof nothing {
    return this._error ? html`<div class="error">${this._error}</div>` : nothing;
  }

  protected renderGenerate(label: string): TemplateResult {
    return html`
      <div class="actions">
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !this.connectionId || this.overContext()}
          @click=${this.generate}
        >${this._busy ? "Drafting…" : label}</button>
      </div>
    `;
  }

  protected renderReviewActions(canAccept = true): TemplateResult {
    return html`
      <div class="actions">
        <button type="button" ?disabled=${this._busy} @click=${this.back}>Back</button>
        <button
          type="button"
          class="primary"
          ?disabled=${this._busy || !canAccept}
          @click=${this.accept}
        >${this.acceptLabel}</button>
      </div>
    `;
  }
}
