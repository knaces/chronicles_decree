import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { confirmAction } from "../overlays/prompt-dialog";
import { toast } from "../../state/toast";
import type { GuidedScopeGuide, GuidedView } from "../../api/types";
import "../library/guided-help";
import "../ui/ui-picker";
import type { PickerChangeDetail } from "../ui/ui-picker";

/**
 * Profile-owned guided prompt templates. The seed comes from
 * defaults/defines/guided_<scope>.txt; this editor stores the profile copy that
 * the wizard preloads (and can override per run).
 */
export class SettingsGuided extends LitElement {
  static properties = {
    _view: { state: true },
    _active: { state: true },
    _template: { state: true },
    _schema: { state: true },
    _error: { state: true },
    _saved: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: grid;
        gap: 8px;
      }
      .scope-row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .scope-row ui-picker {
        width: 180px;
      }
      textarea {
        min-height: 220px;
        max-height: 520px;
        font-family: var(--font-mono, monospace);
        font-size: var(--font-hint);
      }
      textarea.schema {
        min-height: 120px;
        max-height: 320px;
      }
      .actions {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .status {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .status.error {
        color: var(--danger);
      }
      details.help {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
      }
      details.help summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--font-label);
      }
      details.help .body {
        margin-top: 8px;
      }
    `,
  ];

  declare _view: GuidedView | null;
  declare _active: string;
  declare _template: string;
  declare _schema: string;
  declare _error: string;
  declare _saved: string;
  declare _busy: boolean;

  constructor() {
    super();
    this._view = null;
    this._active = "universe";
    this._template = "";
    this._schema = "";
    this._error = "";
    this._saved = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const view = await api.guided.get();
      this._view = view;
      const active = view.scopes.find((scope) => scope.kind === this._active) ?? view.scopes[0];
      if (active) this.apply(active);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private apply(scope: GuidedScopeGuide): void {
    this._active = scope.kind;
    this._template = scope.template;
    this._schema = scope.schema;
    this._saved = "";
  }

  private select(kind: string): void {
    const scope = this._view?.scopes.find((item) => item.kind === kind);
    if (scope) this.apply(scope);
  }

  private current(): GuidedScopeGuide | undefined {
    return this._view?.scopes.find((scope) => scope.kind === this._active);
  }

  private async save(): Promise<void> {
    if (this._busy) return;
    this._busy = true;
    this._error = "";
    this._saved = "";
    try {
      const saved = await api.guided.save(this._active as GuidedScopeGuide["kind"], {
        template: this._template,
        schema: this._schema,
      });
      this._view = this._view
        ? {
            ...this._view,
            scopes: this._view.scopes.map((scope) => (scope.kind === saved.kind ? saved : scope)),
          }
        : this._view;
      this._saved = "saved";
      toast(`${saved.kind} guide saved`, "success");
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private async reset(): Promise<void> {
    if (this._busy) return;
    const scope = this.current();
    if (!scope) return;
    const ok = await confirmAction(
      "Reset guide",
      `Restore the seeded ${scope.kind} guide? Your edited copy for this profile is discarded.`,
    );
    if (!ok) return;
    this._busy = true;
    this._error = "";
    try {
      const restored = await api.guided.reset(scope.kind);
      this._view = this._view
        ? {
            ...this._view,
            scopes: this._view.scopes.map((item) =>
              item.kind === restored.kind ? restored : item,
            ),
          }
        : this._view;
      this.apply(restored);
      toast(`${restored.kind} guide reset`, "success");
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private renderEditor() {
    const scope = this.current();
    return html`
      <div class="scope-row">
        <label class="field">
          <span>Scope</span>
          <ui-picker
            .items=${(this._view?.scopes ?? []).map((item) => ({ key: item.kind, label: item.kind }))}
            .value=${this._active}
            empty-text="no scopes"
            @change=${(e: CustomEvent<PickerChangeDetail>) => this.select(String(e.detail.key))}
          ></ui-picker>
        </label>
        ${scope?.custom ? html`<span class="badge">profile copy</span>` : html`<span class="badge">seeded</span>`}
      </div>
      <label class="field">
        <span>Instruction template</span>
        <textarea
          .value=${this._template}
          spellcheck="false"
          @input=${(e: Event) => {
            this._template = (e.target as HTMLTextAreaElement).value;
            this._saved = "";
          }}
        ></textarea>
      </label>
      <label class="field">
        <span>Output schema (injected as the scope's schema variable)</span>
        <textarea
          class="schema"
          .value=${this._schema}
          spellcheck="false"
          @input=${(e: Event) => {
            this._schema = (e.target as HTMLTextAreaElement).value;
            this._saved = "";
          }}
        ></textarea>
      </label>
      <div class="actions">
        <button type="button" class="primary" ?disabled=${this._busy} @click=${this.save}>
          ${this._busy ? "saving…" : "save guide"}
        </button>
        <button type="button" ?disabled=${this._busy || !scope?.custom} @click=${this.reset}>
          reset to seeded
        </button>
        ${this._saved ? html`<span class="status">${this._saved}</span>` : null}
        ${this._error ? html`<span class="status error">${this._error}</span>` : null}
      </div>
      <details class="help">
        <summary>Template reference (variables, flags, macros)</summary>
        <div class="body">
          <guided-help .catalog=${this._view?.catalog ?? null} .kind=${this._active}></guided-help>
        </div>
      </details>
    `;
  }

  render() {
    return html`
      <div class="hint">
        The shipped files seed this profile copy; edit it here for your own use. The guided wizard
        preloads the profile copy and can also override it for one run without saving. Use
        <code>{{IF ${this._view?.catalog?.marker ?? "UR"}:header}}</code> once to start the user
        message, <code>{{IF FLAG:header}}</code> for optional sections, and
        <code>{{NAME}}</code> for data. Runtime macros such as <code>{{user}}</code> pass through
        untouched.
      </div>
      ${this._view ? this.renderEditor() : html`<div class="status">${this._error || "loading guides…"}</div>`}
    `;
  }
}

customElements.define("settings-guided", SettingsGuided);

declare global {
  interface HTMLElementTagNameMap {
    "settings-guided": SettingsGuided;
  }
}
