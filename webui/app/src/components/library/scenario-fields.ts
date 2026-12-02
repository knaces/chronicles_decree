import { LitElement, css, html } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import "../ui/ui-help";
import "./instruction-scope";
import type { UniverseScenario } from "../../api/types";

/**
 * The scenario body fields, shared by the normal scenario row and the guided
 * review step. The row keeps its compact name/note header and passes
 * `hide-identity`; the review shows the identity fields too.
 */
export class ScenarioFields extends LitElement {
  static properties = {
    value: { attribute: false },
    hideIdentity: { type: Boolean, attribute: "hide-identity" },
    hideGreetings: { type: Boolean, attribute: "hide-greetings" },
    hideScope: { type: Boolean, attribute: "hide-scope" },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
      }
      .messages {
        display: grid;
        gap: 6px;
      }
      .messages[hidden] {
        display: none;
      }
      .message {
        display: flex;
        gap: 6px;
        align-items: flex-start;
      }
      .message textarea {
        flex: 1;
        min-width: 0;
      }
    `,
  ];

  declare value: UniverseScenario;
  declare hideIdentity: boolean;
  declare hideGreetings: boolean;
  declare hideScope: boolean;

  constructor() {
    super();
    this.value = { name: "" };
    this.hideIdentity = false;
    this.hideGreetings = false;
    this.hideScope = false;
  }

  private patch(patch: Partial<UniverseScenario>): void {
    this.dispatchEvent(
      new CustomEvent<Partial<UniverseScenario>>("scenario-change", {
        detail: patch,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private setGreeting(index: number, value: string): void {
    const messages = [...(this.value.first_messages ?? [])];
    messages[index] = value;
    this.patch({ first_messages: messages });
  }

  private addGreeting(): void {
    this.patch({ first_messages: [...(this.value.first_messages ?? []), ""] });
  }

  private removeGreeting(index: number): void {
    const messages = [...(this.value.first_messages ?? [])];
    messages.splice(index, 1);
    this.patch({ first_messages: messages });
  }

  render() {
    const item = this.value ?? { name: "" };
    return html`
      ${this.hideIdentity
        ? null
        : html`
            <label class="field">
              <span>scenario name <ui-help
                label="scenario name"
                text="Shown in the new-chat picker and Chat Settings. Names identify the scenario on the card."
              ></ui-help></span>
              <input
                placeholder="scenario name"
                .value=${item.name ?? ""}
                @input=${(e: Event) =>
                  this.patch({ name: (e.target as HTMLInputElement).value })}
              />
            </label>
            <label class="field">
              <span>note (meta only) <ui-help
                label="note (meta only)"
                text="Short description for the pickers. Never sent to the model."
              ></ui-help></span>
              <input
                placeholder="what this scenario is for"
                .value=${item.note ?? ""}
                @input=${(e: Event) =>
                  this.patch({ note: (e.target as HTMLInputElement).value })}
              />
            </label>
          `}
      <label class="field">
        <span>instruction <ui-help
          label="scenario instruction"
          text="Placed after the card instructions and promptbook supplements while this scenario is active."
        ></ui-help></span>
        <textarea
          .value=${item.instruction ?? ""}
          @input=${(e: Event) =>
            this.patch({ instruction: (e.target as HTMLTextAreaElement).value })}
        ></textarea>
      </label>
      <label class="field">
        <span>post instruction (scenario tail) <ui-help
          label="post instruction (scenario tail)"
          text="Appended near the end of the prompt (volatile block) while this scenario is active — good for tone or ending reminders."
        ></ui-help></span>
        <textarea
          .value=${item.post_instruction ?? ""}
          @input=${(e: Event) =>
            this.patch({ post_instruction: (e.target as HTMLTextAreaElement).value })}
        ></textarea>
      </label>
      ${this.hideScope
        ? null
        : html`<instruction-scope
            .value=${item.scope ?? []}
            help="Which generation surfaces this scenario's instruction and post instruction apply to. All three is the default."
            @scope-change=${(e: CustomEvent<string[]>) =>
              this.patch({ scope: e.detail })}
          ></instruction-scope>`}
      <label class="field">
        <span>image style (bias for image prompt generation) <ui-help
          label="image style"
          text="Appended to generated image prompts while this scenario is active. Leaves the text prompt untouched."
        ></ui-help></span>
        <textarea
          .value=${item.image_style ?? ""}
          @input=${(e: Event) =>
            this.patch({ image_style: (e.target as HTMLTextAreaElement).value })}
        ></textarea>
      </label>
      <div class="messages" ?hidden=${this.hideGreetings}>
        <span class="hint">first messages (greetings) <ui-help
          label="first messages"
          text="Entry greetings offered as swipeable variants when the chat opens. The selected one commits into history."
        ></ui-help></span>
        ${(item.first_messages ?? []).map(
          (message, index) => html`
            <div class="message">
              <textarea
                .value=${message}
                placeholder="greeting ${index + 1}"
                @input=${(e: Event) =>
                  this.setGreeting(index, (e.target as HTMLTextAreaElement).value)}
              ></textarea>
              <button type="button" title="remove greeting" @click=${() => this.removeGreeting(index)}>×</button>
            </div>
          `,
        )}
        <div><button type="button" @click=${this.addGreeting}>+ add greeting</button></div>
      </div>
    `;
  }
}

customElements.define("scenario-fields", ScenarioFields);

declare global {
  interface HTMLElementTagNameMap {
    "scenario-fields": ScenarioFields;
  }
}
