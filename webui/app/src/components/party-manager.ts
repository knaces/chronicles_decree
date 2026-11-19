import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { selectDraft, commitGroup } from "../state/drafts";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { matchesSearch } from "../state/search";
import { characterAvatarURL } from "../state/entity-images";
import type {
  Character,
  Connection,
  PartyConfig,
  PartyJob,
  PartyMember,
  PartySettings,
  PartyTurnBasis,
  DraftState,
  UniverseSummary,
} from "../api/types";
import { parseRoute } from "../router";
import { connections, connectionsFor } from "../state/connections";
import {
  chatPartyPatch,
  settingsDraft,
  triggerConfig,
  triggerDraft,
  triggerSummary,
} from "../state/party";
import type { TriggerDraft, PartySettingsDraft } from "../state/party";
import "./draft-carousel";
import "./virtual-list";
import "./ui-tabs";
import "./ui-select";
import "./party-settings-form";
import "./character-picker";
import "./entity-avatar";
import type { TabItem } from "./ui-tabs";
import type { SelectChangeDetail, SelectOption } from "./ui-select";
import { confirmAction } from "./prompt-dialog";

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
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        overflow: hidden;
        height: 100%;
        min-height: 0;
        font-size: 12px;
        border-right: 1px solid var(--border);
        min-width: 0;
      }
      h3 {
        margin: 0;
        font-size: 13px;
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
        border-radius: 6px;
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
        font-size: 10px;
        color: var(--muted);
        max-width: 45%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .member-actions {
        display: flex;
        gap: 4px;
        align-items: center;
        flex-wrap: wrap;
        margin-top: 4px;
      }
      .member-actions button {
        font-size: 10px;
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
        gap: 4px;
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
        border-radius: 4px;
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
        border-radius: 6px;
        padding: 6px;
      }
      summary {
        cursor: pointer;
      }
      .text {
        white-space: pre-wrap;
        background: var(--bg);
        border-radius: 4px;
        padding: 4px;
        max-height: 10em;
        overflow: auto;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
        gap: 4px;
        margin-top: 4px;
      }
      .grid label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .job {
        font-size: 11px;
        color: var(--accent);
        white-space: pre-wrap;
        max-height: 7em;
        overflow-y: auto;
      }
      .swipe {
        display: flex;
        gap: 4px;
        align-items: center;
        margin-top: 4px;
      }
      .top-actions {
        display: flex;
        gap: 4px;
        align-items: center;
      }
      .top-actions .icon {
        padding: 0 6px;
        font-size: 14px;
        line-height: 1.4;
      }
      .modal-overlay {
        position: fixed;
        inset: 0;
        z-index: 80;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.5);
        padding: 12px;
      }
      .modal-box {
        width: min(620px, 96vw);
        max-height: 90vh;
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 12px;
        display: grid;
        gap: 8px;
      }
      .modal-box .head {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .modal-box .head h3 {
        flex: 1;
      }
      .settings-inline {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      .settings-form {
        display: grid;
        gap: 10px;
        min-width: 0;
      }
      .settings-form section {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        display: grid;
        gap: 6px;
        min-width: 0;
      }
      .settings-form h4 {
        margin: 0;
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      .settings-form .hint {
        font-size: 10px;
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .settings-form .actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .settings-form details {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
        display: grid;
        gap: 5px;
        min-width: 0;
      }
      .settings-form details > label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .settings-form details[open] > summary {
        margin-bottom: 4px;
      }
      .settings-form > label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .universe-field {
        display: grid;
        gap: 4px;
        min-width: 0;
      }
      .universe-field > .muted {
        font-size: 11px;
      }
      .universe-field label {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      @media (max-width: 780px) {
        .top-actions {
          display: none;
        }
        .grid {
          grid-template-columns: 1fr;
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

  private async saveTriggers(e: Event): Promise<void> {
    e.preventDefault();
    const member = this.triggerMember();
    const chatId = store.activeChatId;
    if (!member || !chatId || !this._triggerDraft) return;
    const form = (e.target as HTMLFormElement).elements as unknown as Record<string, HTMLInputElement>;
    const draft: TriggerDraft = {
      turnEvery: Number(form["turnEvery"].value) || 0,
      turnBasis: form["turnBasis"].value as PartyTurnBasis,
      probability: Number(form["probability"].value) || 0,
      keywords: form["keywords"].value,
      toggleKeywords: form["toggleKeywords"].value,
      toggleActive: form["toggleActive"].checked,
      connectionId: Number(form["connectionId"].value) || 0,
    };
    const cfg = triggerConfig(this.memberConfig(member), draft);
    try {
      await api.chats.updateParty(chatId, member.id, member.persona, cfg);
      await store.refreshParty();
      this.closeTriggers();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private connectionOptions(current: number, inheritLabel = "chat connection (default)") {
    const known = this._connections.some((connection) => connection.id === current);
    return html`
      <option value="0" ?selected=${current === 0}>${inheritLabel}</option>
      ${this._connections.map(
        (connection) => html`<option value=${String(connection.id)} ?selected=${connection.id === current}>${connection.name}</option>`,
      )}
      ${current > 0 && !known
        ? html`<option value=${String(current)} ?selected=${true}>connection #${current} (not loaded — reload)</option>`
        : null}
    `;
  }

  private async reloadConnections(): Promise<void> {
    await this.loadConnections();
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
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async restoreUserSlot(): Promise<void> {
    if (!store.activeChatId) return;
    try {
      await api.chats.updateParty(store.activeChatId, 0, 0, {});
      await store.refreshParty();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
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
      this._error = err instanceof Error ? err.message : String(err);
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
    return Object.values(this._drafts).find(
      (d) => d.kind === "party" && d.owner_member === memberId && d.total > 0,
    ) ?? null;
  }

  // TODO: party display modes. Committed party turns currently disappear from
  // this panel (only live drafts are mirrored) and the full text lives in the
  // main last-reply surface. Add a profile/chat display mode
  // (panel | last-reply | both): panel mode gets swipe controls, generation
  // status, a compact context window, and a hover/click side overlay for the
  // full message; consecutive party replies should regenerate as one block.
  private renderSwipe(memberId: number) {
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
    // TODO(out-of-turn party generation): add a Generate action to
    // `.member-actions` for any enabled, onstage NPC. It should run one
    // member's individual party prompt without a main reply or universe
    // phase, and append to an open draft group or create a standalone
    // party-only group at the tail. Disable it while that member (or the main
    // turn) is generating.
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
    const draft = this._triggerDraft;
    if (!member || !draft) return null;
    return html`
      <div
        class="modal-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeTriggers();
        }}
      >
        <div class="modal-box" role="dialog" aria-label="Party member triggers">
          <div class="head">
            <h3>${store.memberName(member.id)} · triggers</h3>
            <button @click=${this.closeTriggers}>close</button>
          </div>
          <form class="settings-form" @submit=${this.saveTriggers}>
            <section>
              <h4>Turn counter</h4>
              <div class="grid">
                <label>every N turns
                  <input type="number" name="turnEvery" min="0" step="1" .value=${String(draft.turnEvery)} />
                </label>
                <label>what counts as a turn
                  <select name="turnBasis">
                    <option value="universe" ?selected=${draft.turnBasis === "universe"}>universe only</option>
                    <option value="round" ?selected=${draft.turnBasis === "round"}>full round rotation</option>
                    <option value="any" ?selected=${draft.turnBasis === "any"}>any turn</option>
                  </select>
                </label>
              </div>
              <div class="hint">0 = disabled · 1 = always · 2+ = every N turns.</div>
            </section>

            <section>
              <h4>Probability</h4>
              <label>chance per turn (%)
                <input type="number" name="probability" min="0" max="100" step="5" .value=${String(draft.probability)} />
              </label>
            </section>

            <section>
              <h4>Single-turn keywords</h4>
              <label>keywords (comma)
                <input name="keywords" placeholder="Mira, Doc, the scout" .value=${draft.keywords} />
              </label>
              <div class="hint">Fires on the turn whose text mentions one of these names or nicknames.</div>
            </section>

            <section>
              <h4>Toggled keywords</h4>
              <label>keywords (comma)
                <input name="toggleKeywords" placeholder="Mira, Doc" .value=${draft.toggleKeywords} />
              </label>
              <label class="row">
                <input type="checkbox" name="toggleActive" .checked=${draft.toggleActive} /> toggled on
              </label>
              <div class="hint">A keyword turns it on; manual off or an OFFSTAGE reply turns it off.</div>
            </section>

            <section>
              <h4>Connection</h4>
              <label>response connection
                <select name="connectionId">
                  ${this.connectionOptions(draft.connectionId)}
                </select>
              </label>
              <button type="button" @click=${this.reloadConnections}>↻ reload connections</button>
            </section>

            <div class="actions">
              <button type="submit">save triggers</button>
              <button type="button" @click=${this.closeTriggers}>cancel</button>
            </div>
          </form>
        </div>
      </div>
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
