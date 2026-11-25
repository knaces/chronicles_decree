import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type { Connection, GuidedCardResult } from "../../api/types";
import {
  connectionOptions,
  connections,
  connectionsFor,
} from "../../state/connections";
import "../ui/ui-select";
import "../ui/ui-dialog";

/**
 * One-shot guided character draft: brief + chat connection -> validated JSON.
 * Nothing is saved here; the host loads the result into its editor. The
 * universe shell uses `guided-universe-step` inside the stepper wizard.
 */
export class GuidedCardForm extends LitElement {
  static properties = {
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
        display: contents;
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
        width: 100%;
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
        white-space: pre-wrap;
      }
    `,
  ];

  declare brief: string;
  declare connection: string;
  declare list: Connection[];
  declare busy: boolean;
  declare error: string;
  private unsubscribe?: () => void;

  constructor() {
    super();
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
  }

  disconnectedCallback(): void {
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
      const result = await api.guided.card("character", this.brief, connectionId);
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
    const options = connectionOptions(this.list, {
      head: [
        {
          key: "0",
          label: this.list.length
            ? "Choose a chat connection…"
            : "No chat connections — add one in Settings → Connections",
        },
      ],
      meta: ["type", "model"],
    });
    return html`
      <ui-dialog
        .open=${true}
        heading="Draft a character"
        width="min(560px, 92vw)"
        .busy=${this.busy}
        @dialog-close=${this.close}
      >
        <p>
          Describe the character. The model drafts a reusable sheet; you review everything in the
          editor before saving.
        </p>
        <label class="field">
          <span>Brief</span>
          <textarea
            .value=${this.brief}
            placeholder="A retired stage magician who now runs a laundromat and recognizes everyone's lies…"
            @input=${(e: Event) => (this.brief = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
        </label>
        <label class="field">
          <span>Chat connection</span>
          <ui-select
            .items=${options}
            .value=${this.connection}
            searchable
            @change=${(e: CustomEvent<{ key: string | number }>) =>
              (this.connection = String(e.detail.key))}
          ></ui-select>
        </label>
        ${this.error ? html`<div class="error">${this.error}</div>` : null}
        <div slot="footer" class="actions">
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
      </ui-dialog>
    `;
  }
}

customElements.define("guided-card-form", GuidedCardForm);

declare global {
  interface HTMLElementTagNameMap {
    "guided-card-form": GuidedCardForm;
  }
}
