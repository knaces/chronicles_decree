import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { selectDraft, commitGroup } from "../state/drafts";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import type {
  Character,
  Connection,
  PartyConfig,
  PartyJob,
  PartyMember,
  PartySettings,
  PartyTurnBasis,
  DraftState,
} from "../api/types";
import { parseRoute } from "../router";
import { loadConnectionsFor } from "../state/connections";
import "./draft-carousel";
import "./virtual-list";
import "./ui-tabs";
import type { TabItem } from "./ui-tabs";
import { confirmAction } from "./prompt-dialog";

type PartyTab = "party" | "create" | "settings";

interface TriggerDraft {
  turnEvery: number;
  turnBasis: PartyTurnBasis;
  probability: number;
  keywords: string;
  toggleKeywords: string;
  toggleActive: boolean;
  connectionId: number;
}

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
      @media (max-width: 720px) {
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
  private unsubscribe?: () => void;
  private unsubscribeSync?: () => void;
  private refreshTimer?: ReturnType<typeof setInterval>;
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
    this.unsubscribe = store.subscribe(() => this.sync());
    this.unsubscribeSync = sync.on((msg) => {
      if (msg.type === "CONNECTIONS_CHANGED") void this.loadConnections();
    });
    window.addEventListener("focus", this.onWindowFocus);
    window.addEventListener("chronicles:connections-changed", this.onWindowFocus);
    document.addEventListener("visibilitychange", this.onWindowFocus);
    this.refreshTimer = setInterval(() => {
      if (!document.hidden) void this.loadConnections();
    }, 30_000);
    this.sync();
    void store.refreshCharacters();
    void this.loadConnections();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeSync?.();
    window.removeEventListener("focus", this.onWindowFocus);
    window.removeEventListener("chronicles:connections-changed", this.onWindowFocus);
    document.removeEventListener("visibilitychange", this.onWindowFocus);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    super.disconnectedCallback();
  }

  private onWindowFocus = (): void => {
    if (!document.hidden) void this.loadConnections();
  };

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

  private basisLabel(basis?: PartyTurnBasis): string {
    switch (basis) {
      case "universe":
        return "universe";
      case "round":
        return "round";
      default:
        return "any turn";
    }
  }

  private triggerSummary(member: PartyMember): string {
    const cfg = this.memberConfig(member);
    const triggers = cfg.triggers;
    if (!triggers) {
      switch (cfg.trigger) {
        case "probability":
          return `prob ${Math.round((cfg.probability ?? 0) * 100)}%`;
        case "round-robin":
          return "round-robin";
        case "keyword":
          return `kw: ${(cfg.keywords ?? []).join(", ")}`;
        default:
          return "always";
      }
    }
    const parts: string[] = [];
    if (triggers.turn?.every) {
      parts.push(
        triggers.turn.every === 1
          ? "always"
          : `every ${triggers.turn.every} ${this.basisLabel(triggers.turn.basis)}`,
      );
    }
    if ((triggers.probability?.chance ?? 0) > 0) {
      parts.push(`${Math.round((triggers.probability?.chance ?? 0) * 100)}%`);
    }
    if (triggers.keywords?.keywords?.length) {
      parts.push(`kw: ${triggers.keywords.keywords.slice(0, 2).join("/")}`);
    }
    if (triggers.toggle?.active) {
      parts.push("toggled on");
    } else if (triggers.toggle?.keywords?.length) {
      parts.push("toggle ready");
    }
    return parts.join(" · ") || "no triggers";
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
    const cfg = this.memberConfig(member);
    const triggers = cfg.triggers;
    let turnEvery = triggers?.turn?.every ?? 1;
    let turnBasis = triggers?.turn?.basis ?? "round";
    let probability = Math.round((triggers?.probability?.chance ?? 0) * 100);
    let keywords = (triggers?.keywords?.keywords ?? []).join(", ");
    if (!triggers) {
      switch (cfg.trigger) {
        case "probability":
          turnEvery = 0;
          probability = Math.round((cfg.probability ?? 0) * 100);
          break;
        case "keyword":
          turnEvery = 0;
          keywords = (cfg.keywords ?? []).join(", ");
          break;
        default:
          turnEvery = 1;
      }
    }
    this._triggerDraft = {
      turnEvery,
      turnBasis,
      probability,
      keywords,
      toggleKeywords: (triggers?.toggle?.keywords ?? []).join(", "),
      toggleActive: triggers?.toggle?.active ?? false,
      connectionId: cfg.connection_id ?? 0,
    };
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
    const every = Math.max(0, Math.trunc(Number(form["turnEvery"].value) || 0));
    const basis = form["turnBasis"].value as PartyTurnBasis;
    const probability = Math.min(100, Math.max(0, Number(form["probability"].value) || 0)) / 100;
    const keywords = form["keywords"].value.split(",").map((s) => s.trim()).filter(Boolean);
    const toggleKeywords = form["toggleKeywords"].value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const connectionId = Number(form["connectionId"].value) || 0;
    const cfg: PartyConfig = {
      ...this.memberConfig(member),
      triggers: {
        turn: { every, basis },
        probability: { chance: probability },
        keywords: { keywords },
        toggle: { keywords: toggleKeywords, active: form["toggleActive"].checked },
      },
    };
    delete cfg.trigger;
    delete cfg.probability;
    delete cfg.keywords;
    if (connectionId > 0) cfg.connection_id = connectionId;
    else delete cfg.connection_id;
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
    try {
      this._connections = await loadConnectionsFor("chat");
    } catch {
      this._connections = [];
    }
  }

  private rawOverride(key: string): string {
    const overrides = store.chatInfo?.party_overrides as Record<string, unknown> | undefined;
    const value = overrides?.[key];
    return value === undefined || value === null ? "" : String(value);
  }

  private rawConnection(key: string): string {
    const value = Number(this.rawOverride(key));
    return Number.isFinite(value) && value > 0 ? String(value) : "0";
  }

  private universeField(label: string, pre: string, post: string, prefix = "user") {
    const preKey = `universe_${prefix}_response_pre`;
    const postKey = `universe_${prefix}_response_post`;
    return html`
      <div class="universe-field">
        <div class="muted">${label}</div>
        <label>pre (append)
          <textarea name=${preKey} placeholder="append on top of base/profile" .value=${this.rawOverride(preKey)}></textarea>
          <span class="muted">${pre ? `effective: ${pre.slice(0, 80)}…` : "effective: none"}</span>
        </label>
        <label>post (append)
          <textarea name=${postKey} placeholder="append on top of base/profile" .value=${this.rawOverride(postKey)}></textarea>
          <span class="muted">${post ? `effective: ${post.slice(0, 80)}…` : "effective: none"}</span>
        </label>
      </div>
    `;
  }

  private async saveSettings(e: Event): Promise<void> {
    e.preventDefault();
    const chatId = store.activeChatId;
    if (!chatId) return;
    const form = (e.target as HTMLFormElement).elements as unknown as Record<string, HTMLInputElement>;
    const party = {
      enabled: form["enabled"].checked,
      party_response: form["party_response"].value as PartySettings["party_response"],
      universe_response: form["universe_response"].value as PartySettings["universe_response"],
      sort: form["sort"].value as PartySettings["sort"],
      group_connection: form["group_connection"].value as PartySettings["group_connection"],
      chain_limit: Number(form["chain_limit"].value) || 4,
      party_single_response_pre: form["party_single_response_pre"].value,
      party_single_response_post: form["party_single_response_post"].value,
      party_group_response_pre: form["party_group_response_pre"].value,
      party_group_response_post: form["party_group_response_post"].value,
      party_response_connection: Number(form["party_response_connection"].value) || 0,
      party_generation_connection: Number(form["party_generation_connection"].value) || 0,
      universe_party_response_method: {
        specialized: form["universe_specialized"].checked,
        max_history_context: Number(form["universe_max_history_context"].value) || 16000,
      },
      universe_response_party_pacing: {
        index: Number(form["universe_pacing_index"].value) || 0,
      },
      universe_user_response_pre: form["universe_user_response_pre"].value,
      universe_user_response_post: form["universe_user_response_post"].value,
      universe_singleparty_response_pre: form["universe_singleparty_response_pre"].value,
      universe_singleparty_response_post: form["universe_singleparty_response_post"].value,
      universe_groupparty_response_pre: form["universe_groupparty_response_pre"].value,
      universe_groupparty_response_post: form["universe_groupparty_response_post"].value,
    };
    try {
      const info = await api.chats.updateSettings(chatId, { party });
      store.setChatInfo(info);
      this._error = "";
      toast("party settings saved", "success");
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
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
    const cfg = this.memberConfig(member);
    const enabled = cfg.enabled ?? true;
    const present = this.memberPresent(cfg);
    const name = store.memberName(member.id);
    const isUserSlot = member.id === 0;
    const job = this._jobs[member.id];
    const active = this._active === member.id;
    const personas = store.characters.filter((c) => c.persona || c.id === member.persona);
    return html`
      <div
        class="member ${active ? "active" : ""} ${job?.state === "generating" ? "generating" : ""}"
        tabindex="0"
        @click=${() => store.setActivePartyMember(member.id)}
      >
        <div class="top">
          <span class="dot ${enabled ? "on" : "off"}"></span>
          <span class="name">${name}${isUserSlot ? html`<span class="muted"> (user)</span>` : null}</span>
          <span class="meta">${isUserSlot ? "user slot" : this.triggerSummary(member)} · ${this.jobState(member.id)}</span>
        </div>
        ${isUserSlot
          ? html`<div class="persona">
              <label>user persona
                <select
                  .value=${String(member.persona)}
                  @change=${(e: Event) =>
                    this.setPersona(member, Number((e.target as HTMLSelectElement).value) || 0)}
                >
                  <option value="0">original user (no persona)</option>
                  ${personas.map(
                    (c) => html`<option value=${String(c.id)}>${displayName(c.name)}</option>`,
                  )}
                </select>
                ${personas.some((c) => c.persona)
                  ? null
                  : html`<span class="muted">No self personas. Mark a character as self persona in the library.</span>`}
              </label>
            </div>`
          : null}
        ${job && !(this.partyDraft(member.id)?.total)
          ? html`<div class="job">${job.state}${job.text ? html` · ${job.text.slice(0, 80)}` : ""}</div>`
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

  private renderSettingsField(label: string, name: string, value: string, hint: string) {
    return html`
      <label>${label}
        <textarea name=${name} placeholder="append on top of base/profile" .value=${value}></textarea>
        <span class="hint" title=${hint}>${hint}</span>
      </label>
    `;
  }

  private renderSettingsForm(s: PartySettings) {
    return html`
      <form class="settings-form" @submit=${this.saveSettings}>
        <section>
          <h4>General</h4>
          <label class="row">
            <input type="checkbox" name="enabled" .checked=${s.enabled} /> party enabled
          </label>
          <div class="grid">
            <label>party response
              <select name="party_response">
                <option value="grouped" ?selected=${s.party_response === "grouped"}>grouped</option>
                <option value="individual" ?selected=${s.party_response === "individual"}>individual (concurrent)</option>
                <option value="individual-turn" ?selected=${s.party_response === "individual-turn"}>individual (turn based)</option>
              </select>
            </label>
            <label>universe response
              <select name="universe_response">
                <option value="user" ?selected=${s.universe_response === "user"}>user</option>
                <option value="grouped" ?selected=${s.universe_response === "grouped"}>grouped</option>
                <option value="individual" ?selected=${s.universe_response === "individual"}>individual</option>
              </select>
            </label>
            <label>sort
              <select name="sort">
                <option value="position" ?selected=${s.sort === "position"}>position</option>
                <option value="random" ?selected=${s.sort === "random"}>random</option>
              </select>
            </label>
            <label>group connection
              <select name="group_connection">
                <option value="party" ?selected=${s.group_connection === "party"}>party</option>
                <option value="chat" ?selected=${s.group_connection === "chat"}>chat</option>
              </select>
            </label>
            <label>single response connection
              <select name="party_response_connection">
                ${this.connectionOptions(Number(this.rawConnection("party_response_connection")), "inherit profile")}
              </select>
            </label>
            <label>group generation connection
              <select name="party_generation_connection">
                ${this.connectionOptions(Number(this.rawConnection("party_generation_connection")), "inherit profile")}
              </select>
            </label>
            <label>chain limit
              <input type="number" name="chain_limit" min="1" max="32" .value=${String(s.chain_limit)} />
            </label>
          </div>
          <div class="row">
            <button type="button" @click=${this.reloadConnections}>↻ reload connections</button>
          </div>
        </section>

        <section>
          <h4>Party response prompts</h4>
          <details>
            <summary>single response <span class="muted">(append to the default prompt)</span></summary>
            ${this.renderSettingsField(
              "pre",
              "party_single_response_pre",
              this.rawOverride("party_single_response_pre"),
              s.party_single_response_pre ? `effective: ${s.party_single_response_pre.slice(0, 80)}…` : "effective: none",
            )}
            ${this.renderSettingsField(
              "post",
              "party_single_response_post",
              this.rawOverride("party_single_response_post"),
              s.party_single_response_post ? `effective: ${s.party_single_response_post.slice(0, 80)}…` : "effective: none",
            )}
          </details>
          <details>
            <summary>group response <span class="muted">(append to the default prompt)</span></summary>
            ${this.renderSettingsField(
              "pre",
              "party_group_response_pre",
              this.rawOverride("party_group_response_pre"),
              s.party_group_response_pre ? `effective: ${s.party_group_response_pre.slice(0, 80)}…` : "effective: none",
            )}
            ${this.renderSettingsField(
              "post",
              "party_group_response_post",
              this.rawOverride("party_group_response_post"),
              s.party_group_response_post ? `effective: ${s.party_group_response_post.slice(0, 80)}…` : "effective: none",
            )}
          </details>
        </section>

        <section>
          <h4>Universe response</h4>
          <label class="row">
            <input type="checkbox" name="universe_specialized" .checked=${s.universe_party_response_method.specialized} />
            specialized party payload (breaks cache)
          </label>
          <div class="grid">
            <label>max history context tokens
              <input type="number" name="universe_max_history_context" min="512" step="512"
                .value=${String(s.universe_party_response_method.max_history_context)} />
            </label>
            <label>party pacing
              <select name="universe_pacing_index">
                ${s.universe_response_party_pacing.select.map(
                  (option, index) => html`<option value=${String(index)} ?selected=${index === s.universe_response_party_pacing.index}>${option}</option>`,
                )}
              </select>
            </label>
          </div>
          <details>
            <summary>user reaction prompts</summary>
            ${this.universeField("user", s.universe_user_response_pre, s.universe_user_response_post)}
          </details>
          <details>
            <summary>single party reaction prompts</summary>
            ${this.universeField("single party", s.universe_singleparty_response_pre, s.universe_singleparty_response_post, "singleparty")}
          </details>
          <details>
            <summary>group party reaction prompts</summary>
            ${this.universeField("group party", s.universe_groupparty_response_pre, s.universe_groupparty_response_post, "groupparty")}
          </details>
        </section>

        <div class="actions">
          <button type="submit">save</button>
          <button type="button" @click=${() => (this._tab = "party")}>cancel</button>
        </div>
      </form>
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
export class CharacterPicker extends LitElement {
  static properties = {
    _characters: { state: true },
    _query: { state: true },
    _universes: { state: true },
    _universe: { state: true },
    _cards: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        font-size: 12px;
        min-width: 0;
      }
      .picker {
        display: grid;
        gap: 8px;
        min-width: 0;
      }
      .section-title {
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      .list {
        height: 240px;
        min-height: 120px;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--border);
        border-radius: 4px;
        overflow: hidden;
      }
      .pick-row {
        display: flex;
        gap: 6px;
        align-items: center;
        height: 100%;
        padding: 0 6px;
        border-bottom: 1px solid var(--border);
        min-width: 0;
      }
      .pick-row .pick-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .pick-row .pick-source {
        flex: 0 0 auto;
        font-size: 10px;
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 5px;
      }
      .pick-row button {
        flex: 0 0 auto;
        padding: 0 6px;
        line-height: 18px;
        font-size: 11px;
      }
      .muted {
        color: var(--muted);
      }
      .error {
        color: var(--danger);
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
        box-sizing: border-box;
      }
      textarea {
        resize: vertical;
      }
      .fields {
        display: grid;
        gap: 4px;
        min-width: 0;
      }
      .row {
        display: flex;
        gap: 4px;
        align-items: center;
        flex-wrap: wrap;
        min-width: 0;
      }
      .row > * {
        flex: 1 1 120px;
        min-width: 0;
      }
      .row > button {
        flex: 0 0 auto;
      }
      .create {
        border-top: 1px solid var(--border);
        padding-top: 6px;
        display: grid;
        gap: 4px;
      }
    `,
  ];

  declare _characters: Character[];
  declare _query: string;
  declare _universes: { name: string }[];
  declare _universe: string;
  declare _cards: { key: string; name: string }[];
  declare _error: string;
  declare _busy: boolean;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._characters = store.characters;
    this._query = "";
    this._universes = [];
    this._universe = "";
    this._cards = [];
    this._error = "";
    this._busy = false;
    this.unsubscribe = store.subscribe(() => {
      this._characters = store.characters;
    });
    window.addEventListener("focus", this.onFocus);
    void this.refresh();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    window.removeEventListener("focus", this.onFocus);
    super.disconnectedCallback();
  }

  private onFocus = (): void => {
    void store.refreshCharacters();
  };

  private async loadUniverses(): Promise<void> {
    try {
      this._universes = (await api.universes.list()).universes;
    } catch {
      this._universes = [];
    }
  }

  private async refresh(): Promise<void> {
    await store.refreshCharacters();
    this._characters = store.characters;
    if (this._universes.length === 0) void this.loadUniverses();
  }

  private filtered(): Character[] {
    const query = this._query.trim().toLowerCase();
    const pool = this._characters.filter((c) => !c.persona);
    if (!query) return pool;
    return pool.filter((c) =>
      [c.name, c.note ?? "", c.description ?? "", c.notes ?? "", ...(c.tags ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }

  private sourceLabel(source?: string): string {
    if (!source) return "user";
    return source.startsWith("universe:") ? "universe" : source;
  }

  private async loadCards(name: string): Promise<void> {
    this._universe = name;
    this._cards = [];
    if (!name) return;
    try {
      const card = await api.universes.get(name);
      this._cards = card.characters ?? [];
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async add(persona: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    try {
      await api.chats.addParty(chatId, persona, {
        triggers: { turn: { every: 1, basis: "round" } },
      });
      await store.refreshParty();
      this._error = "";
      toast("party member added", "success");
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async create(e: Event): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const fields = form.elements as unknown as Record<string, HTMLInputElement>;
    const name = fields["name"].value.trim();
    if (!name) return;
    this._busy = true;
    try {
      const character = await api.characters.create({
        name,
        note: fields["note"].value.trim(),
        description: fields["description"].value,
        tags: fields["tags"].value.split(",").map((s) => s.trim()).filter(Boolean),
      });
      form.reset();
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      await this.add(character.id);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    } finally {
      this._busy = false;
    }
  }

  private async importCard(): Promise<void> {
    if (!this._universe) return;
    const key = (this.renderRoot.querySelector("#cardKey") as HTMLSelectElement | null)?.value ?? "";
    if (!key) return;
    try {
      const character = await api.characters.import(this._universe, key);
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      await this.add(character.id);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private renderRow = (character: Character) => html`
    <div class="pick-row" title=${character.note ?? ""}>
      <span class="pick-name">${displayName(character.name)}</span>
      <span class="pick-source">${this.sourceLabel(character.source)}</span>
      <button @click=${() => this.add(character.id)}>add</button>
    </div>
  `;

  render() {
    const characters = this.filtered();
    const npcs = this._characters.filter((c) => !c.persona).length;
    return html`
      <div class="picker">
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        <div class="section-title">profile NPCs</div>
        <input
          placeholder="search characters (name, tags, description)"
          .value=${this._query}
          @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
        />
        <div class="list">
          <virtual-list
            .items=${characters}
            .rowHeight=${32}
            .renderItem=${this.renderRow}
            .resetKey=${this._query}
          ></virtual-list>
          ${characters.length === 0
            ? html`<span class="muted">${npcs ? "No matches." : "No NPC characters yet. Mark a character as NPC in the library (self personas are hidden here)."}</span>`
            : null}
        </div>
        <form class="create" @submit=${this.create}>
          <div class="section-title">create character</div>
          <div class="fields">
            <input name="name" placeholder="name (required)" />
            <input name="tags" placeholder="tags (comma)" />
            <textarea name="note" rows="2" placeholder="note (meta only)"></textarea>
            <textarea name="description" rows="3" placeholder="description (prompt text)"></textarea>
          </div>
          <button type="submit" ?disabled=${this._busy}>create + add</button>
        </form>
        <div class="section-title">import from a universe</div>
        <div class="row">
          <select @change=${(e: Event) => this.loadCards((e.target as HTMLSelectElement).value)}>
            <option value="">import from universe…</option>
            ${this._universes.map((u) => html`<option value=${u.name}>${displayName(u.name)}</option>`)}
          </select>
          <select id="cardKey" ?disabled=${this._cards.length === 0}>
            ${this._cards.map((c) => html`<option value=${c.key}>${c.name}</option>`)}
          </select>
          <button ?disabled=${this._cards.length === 0} @click=${this.importCard}>import</button>
        </div>
      </div>
    `;
  }
}

customElements.define("party-manager", PartyManager);
customElements.define("character-picker", CharacterPicker);
