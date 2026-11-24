import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type { Connection, GuidedCardResult } from "../../api/types";
import {
  connectionSelectOptions,
  connections,
  connectionsFor,
} from "../../state/connections";

/**
 * One-shot guided card draft: brief + chat connection -> validated JSON.
 * Nothing is saved here; the host loads the result into its editor.
 */
export class GuidedCardForm extends LitElement {
  static properties = {
    kind: { type: String },
    brief: { state: true },
    connection: { state: true },
    list: { state: true },
    busy: { state: true },
    error: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 210;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
      }
      .dialog {
        width: min(560px, 92vw);
        max-height: 90vh;
        overflow: auto;
        display: grid;
        gap: var(--space-2);
        padding: var(--space-3);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        box-shadow: 0 18px 60px rgba(0, 0, 0, 0.45);
      }
      h2 {
        margin: 0;
        font-size: var(--font-title);
      }
      p {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-label);
      }
      textarea {
        min-height: 120px;
        resize: vertical;
        font: inherit;
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
    `,
  ];

  declare kind: "universe" | "character";
  declare brief: string;
  declare connection: string;
  declare list: Connection[];
  declare busy: boolean;
  declare error: string;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.kind = "universe";
    this.brief = "";
    this.connection = "0";
    this.list = [];
    this.busy = false;
    this.error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = connections.subscribe((all) => this.useList(all));
    void connections
      .load()
      .then((all) => this.useList(all))
      .catch((err) => (this.error = errorMessage(err)));
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKey);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  private useList(all: Connection[]): void {
    this.list = connectionsFor(all, "chat");
    if (!this.list.some((c) => String(c.id) === this.connection)) {
      this.connection = this.list[0] ? String(this.list[0].id) : "0";
    }
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && !this.busy) {
      e.preventDefault();
      this.close();
    }
  };

  private close(): void {
    this.dispatchEvent(new CustomEvent("guided-close", { bubbles: true, composed: true }));
  }

  private async generate(): Promise<void> {
    if (this.busy) return;
    if (!this.brief.trim()) {
      this.error = "Describe what you want to create.";
      return;
    }
    const connectionId = Number(this.connection);
    if (!connectionId) {
      this.error = "Choose a chat connection.";
      return;
    }
    this.busy = true;
    this.error = "";
    try {
      const result = await api.guided.card(this.kind, this.brief, connectionId);
      this.dispatchEvent(
        new CustomEvent<GuidedCardResult>("guided-generated", {
          detail: result,
          bubbles: true,
          composed: true,
        }),
      );
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.busy = false;
    }
  }

  render() {
    const noun = this.kind === "universe" ? "universe" : "character";
    const options = connectionSelectOptions(
      this.list,
      Number(this.connection),
      this.list.length
        ? "Choose a chat connection…"
        : "No chat connections — add one in Settings → Connections",
    );
    return html`
      <section
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guided-title"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <h2 id="guided-title">Draft a ${noun}</h2>
        <p>
          ${this.kind === "universe"
            ? "Describe the universe shell. This step drafts the base instructions and post instructions; scenarios and greeting sets are separate steps. You review everything in the editor before saving."
            : "Describe the character. The model drafts a reusable sheet; you review everything in the editor before saving."}
        </p>
        <label class="field">
          <span>Brief</span>
          <textarea
            .value=${this.brief}
            placeholder=${this.kind === "universe"
              ? "A rain-soaked harbor town where every dockhand owes a favor to the same absent woman…"
              : "A retired stage magician who now runs a laundromat and recognizes everyone's lies…"}
            @input=${(e: Event) => (this.brief = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
        </label>
        <label class="field">
          <span>Chat connection</span>
          <select
            .value=${this.connection}
            @change=${(e: Event) => (this.connection = (e.target as HTMLSelectElement).value)}
          >
            ${options.map(
              (o) => html`<option value=${o.value} ?selected=${o.selected}>${o.label}</option>`,
            )}
          </select>
        </label>
        ${this.error ? html`<div class="error">${this.error}</div>` : null}
        <div class="actions">
          <button type="button" @click=${this.close} ?disabled=${this.busy}>Cancel</button>
          <button
            type="button"
            class="primary"
            @click=${this.generate}
            ?disabled=${this.busy || !this.list.length}
          >
            ${this.busy ? "Drafting…" : "Draft"}
          </button>
        </div>
      </section>
    `;
  }
}

customElements.define("guided-card-form", GuidedCardForm);

declare global {
  interface HTMLElementTagNameMap {
    "guided-card-form": GuidedCardForm;
  }
}
