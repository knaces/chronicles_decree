import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles, uiStyles } from "../ui/styles";
import type { Connection, PartySettings } from "../../api/types";
import type { PartySettingsDraft } from "../../state/party";
import { connectionOptions } from "../../state/connections";
import "../ui/ui-toggle";
import "../ui/ui-help";
import "../ui/ui-picker";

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
    isFieldEdited: { attribute: false },
    onResetField: { attribute: false },
    mode: { type: String },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    formStyles,
    css`
      form {
        display: grid;
        gap: 10px;
      }
      section {
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 8px 10px;
        display: grid;
        gap: var(--space-2);
      }
      h4 {
        margin: 0;
        font-size: calc(var(--font-label) + 1px);
      }
      .grid {
        display: grid;
        /* Container-agnostic: the party rail is narrow even on a wide window,
           so two fixed columns clipped the selects. Auto-fit collapses to one
           column before the controls can overflow. */
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
        gap: var(--space-2);
      }
      select,
      input,
      textarea {
        width: 100%;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-hint);
        line-height: 1.4;
      }
      details.sets {
        border-top: 1px solid var(--border);
        padding-top: 6px;
      }
      details.sets > summary {
        cursor: pointer;
        font-size: var(--font-label);
        color: var(--muted);
      }
      .universe-field {
        display: grid;
        gap: 6px;
      }
      .field-state {
        display: inline-flex;
        gap: 4px;
        align-items: center;
        margin-left: 6px;
      }
      .field-state .badge {
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 5px;
      }
      .field-state .badge.edited {
        color: var(--accent);
        border-color: var(--accent);
      }
      button.reset {
        padding: 0 5px;
        font-size: calc(var(--font-hint) - 1px);
        line-height: 17px;
      }
    `,
  ];

  declare draft: PartySettingsDraft;
  declare effective: PartySettings | null;
  declare connections: Connection[];
  declare pacingOptions: string[];
  declare mode: "profile" | "chat";
  /** Profile mode only: seed-provenance lookup and leaf reset callbacks. */
  declare isFieldEdited?: (unit: string, field: string) => boolean;
  declare onResetField?: (unit: string, field: string) => void;

  constructor() {
    super();
    this.effective = null;
    this.connections = [];
    this.pacingOptions = [];
    this.mode = "chat";
    this.isFieldEdited = undefined;
    this.onResetField = undefined;
  }

  private patchDraft(patch: Partial<PartySettingsDraft>): void {
    this.dispatchEvent(
      new CustomEvent<PartySettingsDraft>("draft-change", {
        detail: { ...this.draft, ...patch },
      }),
    );
  }

  private promptPlaceholder(): string {
    return this.mode === "profile"
      ? "full profile value; empty disables this instruction"
      : "append on top of base/profile";
  }

  private promptField(
    label: string,
    value: string,
    onChange: (text: string) => void,
    seed?: { unit: string; field: string },
  ) {
    const profile = this.mode === "profile";
    const edited = profile && seed && this.isFieldEdited
      ? this.isFieldEdited(seed.unit, seed.field)
      : false;
    return html`
      <label>${label}
        ${profile && seed && this.isFieldEdited
          ? html`<span class="field-state">
              <span class="badge ${edited ? "edited" : ""}">${edited ? "edited" : "default"}</span>
              ${edited && this.onResetField
                ? html`<button
                    type="button"
                    class="reset"
                    @click=${(e: Event) => {
                      e.preventDefault();
                      this.onResetField!(seed.unit, seed.field);
                    }}
                  >
                    reset
                  </button>`
                : null}
            </span>`
          : null}
        <textarea
          placeholder=${this.promptPlaceholder()}
          .value=${value}
          @change=${(e: Event) => onChange((e.target as HTMLTextAreaElement).value)}
        ></textarea>
      </label>
    `;
  }

  private wrapFields(
    headerKey: "user_header" | "party_header",
    footerKey: "user_footer" | "party_footer",
    finalKey: "user_final" | "party_final",
    finalLabel: string,
  ) {
    const prefix = headerKey === "user_header" ? "user" : "party";
    return html`
      ${this.promptField("header", this.draft[headerKey], (text) => this.patchDraft({ [headerKey]: text } as Partial<PartySettingsDraft>), { unit: "universe_generation", field: `${prefix}.header` })}
      ${this.promptField("footer", this.draft[footerKey], (text) => this.patchDraft({ [footerKey]: text } as Partial<PartySettingsDraft>), { unit: "universe_generation", field: `${prefix}.footer` })}
      ${this.promptField(finalLabel, this.draft[finalKey], (text) => this.patchDraft({ [finalKey]: text } as Partial<PartySettingsDraft>), { unit: "universe_generation", field: `${prefix}.final_instruct` })}
    `;
  }

  private connectionSelect(
    value: number,
    onChange: (id: number) => void,
    zeroLabel: string,
    inheritProfile = false,
  ) {
    const head = inheritProfile
      ? [
          { key: "-1", label: "inherit profile" },
          { key: "0", label: zeroLabel },
        ]
      : [{ key: "0", label: zeroLabel }];
    const options = connectionOptions(this.connections, { head, meta: ["type", "model"] });
    return html`
      <ui-picker
        .items=${options}
        .value=${String(value)}
        searchable
        virtual
        menu-height="260"
        @change=${(e: CustomEvent<{ key: string | number }>) =>
          onChange(Number(e.detail.key) || 0)}
      ></ui-picker>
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
          <ui-help
            label="party enabled"
            text="Turns the party turn engine on for this chat. Members still speak only when their triggers fire."
          ></ui-help>
          <label>trigger mode <ui-help
            label="trigger mode"
            text="Normal keeps every trigger independent. Sticky makes onstage/offstage a scene state: keyword matches bring a member back onstage, and turn-counter/probability triggers fire only while the member is onstage."
          ></ui-help>
            <select
              .value=${d.trigger_mode}
              @change=${(e: Event) => this.patchDraft({ trigger_mode: (e.target as HTMLSelectElement).value as PartySettings["trigger_mode"] })}
            >
              <option value="normal">normal (independent triggers)</option>
              <option value="sticky">sticky toggled (onstage/offstage)</option>
            </select>
          </label>
          <div class="grid">
            <label>party text shown in <ui-help
              label="party text shown in"
              text="Where party turns render: the tail carousels, the party panel, or both."
            ></ui-help>
              <select
                .value=${d.display}
                @change=${(e: Event) => this.patchDraft({ display: (e.target as HTMLSelectElement).value as PartySettings["display"] })}
              >
                <option value="both">both (panel + last reply)</option>
                <option value="panel">party panel</option>
                <option value="last-reply">last reply only</option>
              </select>
            </label>
            <label>sort <ui-help
              label="party sort"
              text="Order selected members speak in: roster position or a random order each round."
            ></ui-help>
              <select
                .value=${d.sort}
                @change=${(e: Event) => this.patchDraft({ sort: (e.target as HTMLSelectElement).value as PartySettings["sort"] })}
              >
                <option value="position">position</option>
                <option value="random">random</option>
              </select>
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
          <div class="grid primary">
            ${chat
              ? html`<label>connection <ui-help
                  label="party connection"
                  text="Connection used for party replies. One connection covers both single and grouped calls; the chat method only changes how the model is asked."
                ></ui-help>
                  ${this.connectionSelect(
                    d.generation_connection,
                    (id) => this.patchDraft({ response_connection: id, generation_connection: id, group_connection: "party" }),
                    "chat connection",
                    chat,
                  )}
                </label>`
              : null}
            <label>method <ui-help
              label="party method"
              text="grouped asks once and parses <turn> blocks; individual calls each triggered member concurrently; individual-turn picks one triggered member per round."
            ></ui-help>
              <select
                .value=${d.party_response}
                @change=${(e: Event) => this.patchDraft({ party_response: (e.target as HTMLSelectElement).value as PartySettings["party_response"] })}
              >
                <option value="grouped">grouped (one call)</option>
                <option value="individual">individual (concurrent)</option>
                <option value="individual-turn">individual (turn based)</option>
              </select>
            </label>
          </div>
          <span class="hint">
            One connection covers both single and grouped party calls; the method only changes how the
            model is asked for them.
          </span>
          <div class="grid">
            <label>chain limit <ui-help
              label="chain limit"
              text="Maximum party members that may speak in one round (1–32)."
            ></ui-help>
              <input
                type="number"
                min="1"
                max="32"
                .value=${String(d.chain_limit)}
                @change=${(e: Event) => this.patchDraft({ chain_limit: Number((e.target as HTMLInputElement).value) || 4 })}
              />
            </label>
          </div>
          <details class="sets">
            <summary>Instruction sets</summary>
            ${this.promptField("single instruction", d.single, (text) => this.patchDraft({ single: text }), { unit: "party_generation", field: "single" })}
            ${this.promptField("single sticky instruction", d.single_sticky, (text) => this.patchDraft({ single_sticky: text }), { unit: "party_generation", field: "single_sticky" })}
            ${this.promptField("group instruction", d.group, (text) => this.patchDraft({ group: text }), { unit: "party_generation", field: "group" })}
            ${this.promptField("group sticky instruction", d.group_sticky, (text) => this.patchDraft({ group_sticky: text }), { unit: "party_generation", field: "group_sticky" })}
            ${this.promptField("post instruction", d.party_post, (text) => this.patchDraft({ party_post: text }), { unit: "party_generation", field: "post_instruct" })}
            ${this.promptField("piggyback post instruction", d.party_post_piggyback, (text) => this.patchDraft({ party_post_piggyback: text }), { unit: "party_generation", field: "post_instruct_piggyback" })}
            <div class="hint">
              Sticky variants replace the top instruction when trigger mode is sticky. The piggyback post
              reinforces the turn format when the cached universe prefix pushes the top instruction down.
            </div>
          </details>
        </section>

        <section>
          <h4>Universe generation</h4>
          <div class="grid primary">
            ${chat
              ? html`<label>connection <ui-help
                  label="universe reaction connection"
                  text="Optional connection override for universe reaction calls. Inherit uses the chat connection, which keeps the prompt cache warm."
                ></ui-help>
                  ${this.connectionSelect(
                    d.universe_party_connection,
                    (id) => this.patchDraft({ universe_party_connection: id }),
                    "inherit chat connection",
                  )}
                </label>`
              : null}
            <label>method <ui-help
              label="universe response method"
              text="user writes the scene reply itself with party turns inline (no extra call); grouped makes one reaction call; individual makes one call per party message."
            ></ui-help>
              <select
                .value=${d.universe_response}
                @change=${(e: Event) => this.patchDraft({ universe_response: (e.target as HTMLSelectElement).value as PartySettings["universe_response"] })}
              >
                <option value="user">user (inline, no extra call)</option>
                <option value="grouped">grouped (one call)</option>
                <option value="individual">individual (per member)</option>
              </select>
            </label>
          </div>
          <span class="hint">
            Extra universe reaction calls after party replies. The user method writes the scene reply
            itself, so the connection and pacing only apply to grouped/individual reactions.
          </span>
          <div class="grid">
            <label>pacing <ui-help
              label="reaction pacing"
              text="Pacing instruction inserted before grouped or individual reaction prompts; it is skipped for the inline user method."
            ></ui-help>
              <ui-picker
                .items=${this.pacingOptions.map((option, index) => ({ key: String(index), label: option }))}
                .value=${String(d.pacing_index)}
                empty-text="no pacing options"
                @change=${(e: CustomEvent<{ key: string | number }>) =>
                  this.patchDraft({ pacing_index: Number(e.detail.key) || 0 })}
              ></ui-picker>
            </label>
          </div>
          <details class="sets">
            <summary>Instruction sets</summary>
            <details>
              <summary>user reply <span class="muted">(main scene)</span></summary>
              ${this.wrapFields("user_header", "user_footer", "user_final", "final instruction (empty disables)")}
            </details>
            <details>
              <summary>party reaction <span class="muted">(separate universe → party calls)</span></summary>
              ${this.wrapFields("party_header", "party_footer", "party_final", "final instruction")}
              ${this.promptField("post instruction", d.party_post_instruct, (text) => this.patchDraft({ party_post_instruct: text }), { unit: "universe_generation", field: "party.post_instruct" })}
            </details>
          </details>
        </section>

        ${chat
          ? html`<div class="actions">
              <button type="submit">save</button>
              <button type="button" @click=${() => this.dispatchEvent(new CustomEvent("cancel"))}>cancel</button>
            </div>`
          : html`<span class="hint">These are profile defaults; the Settings save action stores them.</span>`}
      </form>
    `;
  }
}

customElements.define("party-settings-form", PartySettingsForm);
