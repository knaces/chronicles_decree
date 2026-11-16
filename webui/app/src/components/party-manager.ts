import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { selectDraft, commitGroup } from "../state/drafts";
import type { Connection, PartyJob, PartyMember, PartySettings, PartyTrigger, DraftState } from "../api/types";
import { parseRoute } from "../router";
import "./draft-carousel";
import { confirmAction } from "./prompt-dialog";

// Party Manager: roster state, live party jobs, per-member swipes, and
// party generation settings. REST + SSE (store) only.
export class PartyManager extends LitElement {
  static properties = {
    _roster: { state: true },
    _settings: { state: true },
    _jobs: { state: true },
    _drafts: { state: true },
    _active: { state: true },
    _expanded: { state: true },
    _hovered: { state: true },
    _error: { state: true },
    _settingsOpen: { state: true },
    _connections: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        overflow-y: auto;
        font-size: 12px;
        border-right: 1px solid var(--border);
      }
      h3 {
        margin: 0;
        font-size: 13px;
      }
      .member {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
        background: var(--panel);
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
        justify-content: space-between;
        gap: 6px;
        cursor: pointer;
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
      .detail {
        margin-top: 6px;
        display: grid;
        gap: 4px;
      }
      .row {
        display: flex;
        gap: 4px;
        align-items: center;
        flex-wrap: wrap;
      }
      .text {
        white-space: pre-wrap;
        background: var(--bg);
        border-radius: 4px;
        padding: 4px;
        max-height: 10em;
        overflow: auto;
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
        max-width: 100%;
      }
      textarea {
        min-height: 3em;
      }
      details {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
      }
      summary {
        cursor: pointer;
      }
      .grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        margin-top: 4px;
      }
      .grid label {
        display: grid;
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
  declare _expanded: Record<number, boolean>;
  declare _hovered: number;
  declare _error: string;
  declare _settingsOpen: boolean;
  declare _connections: Connection[];
  private unsubscribe?: () => void;
  private windowMode = parseRoute().windowKind !== null;

  connectedCallback(): void {
    super.connectedCallback();
    this._roster = store.partyRoster;
    this._settings = store.partySettings;
    this._jobs = store.partyJobs;
    this._drafts = store.drafts;
    this._active = store.activePartyMember;
    this._expanded = {};
    this._hovered = 0;
    this._error = "";
    this._settingsOpen = false;
    this._connections = [];
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
    void this.loadConnections();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._roster = store.partyRoster;
    this._settings = store.partySettings;
    this._jobs = store.partyJobs;
    this._drafts = store.drafts;
    this._active = store.activePartyMember;
  }

  private memberConfig(member: PartyMember) {
    return member.config ?? {};
  }

  private triggerLabel(member: PartyMember): string {
    const cfg = this.memberConfig(member);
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

  private openPicker(): void {
    const picker = this.renderRoot.querySelector("character-picker") as
      | (HTMLElement & { show?: () => void })
      | null;
    picker?.show?.();
  }

  private async setPresent(member: PartyMember, present: boolean): Promise<void> {
    if (!store.activeChatId) return;
    const cfg = this.memberConfig(member);
    const config = { ...cfg, state: { ...(cfg.state ?? {}), present } };
    await api.chats.updateParty(store.activeChatId, member.id, member.persona, config);
    await store.refreshParty();
  }

  private async setTrigger(member: PartyMember, patch: Record<string, unknown>): Promise<void> {
    if (!store.activeChatId) return;
    const cfg = { ...this.memberConfig(member), ...patch };
    await api.chats.updateParty(store.activeChatId, member.id, member.persona, cfg);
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
      this._connections = (await api.connections.list("chat")).connections;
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
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private toggleExpanded(memberId: number): void {
    this._expanded = { ...this._expanded, [memberId]: !this._expanded[memberId] };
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
      this.toggleExpanded(store.activePartyMember);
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
    const name = store.memberName(member.id);
    const isUserSlot = member.id === 0;
    const job = this._jobs[member.id];
    const open = this._expanded[member.id] || this._hovered === member.id;
    const active = this._active === member.id;
    return html`
      <div
        class="member ${active ? "active" : ""} ${job?.state === "generating" ? "generating" : ""}"
        tabindex="0"
        @mouseenter=${() => (this._hovered = member.id)}
        @mouseleave=${() => (this._hovered = 0)}
        @click=${() => store.setActivePartyMember(member.id)}
        @dblclick=${() => this.toggleExpanded(member.id)}
      >
        <div class="top">
          <span>
            <span class="dot ${enabled ? "on" : "off"}"></span> ${name}
            ${isUserSlot ? html`<span class="muted"> (user slot)</span>` : null}
          </span>
          <span class="muted">${this.triggerLabel(member)} · ${this.jobState(member.id)}</span>
        </div>
        ${job && !(this.partyDraft(member.id)?.total)
          ? html`<div class="job">${job.state}${job.text ? html` · ${job.text.slice(0, 80)}` : ""}</div>`
          : null}
        ${this.renderSwipe(member.id)}
        ${open
          ? html`
              <div class="detail">
                ${isUserSlot
                  ? html`<label>user persona
                      <select
                        .value=${String(member.persona)}
                        @change=${(e: Event) =>
                          this.setPersona(member, Number((e.target as HTMLSelectElement).value) || 0)}
                      >
                        <option value="0">original user (no persona)</option>
                        ${store.characters.map(
                          (c) => html`<option value=${String(c.id)}>${displayName(c.name)}</option>`,
                        )}
                      </select>
                    </label>`
                  : null}
                <div class="row">
                  <label>trigger
                    <select
                      .value=${cfg.trigger ?? "always"}
                      @change=${(e: Event) =>
                        this.setTrigger(member, { trigger: (e.target as HTMLSelectElement).value as PartyTrigger })}
                    >
                      <option value="always">always</option>
                      <option value="probability">probability</option>
                      <option value="round-robin">round-robin</option>
                      <option value="keyword">keyword</option>
                    </select>
                  </label>
                  ${cfg.trigger === "probability"
                    ? html`<label>p
                        <input
                          type="number" min="0" max="1" step="0.05"
                          .value=${String(cfg.probability ?? 0.5)}
                          @change=${(e: Event) =>
                            this.setTrigger(member, { probability: Number((e.target as HTMLInputElement).value) })}
                        />
                      </label>`
                    : null}
                </div>
                ${cfg.trigger === "keyword"
                  ? html`<label>keywords (comma)
                      <input
                        .value=${(cfg.keywords ?? []).join(", ")}
                        @change=${(e: Event) =>
                          this.setTrigger(member, {
                            keywords: (e.target as HTMLInputElement).value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })}
                      />
                    </label>`
                  : null}
                <label>connection id (0 = chat)
                  <input
                    type="number" min="0"
                    .value=${String(cfg.connection_id ?? 0)}
                    @change=${(e: Event) =>
                      this.setTrigger(member, { connection_id: Number((e.target as HTMLInputElement).value) })}
                  />
                </label>
                <div class="row">
                  <button @click=${() => this.toggle(member)}>${enabled ? "disable" : "enable"}</button>
                  <button @click=${() => this.setPresent(member, !(cfg.state?.present !== false))}>
                    ${cfg.state?.present !== false ? "offstage" : "bring onstage"}
                  </button>
                  <button @click=${() => this.removeMember(member)}>remove</button>
                </div>
              </div>
            `
          : null}
      </div>
    `;
  }

  render() {
    const s = this._settings;
    return html`
      <div class="row">
        <h3 style="margin-right:auto">Party</h3>
        ${this.windowMode
          ? null
          : html`<div class="top-actions">
              <button class="icon" title="Add member" @click=${this.openPicker}>＋</button>
              <button class="icon" title="Party settings" @click=${() => (this._settingsOpen = !this._settingsOpen)}>⚙</button>
              <button
                class="icon"
                title="Pop out party"
                @click=${() => this.dispatchEvent(new CustomEvent("open-party-window", { bubbles: true, composed: true }))}
              >⤴</button>
            </div>`}
      </div>
      <character-picker></character-picker>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div @keydown=${this.onKey}>
        ${this._roster?.length
          ? this._roster.map((m) => this.renderMember(m))
          : html`<div class="muted">No party members. Add one above.</div>`}
        ${this._roster && !this._roster.some((m) => m.id === 0)
          ? html`<button @click=${this.restoreUserSlot}>restore user slot</button>`
          : null}
      </div>
      ${s
        ? html`
            <details ?open=${this._settingsOpen}>
              <summary>Party settings</summary>
              <form @submit=${this.saveSettings}>
                <label class="row">
                  <input type="checkbox" name="enabled" .checked=${s.enabled} /> enabled
                </label>
                <div class="grid">
                  <label>party response
                    <select name="party_response">
                      <option value="grouped" ?selected=${s.party_response === "grouped"}>grouped</option>
                      <option value="individual" ?selected=${s.party_response === "individual"}>individual</option>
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
                      <option value="0" ?selected=${this.rawConnection("party_response_connection") === "0"}>inherit profile</option>
                      ${this._connections.map(
                        (c) => html`<option
                          value=${String(c.id)}
                          ?selected=${this.rawConnection("party_response_connection") === String(c.id)}
                        >${c.name}</option>`,
                      )}
                    </select>
                  </label>
                  <label>group generation connection
                    <select name="party_generation_connection">
                      <option value="0" ?selected=${this.rawConnection("party_generation_connection") === "0"}>inherit profile</option>
                      ${this._connections.map(
                        (c) => html`<option
                          value=${String(c.id)}
                          ?selected=${this.rawConnection("party_generation_connection") === String(c.id)}
                        >${c.name}</option>`,
                      )}
                    </select>
                  </label>
                  <label>chain limit
                    <input type="number" name="chain_limit" min="1" max="32" .value=${String(s.chain_limit)} />
                  </label>
                </div>
                <label>single response pre (append)
                  <textarea name="party_single_response_pre" placeholder="append on top of base/profile" .value=${this.rawOverride("party_single_response_pre")}></textarea>
                  <span class="muted">effective: ${s.party_single_response_pre.slice(0, 80)}…</span>
                </label>
                <label>single response post (append)
                  <textarea name="party_single_response_post" placeholder="append on top of base/profile" .value=${this.rawOverride("party_single_response_post")}></textarea>
                  <span class="muted">${s.party_single_response_post ? `effective: ${s.party_single_response_post.slice(0, 80)}…` : "effective: none"}</span>
                </label>
                <label>group response pre (append)
                  <textarea name="party_group_response_pre" placeholder="append on top of base/profile" .value=${this.rawOverride("party_group_response_pre")}></textarea>
                  <span class="muted">effective: ${s.party_group_response_pre.slice(0, 80)}…</span>
                </label>
                <label>group response post (append)
                  <textarea name="party_group_response_post" placeholder="append on top of base/profile" .value=${this.rawOverride("party_group_response_post")}></textarea>
                  <span class="muted">${s.party_group_response_post ? `effective: ${s.party_group_response_post.slice(0, 80)}…` : "effective: none"}</span>
                </label>

                <fieldset>
                  <legend>Universe response</legend>
                  <label class="row">
                    <input type="checkbox" name="universe_specialized" .checked=${s.universe_party_response_method.specialized} />
                    specialized party payload (breaks cache)
                  </label>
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
                  ${this.universeField("user", s.universe_user_response_pre, s.universe_user_response_post)}
                  ${this.universeField("single party", s.universe_singleparty_response_pre, s.universe_singleparty_response_post, "singleparty")}
                  ${this.universeField("group party", s.universe_groupparty_response_pre, s.universe_groupparty_response_post, "groupparty")}
                </fieldset>
                <div class="row"><button type="submit">save</button></div>
              </form>
            </details>
          `
        : null}
    `;
  }
}

// Character picker: quick create, import a universe card, add to party.
export class CharacterPicker extends LitElement {
  static properties = {
    _open: { state: true },
    _characters: { state: true },
    _universes: { state: true },
    _universe: { state: true },
    _cards: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        font-size: 12px;
      }
      .list {
        max-height: 12em;
        overflow: auto;
        display: grid;
        gap: 2px;
      }
      .row {
        display: flex;
        gap: 4px;
        align-items: center;
      }
      .muted {
        color: var(--muted);
      }
      .error {
        color: var(--danger);
      }
      input {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 2px 4px;
        min-width: 0;
      }
      .box {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
        display: grid;
        gap: 4px;
      }
    `,
  ];

  declare _open: boolean;
  declare _characters: { id: number; name: string }[];
  declare _universes: { name: string }[];
  declare _universe: string;
  declare _cards: { key: string; name: string }[];
  declare _error: string;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._open = false;
    this._characters = [];
    this._universes = [];
    this._universe = "";
    this._cards = [];
    this._error = "";
    this.unsubscribe = store.subscribe(() => (this._characters = store.characters));
    this._characters = store.characters;
    void this.loadUniverses();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private async loadUniverses(): Promise<void> {
    try {
      this._universes = (await api.universes.list()).universes;
    } catch {
      this._universes = [];
    }
  }

  /** Opens the picker (used by the party manager top icon). */
  show(): void {
    this._open = true;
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
      await api.chats.addParty(chatId, persona, { trigger: "always" });
      await store.refreshParty();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async create(e: Event): Promise<void> {
    e.preventDefault();
    const form = (e.target as HTMLFormElement).elements as unknown as Record<string, HTMLInputElement>;
    const name = form["name"].value.trim();
    if (!name) return;
    try {
      const c = await api.characters.create({ name, description: form["description"].value });
      await store.refreshCharacters();
      await this.add(c.id);
      form["name"].value = "";
      form["description"].value = "";
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async importCard(): Promise<void> {
    if (!this._universe) return;
    const key = (this.renderRoot.querySelector("#cardKey") as HTMLSelectElement | null)?.value ?? "";
    if (!key) return;
    try {
      const c = await api.characters.import(this._universe, key);
      await store.refreshCharacters();
      await this.add(c.id);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  render() {
    return html`
      <button @click=${() => (this._open = !this._open)}>
        ${this._open ? "close picker" : "add member"}
      </button>
      ${this._open
        ? html`
            <div class="box">
              ${this._error ? html`<div class="error">${this._error}</div>` : null}
              <div class="list">
                ${this._characters.length
                  ? this._characters.map(
                      (c) => html`<div class="row">
                        <span>${displayName(c.name)}</span>
                        <span class="muted">#${c.id}</span>
                        <button @click=${() => this.add(c.id)}>add</button>
                      </div>`,
                    )
                  : html`<span class="muted">No characters yet.</span>`}
              </div>
              <form class="row" @submit=${this.create}>
                <input name="name" placeholder="new character" />
                <input name="description" placeholder="description" />
                <button type="submit">create + add</button>
              </form>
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
          `
        : null}
    `;
  }
}

customElements.define("party-manager", PartyManager);
customElements.define("character-picker", CharacterPicker);
