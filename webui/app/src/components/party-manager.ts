import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { selectDraft, commitGroup } from "../state/drafts";
import { toast } from "../state/toast";
import { characterAvatarURL } from "../state/entity-images";
import type {
  Character,
  ChatTurn,
  Connection,
  PartyConfig,
  PartyJob,
  PartyMember,
  PartySettings,
  DraftState,
} from "../api/types";
import { parseRoute } from "../router";
import { connections, connectionsFor } from "../state/connections";
import {
  chatPartyPatch,
  partyDraftFor,
  settingsDraft,
  triggerConfig,
  triggerDraft,
  triggerSummary,
} from "../state/party";
import type { TriggerDraft, PartySettingsDraft } from "../state/party";
import "./draft-carousel";
import "./rich-text";
import "./ui-popover";
import "./virtual-list";
import "./ui-tabs";
import "./ui-select";
import "./party-settings-form";
import "./character-picker";
import "./party-trigger-modal";
import "./entity-avatar";
import type { TabItem } from "./ui-tabs";
import type { SelectChangeDetail, SelectOption } from "./ui-select";
import { confirmAction } from "./prompt-dialog";
import { errorMessage } from "../api/errors";

type PartyTab = "party" | "create" | "settings";

// Party Manager: roster state, live party jobs, per-member swipes, and
// party generation settings. REST + SSE (store) only.
export class PartyManager extends LitElement {
  static properties = {
    _roster: { state: true },
    _settings: { state: true },
    _jobs: { state: true },
    _drafts: { state: true },
    _active: { state: true },
    _error: { state: true },
    _connections: { state: true },
    _tab: { state: true },
    _triggerMember: { state: true },
    _triggerDraft: { state: true },
    _settingsDraft: { state: true },
    _turns: { state: true },
    _readTurn: { state: true },
    _readAnchor: { attribute: false },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: var(--space-2);
        overflow: hidden;
        height: 100%;
        min-height: 0;
        font-size: var(--font-label);
        border-right: 1px solid var(--border);
        min-width: 0;
      }
      h3 {
        margin: 0;
        font-size: calc(var(--font-label) + 1px);
      }
      .panel-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .member {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px;
        background: var(--panel);
        min-width: 0;
      }
      .member.active {
        border-color: var(--accent);
      }
      .member.generating {
        border-color: var(--accent);
        box-shadow: 0 0 0 1px var(--accent);
      }
      .member .top {
        display: flex;
        gap: 5px;
        align-items: center;
        cursor: pointer;
        min-width: 0;
      }
      .member .top .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .member .top .meta {
        flex: 0 0 auto;
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
        max-width: 45%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .member-actions {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        flex-wrap: wrap;
        margin-top: 4px;
      }
      .member-actions button {
        font-size: calc(var(--font-hint) - 1px);
        padding: 0 5px;
        line-height: 17px;
      }
      .member .persona {
        display: grid;
        gap: 2px;
        min-width: 0;
        margin-top: 4px;
      }
      .member .persona label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        display: inline-block;
      }
      .dot.on {
        background: #6fbf73;
      }
      .dot.off {
        background: var(--muted);
      }
      .muted {
        color: var(--muted);
      }
      .error {
        color: var(--danger);
      }
      .row {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        flex-wrap: wrap;
        min-width: 0;
      }
      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 2px 4px;
        width: 100%;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
      }
      input[type="checkbox"] {
        width: auto;
      }
      textarea {
        min-height: 3em;
        resize: vertical;
      }
      details {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px;
      }
      summary {
        cursor: pointer;
      }
      .job {
        font-size: var(--font-hint);
        color: var(--accent);
        white-space: pre-wrap;
        max-height: 7em;
        overflow-y: auto;
      }
      .top-actions {
        display: flex;
        gap: var(--space-1);
        align-items: center;
      }
      .top-actions .icon {
        padding: 0 6px;
        font-size: var(--font-body);
        line-height: 1.4;
      }
      .settings-inline {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        min-width: 0;
      }
      .committed {
        border-top: 1px solid var(--border);
        padding-top: 6px;
        display: grid;
        gap: var(--space-1);
      }
      .committed-head {
        display: flex;
        align-items: baseline;
        gap: 6px;
      }
      .committed-head h4 {
        margin: 0;
        font-size: var(--font-label);
        flex: 1;
      }
      .committed-row {
        display: grid;
        grid-template-columns: minmax(64px, 25%) 1fr;
        gap: 6px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 4px 6px;
        cursor: pointer;
        min-width: 0;
      }
      .committed-row:hover {
        border-color: var(--accent);
      }
      .committed-name {
        color: var(--muted);
        font-size: var(--font-hint);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .committed-text {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .read-head {
        display: flex;
        align-items: baseline;
        gap: 6px;
        margin-bottom: 6px;
      }
      .read-head strong {
        font-size: var(--font-label);
      }
      .read-head .spacer {
        flex: 1;
      }
      .read-body {
        max-height: 50vh;
        overflow: auto;
      }
      @media (max-width: 780px) {
        .top-actions {
          display: none;
        }
      }
    `,
  ];

  declare _roster: PartyMember[];
  declare _settings: PartySettings | null;
  declare _jobs: Record<number, PartyJob>;
  declare _drafts: Record<string, DraftState>;
  declare _active: number;
  declare _error: string;
  declare _connections: Connection[];
  declare _tab: PartyTab;
  declare _triggerMember: number | null;
  declare _triggerDraft: TriggerDraft | null;
  declare _settingsDraft: PartySettingsDraft | null;
  declare _turns: ChatTurn[];
  declare _readTurn: ChatTurn | null;
  declare _readAnchor: HTMLElement | null;
  private unsubscribe?: () => void;
  private unsubscribeConnections?: () => void;
  private windowMode = parseRoute().windowKind !== null;

  connectedCallback(): void {
    super.connectedCallback();
    this._roster = store.partyRoster;
    this._settings = store.partySettings;
    this._jobs = store.partyJobs;
    this._drafts = store.drafts;
    this._active = store.activePartyMember;
    this._error = "";
    this._connections = [];
    this._tab = "party";
    this._triggerMember = null;
    this._triggerDraft = null;
    this._settingsDraft = null;
    this._turns = [];
    this._readTurn = null;
    this._readAnchor = null;
    this.unsubscribe = store.subscribe(() => this.sync());
    this.unsubscribeConnections = connections.subscribe((list) => {
      this._connections = connectionsFor(list, "chat");
    });
    this.sync();
    void store.refreshCharacters();
    void store.refreshDrafts();
    window.addEventListener("focus", this.onWindowFocus);
  }

  private onWindowFocus = (): void => {
    if (store.activeChatId === null) return;
    void store.refreshDrafts();
  };

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeConnections?.();
    window.removeEventListener("focus", this.onWindowFocus);
    super.disconnectedCallback();
  }

  private sync(): void {
    this._roster = store.partyRoster;
    this._settings = store.partySettings;
    this._jobs = store.partyJobs;
    this._drafts = store.drafts;
    this._active = store.activePartyMember;
    this._turns = store.turns;
  }

  /** Where party text is read; the panel honors it for swipes/committed text. */
  private displayMode(): "panel" | "last-reply" | "both" {
    return this._settings?.display ?? "both";
  }

  private memberConfig(member: PartyMember): PartyConfig {
    return member.config ?? {};
  }

  private triggerSummaryLabel(member: PartyMember): string {
    return triggerSummary(this.memberConfig(member));
  }

  private memberPresent(cfg: PartyConfig): boolean {
    return cfg.state?.present !== false;
  }

  private jobState(memberId: number): string {
    return this._jobs[memberId]?.state ?? "idle";
  }

  private async toggle(member: PartyMember): Promise<void> {
    if (!store.activeChatId) return;
    const cfg = { ...this.memberConfig(member), enabled: !(this.memberConfig(member).enabled ?? true) };
    await api.chats.updateParty(store.activeChatId, member.id, member.persona, cfg);
    await store.refreshParty();
  }

  private async removeMember(member: PartyMember): Promise<void> {
    if (!store.activeChatId || !(await confirmAction(
      "Remove party member",
      `Remove ${store.memberName(member.id)} from the party?`,
      true,
      "Remove",
    ))) return;
    await api.chats.removeParty(store.activeChatId, member.id);
    await store.refreshParty();
  }

  private openTriggers(member: PartyMember): void {
    this._triggerDraft = triggerDraft(this.memberConfig(member));
    this._triggerMember = member.id;
    void this.loadConnections();
  }

  private closeTriggers(): void {
    this._triggerMember = null;
    this._triggerDraft = null;
  }

  private triggerMember(): PartyMember | null {
    if (this._triggerMember === null) return null;
    return this._roster?.find((member) => member.id === this._triggerMember) ?? null;
  }

  private async saveTriggers(e: CustomEvent<TriggerDraft>): Promise<void> {
    const member = this.triggerMember();
    const chatId = store.activeChatId;
    if (!member || !chatId) return;
    const cfg = triggerConfig(this.memberConfig(member), e.detail);
    try {
      await api.chats.updateParty(chatId, member.id, member.persona, cfg);
      await store.refreshParty();
      this.closeTriggers();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async setPresent(member: PartyMember, present: boolean): Promise<void> {
    if (!store.activeChatId) return;
    const cfg = this.memberConfig(member);
    const config = { ...cfg, state: { ...(cfg.state ?? {}), present } };
    await api.chats.updateParty(store.activeChatId, member.id, member.persona, config);
    await store.refreshParty();
  }

  private personaOptions(personas: Character[]): SelectOption[] {
    return [
      { key: 0, label: "original user (no persona)", keywords: ["user", "none"] },
      ...personas.map((character) => ({
        key: character.id,
        label: displayName(character.name),
        meta: character.note || undefined,
        keywords: character.tags ?? [],
      })),
    ];
  }

  /** Row 0 may be edited to a character or reset to the user placeholder. */
  private async setPersona(member: PartyMember, persona: number): Promise<void> {
    if (!store.activeChatId) return;
    try {
      await api.chats.updateParty(store.activeChatId, member.id, persona, this.memberConfig(member));
      await store.refreshParty();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async restoreUserSlot(): Promise<void> {
    if (!store.activeChatId) return;
    try {
      await api.chats.updateParty(store.activeChatId, 0, 0, {});
      await store.refreshParty();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async loadConnections(): Promise<void> {
    await connections.reload();
  }

  private async saveSettings(): Promise<void> {
    const chatId = store.activeChatId;
    const draft = this._settingsDraft;
    if (!chatId || !draft) return;
    try {
      const info = await api.chats.updateSettings(chatId, { party: chatPartyPatch(draft) });
      store.setChatInfo(info);
      this._settingsDraft = null;
      this._error = "";
      toast("party settings saved", "success");
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private cancelSettings(): void {
    this._settingsDraft = null;
    this._tab = "party";
  }

  private onKey(e: KeyboardEvent): void {
    if (!this._roster?.length) return;
    const ids = this._roster.map((m) => m.id);
    const current = ids.indexOf(store.activePartyMember);
    if (e.key === "ArrowDown" || e.key === "Tab" && !e.shiftKey) {
      const next = ids[(current + 1 + ids.length) % ids.length];
      store.setActivePartyMember(next);
      e.preventDefault();
    } else if (e.key === "ArrowUp" || e.key === "Tab" && e.shiftKey) {
      const prev = ids[(current - 1 + ids.length) % ids.length];
      store.setActivePartyMember(prev);
      e.preventDefault();
    } else if (e.key === "Enter") {
      const member = this._roster.find((m) => m.id === store.activePartyMember);
      if (member && member.id !== 0) this.openTriggers(member);
      e.preventDefault();
    }
  }

  private partyDraft(memberId: number): DraftState | null {
    return partyDraftFor(this._drafts, memberId);
  }

  // Party display mode (panel | last-reply | both) decides where party text is
  // read. Grouped regeneration of consecutive party replies is deferred (D-084).
  private renderSwipe(memberId: number) {
    // last-reply mode makes the tail the one place to read/swipe party text.
    if (this.displayMode() === "last-reply") return null;
    const draft = this.partyDraft(memberId);
    if (!draft) return null;
    return html`
      <draft-carousel
        .draft=${draft}
        .text=${draft.variants[draft.index] ?? ""}
        @select=${(e: CustomEvent<number>) => this.selectSwipe(draft, e.detail)}
        @commit=${() => this.commit(draft)}
      ></draft-carousel>
    `;
  }

  private async selectSwipe(draft: DraftState, index: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    await selectDraft(chatId, draft.draft_key, index);
  }

  private async commit(draft: DraftState): Promise<void> {
    if (!store.activeChatId) return;
    await commitGroup(store.activeChatId, draft.group_id, true);
  }

  private renderMember(member: PartyMember) {
    const cfg = this.memberConfig(member);
    const enabled = cfg.enabled ?? true;
    const present = this.memberPresent(cfg);
    const name = store.memberName(member.id);
    const isUserSlot = member.id === 0;
    const job = this._jobs[member.id];
    const active = this._active === member.id;
    const personas = store.characters.filter((c) => c.persona || c.id === member.persona);
    const avatar = store.characters.find((c) => c.id === member.persona);
    return html`
      <div
        class="member ${active ? "active" : ""} ${job?.state === "generating" ? "generating" : ""}"
        tabindex="0"
        @click=${() => store.setActivePartyMember(member.id)}
      >
        <div class="top">
          <span class="dot ${enabled ? "on" : "off"}"></span>
          <entity-avatar .src=${avatar ? characterAvatarURL(avatar.id, avatar.images) : ""} .name=${name} .size=${26}></entity-avatar>
          <span class="name">${name}${isUserSlot ? html`<span class="muted"> (user)</span>` : null}</span>
          <span class="meta">${isUserSlot ? "user slot" : this.triggerSummaryLabel(member)} · ${this.jobState(member.id)}</span>
        </div>
        ${isUserSlot
          ? html`<div class="persona">
              <label>user persona
                <ui-select
                  .items=${this.personaOptions(personas)}
                  .value=${member.persona}
                  placeholder="original user (no persona)"
                  searchable
                  virtual
                  row-height="30"
                  menu-height="260"
                  empty-text="Original user only"
                  @change=${(e: CustomEvent<SelectChangeDetail>) =>
                    this.setPersona(member, Number(e.detail.key) || 0)}
                ></ui-select>
                ${personas.some((c) => c.persona)
                  ? null
                  : html`<span class="muted">No self personas. Mark a character as self persona in the library.</span>`}
              </label>
            </div>`
          : null}
        ${job && !(this.partyDraft(member.id)?.total)
          ? html`<div class="job" title=${job.text ?? ""}>${job.state}${job.text ? html` · ${job.text}` : ""}</div>`
          : null}
        ${this.renderSwipe(member.id)}
        <div class="member-actions">
          ${isUserSlot
            ? null
            : html`<button
                class="icon"
                title="Generate this member's reaction now (bypasses triggers)"
                ?disabled=${job?.state === "generating"}
                @click=${(e: Event) => {
                  e.stopPropagation();
                  this.generateMember(member);
                }}
              >⚡</button>`}
          ${isUserSlot
            ? null
            : html`<button
                title="Adjust this member's concurrent triggers"
                @click=${(e: Event) => {
                  e.stopPropagation();
                  this.openTriggers(member);
                }}
              >⚙ triggers</button>`}
          ${isUserSlot
            ? null
            : html`<button
                @click=${(e: Event) => {
                  e.stopPropagation();
                  void this.toggle(member);
                }}
              >${enabled ? "disable" : "enable"}</button>`}
          ${isUserSlot
            ? null
            : html`<button
                @click=${(e: Event) => {
                  e.stopPropagation();
                  void this.setPresent(member, !present);
                }}
              >${present ? "offstage" : "onstage"}</button>`}
          <button
            @click=${(e: Event) => {
              e.stopPropagation();
              void this.removeMember(member);
            }}
          >remove</button>
        </div>
      </div>
    `;
  }

  /** Asks the shell to generate one member's reaction out of turn. */
  private generateMember(member: PartyMember): void {
    if (member.id === 0) return;
    this.dispatchEvent(
      new CustomEvent("generate-party", {
        detail: { member: member.id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** Recent committed party turns, shown when the panel is a reading surface. */
  private renderCommitted() {
    if (this.displayMode() === "last-reply") return null;
    const recent = this._turns
      .filter((turn) => turn.role === "assistant" && (turn.member ?? 0) > 0)
      .slice(-6)
      .reverse();
    if (recent.length === 0) return null;
    return html`
      <div class="committed">
        <div class="committed-head">
          <h4>Committed</h4>
          <span class="muted">${recent.length} recent</span>
        </div>
        ${recent.map(
          (turn) => html`<div
            class="committed-row"
            title="Open the full turn text"
            @click=${(e: MouseEvent) => {
              this._readAnchor = e.currentTarget as HTMLElement;
              this._readTurn = turn;
            }}
          >
            <span class="committed-name">${store.memberName(turn.member ?? 0)}</span>
            <span class="committed-text">${turn.text}</span>
          </div>`,
        )}
      </div>
      <ui-popover
        .open=${this._readTurn !== null}
        .anchor=${this._readAnchor}
        placement="bottom-end"
        label=${this._readTurn ? `Turn ${this._readTurn.id}` : "Party turn"}
        @popover-close=${() => {
          this._readTurn = null;
          this._readAnchor = null;
        }}
      >
        ${this._readTurn
          ? html`
              <div class="read-head">
                <strong>${store.memberName(this._readTurn.member ?? 0)}</strong>
                <span class="muted">#${this._readTurn.id}</span>
                <span class="spacer"></span>
                <button
                  class="ghost"
                  @click=${() => {
                    this._readTurn = null;
                    this._readAnchor = null;
                  }}
                >close</button>
              </div>
              <div class="read-body"><rich-text .text=${this._readTurn.text}></rich-text></div>
            `
          : null}
      </ui-popover>
    `;
  }

  private tabs(): TabItem[] {
    return [
      { id: "party", label: "Party" },
      { id: "create", label: "Create / Import" },
      { id: "settings", label: "Party Settings" },
    ];
  }

  private renderSettingsForm(s: PartySettings) {
    const overrides =
      (store.chatInfo?.party_overrides as Record<string, unknown> | undefined) ?? {};
    const draft = this._settingsDraft ?? settingsDraft(overrides, s);
    return html`
      <party-settings-form
        mode="chat"
        .draft=${draft}
        .effective=${s}
        .connections=${this._connections}
        .pacingOptions=${s.universe_generation.party.pacing.select}
        @draft-change=${(e: CustomEvent<PartySettingsDraft>) => (this._settingsDraft = e.detail)}
        @save=${this.saveSettings}
        @cancel=${this.cancelSettings}
        @reload-connections=${() => void this.loadConnections()}
      ></party-settings-form>
    `;
  }

  private renderSettingsTab(s: PartySettings) {
    return html`
      <div class="settings-inline">
        <h3>Party settings</h3>
        ${this.renderSettingsForm(s)}
      </div>
    `;
  }

  private renderTriggerModal() {
    const member = this.triggerMember();
    if (!member || !this._triggerDraft) return null;
    return html`
      <party-trigger-modal
        .name=${store.memberName(member.id)}
        .draft=${this._triggerDraft}
        .connections=${this._connections}
        @save=${this.saveTriggers}
        @close=${this.closeTriggers}
        @reload-connections=${() => void this.loadConnections()}
      ></party-trigger-modal>
    `;
  }

  private renderRoster() {
    return html`
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div @keydown=${this.onKey}>
        ${this._roster?.length
          ? this._roster.map((m) => this.renderMember(m))
          : html`<div class="muted">No party members. Add one from Create / Import.</div>`}
        ${this._roster && !this._roster.some((m) => m.id === 0)
          ? html`<button @click=${this.restoreUserSlot}>restore user slot</button>`
          : null}
      </div>
    `;
  }

  render() {
    const s = this._settings;
    const tab: PartyTab = this._tab;
    return html`
      <div class="row">
        <h3 style="margin-right:auto">Party</h3>
        <div class="top-actions">
          <button
            class="icon"
            title="Generate party reactions out of turn"
            @click=${() =>
              this.dispatchEvent(new CustomEvent("generate-party", { detail: { member: 0 }, bubbles: true, composed: true }))}
          >⚡</button>
          ${this.windowMode
            ? null
            : html`<button
                class="icon"
                title="Pop out party"
                @click=${() => this.dispatchEvent(new CustomEvent("open-party-window", { bubbles: true, composed: true }))}
              >⤴</button>`}
        </div>
      </div>
      <ui-tabs
        .tabs=${this.tabs()}
        .active=${tab}
        @tab-change=${(e: CustomEvent<string>) => {
          this._tab = e.detail as PartyTab;
          if (this._tab === "settings") void this.loadConnections();
        }}
      ></ui-tabs>
      <div class="panel-body">
        ${tab === "party" ? this.renderRoster() : null}
        ${tab === "party" ? this.renderCommitted() : null}
        ${tab === "create" ? html`<character-picker></character-picker>` : null}
        ${tab === "settings" && s ? this.renderSettingsTab(s) : null}
      </div>
      ${this.renderTriggerModal()}
    `;
  }
}

// Character picker: search/select any profile character, quick create, or
// import a universe card, then add it to the party.

customElements.define("party-manager", PartyManager);
