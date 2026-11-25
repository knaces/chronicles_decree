import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { displayName } from "../../api/naming";
import { loadProfile, patchProfile } from "../../state/profile";
import { loadDefaults } from "../../state/defaults";
import { connections, connectionsFor } from "../../state/connections";
import { effectiveParty, profileGenerationPatch, profilePartyPatch, settingsDraft } from "../../state/party";
import type { PartySettingsDraft } from "../../state/party";
import { effectiveInstructGrouping } from "../../state/grouping";
import { loadSeeds, reimportSeeds, seedLabel, seedStatusText, seedSummary } from "../../state/seeds";
import { loadEffectiveConfig } from "../../state/effective";
import type { Character, Connection, Defaults, InstructGrouping, PromptbookEntry, SeedStatus } from "../../api/types";
import "./settings-account";
import "./settings-guided";
import "../chat/party-settings-form";
import "../ui/ui-help";
import { errorMessage } from "../../api/errors";
import { confirmAction } from "../overlays/prompt-dialog";
import { toast } from "../../state/toast";

const DEFAULT_NAME = "User";
const DEFAULT_NOTE = "# {{user}}: POV | User's presence and Agency";

// Profile tab: identity, default characters/promptbook, party defaults.
export class SettingsProfile extends LitElement {
  static properties = {
    _name: { state: true },
    _note: { state: true },
    _chars: { state: true },
    _selectedChars: { state: true },
    _books: { state: true },
    _selectedBooks: { state: true },
    _party: { state: true },
    _partyDraft: { state: true },
    _grouping: { state: true },
    _base: { state: true },
    _scroll: { state: true },
    _connections: { state: true },
    _connDefaults: { state: true },
    _seeds: { state: true },
    _seedBusy: { state: true },
    _error: { state: true },
    _saved: { state: true },
    _resetConnections: { state: true },
    _resetting: { state: true },
  };

