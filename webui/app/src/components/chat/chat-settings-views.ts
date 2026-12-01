// Presentational General tab for the chat settings panel. The element owns
// loading, saving, and the per-chat toggle maps.
import { html } from "lit";
import { displayName, scenarioLabel } from "../../api/naming";
import { connectionOptions } from "../../state/connections";
import type { ConnectionSummary, UniverseCard } from "../../api/types";
import type { PickerChangeDetail } from "../ui/ui-picker";
import type { PickItem } from "../ui/ui-pick-panel";
import { PICK_SORTS } from "../ui/ui-pick-panel";
import "../ui/ui-toggle-button";

/** State and actions the General tab reads from `chat-settings`. */
export interface GeneralHost {
  _card: UniverseCard | null;
  _name: string;
  _scenario: string;
  _connection: string;
  _connections: ConnectionSummary[];
  _instructions: Record<string, boolean>;
  _post: Record<string, boolean>;
  _promptbook: Record<string, boolean>;
  _promptRefs: string[];
  _allPrompts: string[];
  _promptNotes: Record<string, string>;
  _promptText: Record<string, string>;
  _promptPlacement: Record<string, string>;
  _promptScope: Record<string, string[]>;
  _profileRefs: string[];
  _chatRefs: string[];
  setName(value: string): void;
  setConnection(value: string): void;
  changeScenario(name: string): void;
  toggleInstruction(
    kind: "instructions" | "post_instructions" | "promptbook",
    name: string,
    next: boolean,
  ): Promise<void>;
  attachPrompt(name: string): Promise<void>;
  detachPrompt(name: string): Promise<void>;
  save(): Promise<void>;
  resetToggles(): Promise<void>;
}

export function scenarioNote(card: UniverseCard | null, scenario: string): string {
  return card?.scenarios?.find((s) => s.name === scenario)?.note ?? "";
}

/** Every profile/chat promptbook name, referenced or not. */
export function promptList(all: string[], refs: string[]): string[] {
  return Array.from(new Set([...all, ...refs])).sort((a, b) => a.localeCompare(b));
}

