import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles } from "./styles";
import type { Connection, PartySettings } from "../api/types";
import type { PartySettingsDraft } from "../state/party";
import "./ui-toggle";

// Shared party-settings editor for the profile defaults and the per-chat
// override panel. The owner supplies the draft + effective settings and
// persists the emitted values, so the two editors cannot drift.
//
// Events: `draft-change` (CustomEvent<PartySettingsDraft>), `save`, `cancel`,
// `reload-connections`.
export class PartySettingsForm extends LitElement {
  static properties = {
    draft: { attribute: false },
    effective: { attribute: false },
    connections: { attribute: false },
    pacingOptions: { attribute: false },
    mode: { type: String },
  };

  static styles = [
    sharedStyles,
    formStyles,
    css`
      form {
        display: grid;
        gap: 10px;
      }
      section {
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px 10px;
        display: grid;
        gap: 8px;
      }
      h4 {
        margin: 0;
        font-size: 13px;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      label.row,
      label.check {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .universe-field {
        display: grid;
        gap: 6px;
      }
      .actions {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
      }
      @media (max-width: 780px) {
        .grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  declare draft: PartySettingsDraft;
  declare effective: PartySettings | null;
  declare connections: Connection[];
  declare pacingOptions: string[];
  declare mode: "profile" | "chat";

  constructor() {
    super();
    this.effective = null;
    this.connections = [];
    this.pacingOptions = [];
    this.mode = "chat";
  }

  private patchDraft(patch: Partial<PartySettingsDraft>): void {
    this.dispatchEvent(
      new CustomEvent<PartySettingsDraft>("draft-change", {
        detail: { ...this.draft, ...patch },
      }),
    );
  }

  private appendPlaceholder(): string {
    return this.mode === "profile"
      ? "appended to the defaults.json base"
      : "append on top of base/profile";
  }

  private connectionSelect(
    value: number,
    onChange: (id: number) => void,
    inheritLabel: string,
  ) {
    const known = this.connections.some((c) => c.id === value);
    return html`
      <select @change=${(e: Event) => onChange(Number((e.target as HTMLSelectElement).value) || 0)}>
        <option value="0" ?selected=${value === 0}>${inheritLabel}</option>
        ${this.connections.map(
          (c) => html`<option value=${String(c.id)} ?selected=${c.id === value}>${c.name}</option>`,
        )}
        ${value > 0 && !known
          ? html`<option value=${String(value)} ?selected=${true}>connection #${value} (not loaded — reload)</option>`
          : null}
      </select>
    `;
  }

  private promptField(
    label: string,
    value: string,
    onChange: (text: string) => void,
    effectiveHint?: string,
  ) {
    return html`
      <label>${label}
        <textarea
          placeholder=${this.appendPlaceholder()}
          .value=${value}
          @change=${(e: Event) => onChange((e.target as HTMLTextAreaElement).value)}
        ></textarea>
        ${effectiveHint !== undefined ? html`<span class="muted">${effectiveHint}</span>` : null}
      </label>
    `;
  }

  private wrapFields(headerKey: "user_header" | "party_header", footerKey: "user_footer" | "party_footer", finalKey: "user_final" | "party_final", finalLabel: string) {
    return html`
      ${this.promptField("header", this.draft[headerKey], (text) => this.patchDraft({ [headerKey]: text } as Partial<PartySettingsDraft>))}
      ${this.promptField("footer", this.draft[footerKey], (text) => this.patchDraft({ [footerKey]: text } as Partial<PartySettingsDraft>))}
      ${this.promptField(finalLabel, this.draft[finalKey], (text) => this.patchDraft({ [finalKey]: text } as Partial<PartySettingsDraft>))}
    `;
  }

  render() {
    const d = this.draft;
    const chat = this.mode === "chat";
    return html`
      <form @submit=${(e: Event) => {
        e.preventDefault();
        this.dispatchEvent(new CustomEvent("save"));
      }}>
        <section>
          <h4>General</h4>
          <ui-toggle
            label="party enabled"
            .checked=${d.enabled}
            @change=${(e: CustomEvent<boolean>) => this.patchDraft({ enabled: e.detail })}
          ></ui-toggle>
          <div class="grid">
            <label>party response
              <select
                .value=${d.party_response}
                @change=${(e: Event) => this.patchDraft({ party_response: (e.target as HTMLSelectElement).value as PartySettings["party_response"] })}
              >
                <option value="grouped">grouped</option>
                <option value="individual">individual (concurrent)</option>
                <option value="individual-turn">individual (turn based)</option>
              </select>
            </label>
            <label>universe response
              <select
                .value=${d.universe_response}
                @change=${(e: Event) => this.patchDraft({ universe_response: (e.target as HTMLSelectElement).value as PartySettings["universe_response"] })}
              >
                <option value="user">user</option>
                <option value="grouped">grouped</option>
                <option value="individual">individual</option>
              </select>
            </label>
            <label>sort
              <select
                .value=${d.sort}
                @change=${(e: Event) => this.patchDraft({ sort: (e.target as HTMLSelectElement).value as PartySettings["sort"] })}
              >
                <option value="position">position</option>
                <option value="random">random</option>
              </select>
            </label>
            <label>party text shown in
              <select
                .value=${d.display}
                @change=${(e: Event) => this.patchDraft({ display: (e.target as HTMLSelectElement).value as PartySettings["display"] })}
              >
                <option value="both">both (panel + last reply)</option>
                <option value="panel">party panel</option>
                <option value="last-reply">last reply only</option>
              </select>
            </label>
            <label>group connection
              <select
                .value=${d.group_connection}
                @change=${(e: Event) => this.patchDraft({ group_connection: (e.target as HTMLSelectElement).value as PartySettings["group_connection"] })}
              >
                <option value="party">party</option>
                <option value="chat">chat</option>
              </select>
            </label>
            ${chat
              ? html`<label>single response connection
                  ${this.connectionSelect(
                    d.response_connection,
                    (id) => this.patchDraft({ response_connection: id }),
                    "inherit profile",
                  )}
                </label>
                <label>group generation connection
                  ${this.connectionSelect(
                    d.generation_connection,
                    (id) => this.patchDraft({ generation_connection: id }),
                    "inherit profile",
                  )}
                </label>`
              : null}
            <label>chain limit
              <input
                type="number"
                min="1"
                max="32"
                .value=${String(d.chain_limit)}
                @change=${(e: Event) => this.patchDraft({ chain_limit: Number((e.target as HTMLInputElement).value) || 4 })}
              />
            </label>
          </div>
          ${chat
            ? html`<div class="row">
                <button type="button" @click=${() => this.dispatchEvent(new CustomEvent("reload-connections"))}>
                  ↻ reload connections
                </button>
              </div>`
            : null}
        </section>

        <section>
          <h4>Party generation</h4>
          <details>
            <summary>single member <span class="muted">(append to the default prompt)</span></summary>
            ${this.promptField("single instruction", d.single, (text) => this.patchDraft({ single: text }))}
            ${this.promptField("post instruction", d.party_post, (text) => this.patchDraft({ party_post: text }))}
          </details>
          <details>
            <summary>grouped members <span class="muted">(append to the default prompt)</span></summary>
            ${this.promptField("group instruction", d.group, (text) => this.patchDraft({ group: text }))}
          </details>
        </section>

        <section>
          <h4>Universe generation</h4>
          <ui-toggle
            label="include volatile state notes in party reactions"
            .checked=${d.universe_state_notes}
            @change=${(e: CustomEvent<boolean>) => this.patchDraft({ universe_state_notes: e.detail })}
          ></ui-toggle>
          <div class="grid">
            <label>party pacing
              <select
                .value=${String(d.pacing_index)}
                @change=${(e: Event) => this.patchDraft({ pacing_index: Number((e.target as HTMLSelectElement).value) || 0 })}
              >
                ${this.pacingOptions.map(
                  (option, index) => html`<option value=${String(index)} ?selected=${index === d.pacing_index}>${option}</option>`,
                )}
              </select>
            </label>
            <label>universe party-response connection
              ${this.connectionSelect(
                d.universe_party_connection,
                (id) => this.patchDraft({ universe_party_connection: id }),
                "inherit chat connection",
              )}
            </label>
          </div>
          <details>
            <summary>user reply <span class="muted">(main scene)</span></summary>
            ${this.wrapFields("user_header", "user_footer", "user_final", "final instruction (empty disables)")}
          </details>
          <details>
            <summary>party reaction <span class="muted">(separate universe → party calls)</span></summary>
            ${this.wrapFields("party_header", "party_footer", "party_final", "final instruction")}
            ${this.promptField("post instruction", d.party_post_instruct, (text) => this.patchDraft({ party_post_instruct: text }))}
          </details>
        </section>

        <div class="actions">
          <button type="submit">save</button>
          <button type="button" @click=${() => this.dispatchEvent(new CustomEvent("cancel"))}>cancel</button>
        </div>
      </form>
    `;
  }
}

customElements.define("party-settings-form", PartySettingsForm);