  private _seeds: SeedStatus[] = [];
  private _seedBusy = false;

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 760px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }

      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 6px;
      }
      .grouping-row {
        display: grid;
        gap: 2px;
        margin-top: 6px;
      }
      .checks {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 2px 10px;
      }
      .check {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        font-size: var(--font-label);
      }
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
      .seed-list {
        display: grid;
        gap: var(--space-2);
        margin-top: var(--space-2);
      }
      .seed-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-2);
      }
      .seed-name {
        min-width: 10rem;
        font-size: var(--font-label);
      }
      .seed-meta {
        flex: 1;
      }

      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
      }
      legend {
        font-size: var(--font-label);
        color: var(--muted);
      }
      fieldset > .hint:first-of-type {
        margin-bottom: 6px;
      }
      .summary {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 2px 12px;
        margin: 0;
        font-size: var(--font-label);
      }
      .summary dt {
        color: var(--muted);
      }
      .summary dd {
        margin: 0;
      }
      .save-bar {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        position: sticky;
        bottom: 0;
        z-index: 2;
        padding: 8px 0;
        background: var(--bg);
        border-top: 1px solid var(--border);
        box-shadow: 0 -8px 12px -10px rgba(0, 0, 0, 0.8);
      }
      .subhead {
        margin: 4px 0 0;
        font-size: var(--font-label);
        color: var(--muted);
      }
    `,
  ];

  declare _name: string;
  declare _note: string;
  declare _chars: Character[];
  declare _selectedChars: Record<string, boolean>;
  declare _books: PromptbookEntry[];
  declare _selectedBooks: Record<string, boolean>;
  declare _party: Record<string, unknown>;
  declare _partyDraft: PartySettingsDraft | null;
  declare _grouping: InstructGrouping;
  declare _base: Defaults | null;
  declare _scroll: Record<string, unknown>;
  declare _connections: Connection[];
  declare _connDefaults: Record<string, unknown>;
  declare _error: string;
  declare _saved: string;
  declare _resetConnections: boolean;
  declare _resetting: boolean;

  constructor() {
    super();
    this._name = "";
    this._note = "";
    this._chars = [];
    this._selectedChars = {};
    this._books = [];
    this._selectedBooks = {};
    this._party = {};
    this._partyDraft = null;
    this._grouping = {};
    this._base = null;
    this._scroll = {};
    this._connections = [];
    this._connDefaults = {};
    this._error = "";
    this._saved = "";
    this._resetConnections = false;
    this._resetting = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [profile, chars, books, conns, defaults, seeds, effective] = await Promise.all([
        loadProfile(),
        api.characters.list(),
        api.promptbook.list(),
        connections.load().then((list) => connectionsFor(list, "chat")),
        loadDefaults(),
        loadSeeds(),
        loadEffectiveConfig(),
      ]);
      this._base = defaults;
      this._seeds = seeds;
      this._name = profile.name || DEFAULT_NAME;
      this._note = profile.note || DEFAULT_NOTE;
      this._chars = chars.characters;
      this._books = books.entries;
      this._connections = conns;
      const config = profile.config;
      const selected = new Set((config.characters as string[]) ?? []);
      const booksSel = new Set((config.promptbook as string[]) ?? []);
      this._selectedChars = Object.fromEntries(this._chars.map((c) => [c.name, selected.has(c.name)]));
      this._selectedBooks = Object.fromEntries(this._books.map((b) => [b.name, booksSel.has(b.name)]));
      const party = { ...((config.party as Record<string, unknown>) ?? {}) };
      const generation = {
        party_generation: config.party_generation,
        universe_generation: config.universe_generation,
      };
      this._party = party;
      this._partyDraft = settingsDraft(party, effectiveParty(party, generation, effective.party), generation);
      this._connDefaults = { ...((config.connections as Record<string, unknown>) ?? {}) };
      this._scroll = { ...((config.scroll as Record<string, unknown>) ?? {}) };
      // Profile party connection defaults live in config.connections; the
      // single editor field mirrors that value for both call kinds.
      const partyConnection =
        Number(this._connDefaults.party_generation_connection) ||
        Number(this._connDefaults.party_response_connection) ||
        0;
      this._partyDraft.response_connection = partyConnection;
      this._partyDraft.generation_connection = partyConnection;
      this._grouping = effectiveInstructGrouping(
        defaults.user.instruct_grouping,
        config.instruct_grouping,
      );
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  /**
   * Scoped reimport: resets exactly the selected seed units. Other values and
   * all content are untouched, and the profile cache reloads because the
   * server wrote new values.
   */
  private async reimportSeedUnits(ids: string[]): Promise<void> {
    if (this._seedBusy) return;
    this._seedBusy = true;
    try {
      const { report, seeds } = await reimportSeeds(ids);
      this._seeds = seeds;
      await loadProfile(true);
      const count = report.updated.length;
      toast(
        count > 0 ? `Reimported ${count} default${count === 1 ? "" : "s"}.` : "Nothing to reimport.",
        "success",
      );
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      this._seedBusy = false;
    }
  }

  private async save(): Promise<void> {
    this._error = "";
    this._saved = "";
    try {
      // Name/note ride with the config patch; the server merges config keys
      // so this screen cannot drop a domain saved by another screen.
      await patchProfile({
        name: this._name,
        note: this._note,
        config: {
          characters: Object.entries(this._selectedChars).filter(([, on]) => on).map(([name]) => name),
          promptbook: Object.entries(this._selectedBooks).filter(([, on]) => on).map(([name]) => name),
          party: this._partyDraft
            ? profilePartyPatch(this._partyDraft, this._party)
            : this._party,
          ...(this._partyDraft ? profileGenerationPatch(this._partyDraft) : {}),
          connections: this._partyDraft
            ? {
                ...this._connDefaults,
                party_response_connection: this._partyDraft.generation_connection,
                party_generation_connection: this._partyDraft.generation_connection,
              }
            : this._connDefaults,
          instruct_grouping: this._grouping,
        },
      });
      this._saved = "saved";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async resetProfile(): Promise<void> {
    const clearConnections = this._resetConnections;
    const confirmed = await confirmAction(
      "Reset profile",
      clearConnections
        ? "This deletes every chat, universe, character, promptbook entry, lorebook, quick reply, prompt override, guided guide, and image in this profile, including API connections and secrets. Account and sessions stay."
        : "This deletes every chat, universe, character, promptbook entry, lorebook, quick reply, prompt override, guided guide, and image in this profile. API connections, secrets, and your account stay.",
      true,
      "Reset profile",
    );
    if (!confirmed) return;
    this._resetting = true;
    this._error = "";
    try {
      const report = await api.profile.reset(clearConnections);
      toast(
        report.chats > 0 ? `profile reset (${report.chats} chats removed)` : "profile reset",
        "success",
      );
      // A popped-out Settings window reloads the shell that opened it too.
      try {
        if (window.opener && !window.opener.closed) window.opener.location.reload();
      } catch {
        // Cross-window access can fail; the local reload still applies.
      }
      location.reload();
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._resetting = false;
    }
  }

  private pacingOptions(): string[] {
    return this._base?.user.universe_generation?.party?.pacing?.select ?? [];
  }

  // Profile values override the shipped scroll defaults; empty/0 means inherit.
  // The editor itself lives on Settings → Scroll, so this tab only documents
  // the effective values (D-066) instead of duplicating its controls.
  private scrollSummary(): [string, string][] {
    const stored = this._scroll as {
      turn_grouping?: string;
      party_turn_grouping?: string;
      cache?: Record<string, unknown>;
    };
    const cache = stored.cache ?? {};
    const base = this._base?.user.scroll;
    const value = (raw: unknown, fallback: unknown) =>
      raw === undefined || raw === "" || raw === 0 || raw === null
        ? String(fallback ?? "—")
        : String(raw);
    return [
      ["Turn grouping", value(stored.turn_grouping, base?.turn_grouping)],
      ["Party turn grouping", value(stored.party_turn_grouping, base?.party_turn_grouping)],
      ["Idle TTL (s)", value(cache["ttl_secs"], base?.cache?.ttl_secs)],
      ["Death TTL (s)", value(cache["death_secs"], base?.cache?.death_secs)],
      ["Prompt cache key", value(cache["prompt_cache_key"], base?.cache?.prompt_cache_key)],
      ["Previous response id", value(cache["previous_response_id"], base?.cache?.previous_response_id)],
    ];
  }

  private groupField(key: keyof InstructGrouping, label: string) {
    return html`
      <label>${label} <ui-help
        label=${`${label} delimiter`}
        text="Wrapper for this instruction group; leave a side empty to omit it."
      ></ui-help>
        <input
          .value=${this._grouping[key] ?? ""}
          placeholder="(no delimiter)"
          @change=${(e: Event) =>
            (this._grouping = {
              ...this._grouping,
              [key]: (e.target as HTMLInputElement).value,
            })}
        />
      </label>
    `;
  }

  private groupingRow(
    label: string,
    headerKey: keyof InstructGrouping,
    footerKey: keyof InstructGrouping,
  ) {
    return html`
      <div class="grouping-row">
        <span class="hint">${label}</span>
        <div class="grid">
          ${this.groupField(headerKey, "Header")}
          ${this.groupField(footerKey, "Footer")}
        </div>
      </div>
    `;
  }

  render() {
    return html`
      <fieldset>
        <legend>Identity</legend>
        <div class="hint">
          How the model knows you. The name becomes the chat-defines "The user is …" block
          and expands <code>{{user}}</code>; the note is UI-only metadata.
        </div>
        <label>Name <ui-help
          label="profile name"
          text="Display identity across chats and party rows; it becomes the chat-defines block and expands {{user}} when no persona is selected."
        ></ui-help> <input .value=${this._name} @change=${(e: Event) => (this._name = (e.target as HTMLInputElement).value)} />
        </label>
        <label>Note <ui-help
          label="profile note"
          text="Meta only: shown in the UI, never sent to the model."
        ></ui-help> <textarea .value=${this._note} @change=${(e: Event) => (this._note = (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
      </fieldset>

      <fieldset>
        <legend>Shipped defaults</legend>
        <div class="hint">
          Values materialized into this profile from the shipped catalog. Editing one marks it
          edited and a shipped update never overwrites it. Reimport resets only the unit you pick.
        </div>
        ${this._seeds.length === 0
          ? html`<div class="hint">No seeded defaults reported for this profile.</div>`
          : html`
              <div class="seed-list">
                ${this._seeds.map(
                  (seed) => html`
                    <div class="seed-row">
                      <span class="seed-name">${seedLabel(seed.id)}</span>
                      <span class="badge">${seedStatusText(seed)}</span>
                      <span class="hint seed-meta"
                        >${seed.outdated ? "shipped value changed" : ""}</span
                      >
                      <button
                        type="button"
                        ?disabled=${this._seedBusy ||
                        (seed.status === "seeded" && !seed.outdated)}
                        @click=${() => this.reimportSeedUnits([seed.id])}
                      >
                        reimport
                      </button>
                    </div>
                  `,
                )}
              </div>
              ${seedSummary(this._seeds).outdated > 0
                ? html`<div class="actions">
                    <button
                      type="button"
                      ?disabled=${this._seedBusy}
                      @click=${() =>
                        this.reimportSeedUnits(
                          this._seeds.filter((seed) => seed.outdated).map((seed) => seed.id),
                        )}
                    >
                      reimport outdated (${seedSummary(this._seeds).outdated})
                    </button>
                  </div>`
                : null}
            `}
      </fieldset>

      <fieldset>
        <legend>New chats: cast and promptbook</legend>
        <div class="hint">
          Profile defaults applied when a chat is created. Per-chat additions and removals live in
          the party panel and Chat settings.
        </div>
        <div class="grid">
          <div>
            <div class="hint">Default characters (seeded into the party)</div>
            <div class="checks">
              ${this._chars.length === 0
                ? html`<div class="hint">No characters in the library yet.</div>`
                : null}
              ${this._chars.map(
                (c) => html`<label class="check">
                  <input
                    type="checkbox"
                    .checked=${this._selectedChars[c.name] ?? false}
                    @change=${(e: Event) =>
                      (this._selectedChars = {
                        ...this._selectedChars,
                        [c.name]: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  ${displayName(c.name)}
                </label>`,
              )}
            </div>
          </div>
          <div>
            <div class="hint">Default promptbook attachments</div>
            <div class="checks">
              ${this._books.length === 0
                ? html`<div class="hint">No promptbook entries yet.</div>`
                : null}
              ${this._books.map(
                (b) => html`<label class="check">
                  <input
                    type="checkbox"
                    .checked=${this._selectedBooks[b.name] ?? false}
                    @change=${(e: Event) =>
                      (this._selectedBooks = {
                        ...this._selectedBooks,
                        [b.name]: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  ${displayName(b.name)}
                  <span class="badge">${b.placement === "post" ? "post" : "static"}</span>
                  <span class="badge">${(b.scope?.length ? b.scope : ["user", "party", "universe"]).join("/")}</span>
                </label>`,
              )}
            </div>
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>Prompt grouping (paired delimiters)</legend>
        <div class="hint">
          Wraps the four core prompt groups. Each side is independent: empty removes that
          delimiter, so headers-only or fully ungrouped prompts are valid. Appended references and
          chat history are never wrapped. Shipped text lives in
          <code>defaults/defines/formatting.json</code>; this tab stores only your overrides.
        </div>
        ${this.groupingRow("System instructions", "instruct_system_header", "instruct_system_footer")}
        ${this.groupingRow("Scenario block", "instruct_scenario_header", "instruct_scenario_footer")}
        ${this.groupingRow("Core references (baked)", "instruct_static_header", "instruct_static_footer")}
        ${this.groupingRow("Dynamic references (transient)", "instruct_volatile_header", "instruct_volatile_footer")}
      </fieldset>

      <fieldset>
        <legend>Party and connection defaults</legend>
        <div class="hint">
          Fallback settings for new chats; the party panel edits the same fields per chat, and
          "unset" there inherits these values. The connection pickers here are profile defaults —
          named connections are created in Settings → Connections. Prompt fields append to the
          shipped base in <code>defaults/defines/instructions.json</code>.
        </div>
        ${this._base
          ? html`<details class="hint">
              <summary>Show base prompts</summary>
              <div>Party single: ${this._base.user.party_generation?.single ?? ""}</div>
              <div>Party group: ${this._base.user.party_generation?.group ?? ""}</div>
              <div>Universe user final: ${this._base.user.universe_generation?.user?.final_instruct || "(none)"}</div>
              <div>Universe party post: ${this._base.user.universe_generation?.party?.post_instruct ?? ""}</div>
              <div>Universe party final: ${this._base.user.universe_generation?.party?.final_instruct ?? ""}</div>
            </details>`
          : null}
        ${this._partyDraft
          ? html`<party-settings-form
              mode="profile"
              .draft=${this._partyDraft}
              .connections=${this._connections}
              .pacingOptions=${this.pacingOptions()}
              @draft-change=${(e: CustomEvent<PartySettingsDraft>) => (this._partyDraft = e.detail)}
            ></party-settings-form>`
          : null}
      </fieldset>

      <fieldset>
        <legend>Guided generation</legend>
        <settings-guided></settings-guided>
      </fieldset>

      <fieldset>
        <legend>Scroll and cache</legend>
        <div class="hint">
          Read-only summary of the values this profile resolves to. Edit them in
          <strong>Settings → Scroll</strong> (grouping, cache TTLs, budget) and
          <strong>Settings → Compression</strong> (compression knobs); unset profile values
          inherit <code>defaults/configs/scroll.json</code>.
        </div>
        <dl class="summary">
          ${this.scrollSummary().map(
            ([label, value]) => html`<dt>${label}</dt><dd>${value}</dd>`,
          )}
        </dl>
      </fieldset>

      <h3 class="subhead">Account and sessions</h3>
      <div class="hint">Password and sign-in sessions for this profile; admins manage other accounts in Settings → System.</div>
      <settings-account></settings-account>

      <h3 class="subhead">Reset profile</h3>
      <div class="hint">
        Clears chats, universes, characters, promptbook, lorebooks, quick replies, prompt
        overrides, and images, then restores the shipped prompt seeds. API connections,
        secrets, and your account are kept unless you include them.
      </div>
      <label class="check">
        <input
          type="checkbox"
          .checked=${this._resetConnections}
          @change=${(e: Event) =>
            (this._resetConnections = (e.target as HTMLInputElement).checked)}
        />
        also clear API connections and secrets
      </label>
      <button
        type="button"
        class="danger"
        @click=${this.resetProfile}
        ?disabled=${this._resetting}
      >
        ${this._resetting ? "resetting…" : "reset profile"}
      </button>

      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="save-bar">
        <button
          type="button"
          @click=${() =>
            this.dispatchEvent(
              new CustomEvent("open-defaults-picker", { bubbles: true, composed: true }),
            )}
        >
          reload defaults
        </button>
        <button @click=${this.save}>save profile</button>
        ${this._saved ? html`<span class="ok">${this._saved}</span>` : null}
      </div>
    `;
  }
}

customElements.define("settings-profile", SettingsProfile);