export function renderGeneralTab(host: GeneralHost) {
  const card = host._card;
  const note = scenarioNote(card, host._scenario);
  const names = promptList(host._allPrompts, host._promptRefs);
  const attached = names.filter((name) => host._promptRefs.includes(name));
  const unattached = names.filter((name) => !host._promptRefs.includes(name));
  const promptItems: PickItem[] = unattached.map((name) => {
    const note = (host._promptNotes[name] ?? "").trim();
    const text = (host._promptText[name] ?? "").trim();
    const placement = host._promptPlacement[name] === "post" ? "post" : "static";
    const scope = (host._promptScope[name] ?? ["user", "party", "universe"]).join("/");
    return {
      key: name,
      label: displayName(name),
      meta: note || text.slice(0, 90),
      keywords: [note, text],
      tags: [placement, scope],
      badges: [placement, scope],
    };
  });
  return html`
    <label>Chat name <ui-help
      label="chat name"
      text="Label for the chat list and header. Blank falls back to the scenario name, then the universe name."
    ></ui-help>
      <input
        .value=${host._name}
        placeholder="default: scenario or universe"
        @input=${(e: Event) => host.setName((e.target as HTMLInputElement).value)}
      />
    </label>
    <div class="grid">
      <label>Scenario <ui-help
        label="scenario"
        text="Switches the active scenario: instruction, greeting set, and image style. Changing it finalizes pending drafts and appends the new scenario's greeting at the end of the chat (an empty chat seeds it as the opening)."
      ></ui-help>
        <ui-picker
          .items=${[
            { key: "", label: "No scenario", meta: "custom setup; a blank greeting is provided" },
            ...(card?.scenarios ?? []).map((s) => ({
              key: s.name,
              label: scenarioLabel(s.name),
              meta: s.note ?? "",
            })),
          ]}
          .value=${host._scenario}
          placeholder="choose a scenario"
          searchable
          virtual
          row-height="34"
          menu-height="300"
          empty-text="No scenarios."
          no-results-text="No scenarios match."
          @change=${(e: CustomEvent<PickerChangeDetail>) => host.changeScenario(String(e.detail.key))}
        ></ui-picker>
      </label>
      <label>Connection <ui-help
        label="connection"
        text="Chat connection used for scene and party replies. Put the model, context window, and generation settings on the connection; the API row owns the endpoint and secret."
      ></ui-help>
        <ui-picker
          .items=${connectionOptions(host._connections, {
            head: [{ key: "0", label: "none" }],
            meta: ["type"],
          })}
          .value=${host._connection}
          placeholder="none"
          searchable
          virtual
          row-height="30"
          menu-height="280"
          @change=${(e: CustomEvent<PickerChangeDetail>) => host.setConnection(String(e.detail.key))}
        ></ui-picker>
      </label>
    </div>
    ${note ? html`<div class="muted">${note}</div>` : null}

    <h4>Instructions</h4>
    <div class="checks">
      ${(card?.instructions ?? []).map((ins) => {
        const required = ins.required === true;
        const checked = required || (host._instructions[ins.name] ?? ins.default_toggle ?? false);
        return required
          ? html`<span class="check">
              <span class="toggle on">required</span>
              ${ins.name}
            </span>`
          : html`<span class="check">
              <ui-toggle-button
                .checked=${checked}
                .onLabel=${"on"}
                .offLabel=${"off"}
                @change=${(e: CustomEvent<boolean>) =>
                  host.toggleInstruction("instructions", ins.name, e.detail)}
              ></ui-toggle-button>
              ${ins.name}
            </span>`;
      })}
      ${(card?.post_instructions ?? []).map((ins) => {
        const required = ins.required === true;
        const checked = required || (host._post[ins.name] ?? ins.default_toggle ?? false);
        return required
          ? html`<span class="check">
              <span class="toggle on">required</span>
              ${ins.name} (post)
            </span>`
          : html`<span class="check">
              <ui-toggle-button
                .checked=${checked}
                .onLabel=${"on"}
                .offLabel=${"off"}
                @change=${(e: CustomEvent<boolean>) =>
                  host.toggleInstruction("post_instructions", ins.name, e.detail)}
              ></ui-toggle-button>
              ${ins.name} (post)
            </span>`;
      })}
    </div>

    ${host._allPrompts.length || host._promptRefs.length
      ? html`<h4>Promptbook</h4>
          <div class="hint">
            Attached entries join this chat's prompt. Profile entries are always attached; chat
            entries can be removed. The on/off toggle mutes an attached entry for this chat
            without detaching it.
          </div>
          ${attached.length
            ? html`<div class="prompt-list">
                ${attached.map((name) => {
                  const checked = host._promptbook[name] ?? true;
                  const profileRef = host._profileRefs.includes(name);
                  const chatRef = host._chatRefs.includes(name);
                  const entryNote = (host._promptNotes[name] ?? "").trim();
                  const placement = host._promptPlacement[name] === "post" ? "post" : "static";
                  const scope = (host._promptScope[name] ?? ["user", "party", "universe"]).join("/");
                  return html`<div class="prompt-row">
                    <div class="prompt-main">
                      <span class="prompt-name">${displayName(name)}</span>
                      ${entryNote ? html`<span class="prompt-note">${entryNote}</span>` : null}
                    </div>
                    <div class="prompt-actions">
                      <ui-toggle-button
                        .checked=${checked}
                        .onLabel=${"on"}
                        .offLabel=${"off"}
                        title="Per-chat toggle"
                        @change=${(e: CustomEvent<boolean>) =>
                          host.toggleInstruction("promptbook", name, e.detail)}
                      ></ui-toggle-button>
                      <span class="badge">${profileRef ? "profile" : "chat"}</span>
                      <span class="badge">${placement}</span>
                      <span class="badge">${scope}</span>
                      ${chatRef
                        ? html`<button
                            class="link"
                            title="Remove this entry from the chat"
                            @click=${() => void host.detachPrompt(name)}
                          >remove</button>`
                        : null}
                    </div>
                  </div>`;
                })}
              </div>`
            : html`<div class="muted">No promptbook entries attached yet.</div>`}
          <h5 class="picker-title">Attach entries</h5>
          ${promptItems.length
            ? html`<pick-panel
                class="prompt-picker"
                .items=${promptItems}
                .sorts=${PICK_SORTS}
                .selectedKey=${null}
                row-height="38"
                resizable
                default-height="220"
                min-height="140"
                max-height="360"
                storage-key="promptbook-attach"
                search-placeholder="search promptbook entries (name, note, text)"
                empty-text="Every promptbook entry is attached."
                no-results-text="No matching entries."
                @activate=${(e: CustomEvent<string>) => void host.attachPrompt(e.detail)}
                .rowActions=${(item: PickItem) => html`<button
                  type="button"
                  class="link"
                  title="Attach this entry to the chat"
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    void host.attachPrompt(item.key);
                  }}
                >attach</button>`}
              ></pick-panel>`
            : html`<div class="muted">Every promptbook entry is attached.</div>`}`
      : null}

    <div class="row">
      <button @click=${host.save}>save general settings</button>
      <button title="Reset every instruction/post-instruction/promptbook toggle to the universe defaults" @click=${host.resetToggles}>
        reset toggles
      </button>
    </div>
  `;
}
