// Presentational columns for the landing chat explorer: the last-chat card,
// the chat list, and the new-chat form. The element owns state and actions.
import { html } from "lit";
import { displayName, scenarioLabel } from "../../api/naming";
import { matchesSearch } from "../../state/search";
import { universeImageURL } from "../../state/entity-images";
import { connectionOptions } from "../../state/connections";
import { formatDateTime } from "../../state/format";
import { PICK_SORTS, type PickFilterOption, type PickItem, type PickSortOption } from "../ui/ui-pick-panel";
import type {
  ChatSummary,
  Connection,
  PromptbookEntry,
  UniverseCard,
  UniverseSummary,
} from "../../api/types";

export const CHAT_SORTS: PickSortOption[] = [
  {
    key: "recent",
    label: "Most recent",
    compare: (a, b) =>
      (b.values?.recent ?? 0) - (a.values?.recent ?? 0) || a.label.localeCompare(b.label),
  },
  ...PICK_SORTS,
  {
    key: "turns",
    label: "Most turns",
    compare: (a, b) =>
      (b.values?.turns ?? 0) - (a.values?.turns ?? 0) || a.label.localeCompare(b.label),
  },
];

export function fmtTime(ts: number): string {
  if (!ts) return "";
  return formatDateTime(ts);
}

export function chatItems(chats: ChatSummary[]): PickItem[] {
  return chats.map((c) => ({
    key: String(c.id),
    label: `#${c.id} ${c.name || displayName(c.universe)}${c.scenario ? ` / ${scenarioLabel(c.scenario)}` : ""}`,
    meta: `${fmtTime(c.last_activity)} · ${c.turns} turn${c.turns === 1 ? "" : "s"}`,
    tags: [c.branch_of ? "branch" : "original"],
    badges: [c.branch_of ? `from #${c.branch_of}` : ""].filter(Boolean),
    values: { recent: c.last_activity ?? 0, turns: c.turns ?? 0 },
    keywords: [String(c.id), c.universe, c.scenario ?? ""],
  }));
}

export function chatFilters(chats: ChatSummary[]): PickFilterOption[] {
  const items = chatItems(chats);
  const count = (key: string) => items.filter((item) => item.tags?.includes(key)).length;
  return [
    { key: "original", label: "original", count: count("original"), group: "kind" },
    { key: "branch", label: "branches", count: count("branch"), group: "kind" },
  ].filter((filter) => (filter.count ?? 0) > 0);
}

export function universeItems(universes: UniverseSummary[]): PickItem[] {
  return universes.map((u) => ({
    key: u.name,
    label: displayName(u.name),
    meta: `${u.source === "template" ? "template" : "user"} · ${u.scenarios} scenario${u.scenarios === 1 ? "" : "s"}${u.created ? ` · created ${u.created}` : ""}`,
    note: u.note,
    icon: u.image ? universeImageURL(u.name, u.image) : "",
    avatar: true,
    tags: [u.source === "template" ? "template" : "user"],
  }));
}

/** Only offer source filters that at least one universe uses. */
export function universeFilters(universes: UniverseSummary[]): PickFilterOption[] {
  const items = universeItems(universes);
  const count = (tag: string) => items.filter((item) => item.tags?.includes(tag)).length;
  return [
    { key: "user", label: "user", count: count("user") },
    { key: "template", label: "template", count: count("template") },
  ].filter((filter) => (filter.count ?? 0) > 0);
}

/** Entries already included by the user profile. */
export function defaultPromptRefs(profileRefs: string[]): string[] {
  return Array.from(new Set(profileRefs));
}

/** Promptbook entries available as chat-scoped extras. */
export function extraPromptEntries(
  promptbook: PromptbookEntry[],
  profileRefs: string[],
  filter: string,
): PromptbookEntry[] {
  const defaults = new Set(defaultPromptRefs(profileRefs));
  return promptbook.filter(
    (entry) =>
      !defaults.has(entry.name) &&
      matchesSearch([entry.name, displayName(entry.name), entry.note, entry.text], filter),
  );
}

/** State and actions the columns read from `chat-explorer`. */
export interface ExplorerHost {
  overlay: boolean;
  _chats: ChatSummary[];
  _universes: UniverseSummary[];
  _selected: string;
  _card: UniverseCard | null;
  _scenario: string;
  _name: string;
  _connection: string;
  _connections: Connection[];
  _promptbook: PromptbookEntry[];
  _profileRefs: string[];
  _promptFilter: string;
  _selectedPrompts: string[];
  _error: string;
  _busy: boolean;
  open(id: number): void;
  openSearch(): void;
  restart(): Promise<void>;
  deleteChat(id: number, e: Event): Promise<void>;
  selectUniverse(name: string): Promise<void>;
  chooseScenario(name: string): void;
  guideConnection(): void;
  openConnections(): void;
  togglePrompt(name: string): void;
  create(): Promise<void>;
  setName(value: string): void;
  setConnection(value: string): void;
  setPromptFilter(value: string): void;
}

function chatRowActions(host: ExplorerHost, item: PickItem) {
  const id = Number(item.key);
  return html`
    <button
      title="resume chat"
      @click=${(e: Event) => {
        e.stopPropagation();
        host.open(id);
      }}
    >resume</button>
    <button
      title="delete chat"
      @click=${(e: Event) => {
        e.stopPropagation();
        void host.deleteChat(id, e);
      }}
    >×</button>
  `;
}

export function renderLastChat(host: ExplorerHost) {
  const last = host._chats[0];
  return html`
    ${last
      ? html`<div class="card last">
          <div class="row">
            <strong>Last chat</strong>
            <span class="meta">#${last.id} · ${displayName(last.universe)}${last.scenario ? " / " + scenarioLabel(last.scenario) : ""}</span>
            <span class="spacer"></span>
            <button @click=${() => host.open(last.id)}>Resume</button>
          </div>
          <div class="meta">${fmtTime(last.last_activity)} · ${last.turns} turns</div>
        </div>`
      : html`<div class="muted">No chats yet. Create one in the New chat panel.</div>`}
    <div class="row">
      <button @click=${host.restart}>Restart chat</button>
      <button @click=${host.openSearch}>Search history</button>
    </div>
  `;
}

export function renderChatList(host: ExplorerHost) {
  return html`
    <pick-panel
      class="chats"
      .items=${chatItems(host._chats)}
      .sorts=${CHAT_SORTS}
      .filters=${chatFilters(host._chats)}
      .rowActions=${(item: PickItem) => chatRowActions(host, item)}
      .resetKey=${"chats"}
      row-height="52"
      search-placeholder="filter chats (id / universe / scenario)…"
      empty-text="No chats yet. Create one in the New chat panel."
      no-results-text="No chats match."
      @select=${(e: CustomEvent<string>) => host.open(Number(e.detail))}
      @activate=${(e: CustomEvent<string>) => host.open(Number(e.detail))}
    ></pick-panel>
  `;
}

export function renderNewChat(host: ExplorerHost) {
  const card = host._card;
  const defaults = defaultPromptRefs(host._profileRefs);
  const extras = extraPromptEntries(host._promptbook, host._profileRefs, host._promptFilter);
  const scenario = card?.scenarios?.find((s) => s.name === host._scenario);
  return html`
    <h3>New chat</h3>
    <pick-panel
      class="universes"
      .items=${universeItems(host._universes)}
      .selectedKey=${host._selected}
      .sorts=${PICK_SORTS}
      .filters=${universeFilters(host._universes)}
      resizable
      default-height="190"
      min-height="120"
      max-height="420"
      storage-key="chronicles.landingUniversesHeight"
      row-height="56"
      search-placeholder="filter universes…"
      empty-text="No universes."
      no-results-text="No universes match."
      @select=${(e: CustomEvent<string>) => void host.selectUniverse(e.detail)}
    ></pick-panel>
    ${card
      ? html`
          <div class="newchat">
            <h3>${displayName(card.name)}</h3>
            <label class="meta">Chat name <ui-help label="chat name" text="Optional chat label; blank falls back to the scenario then universe name."></ui-help>
              <input
                placeholder="default: scenario or universe"
                .value=${host._name}
                @input=${(e: Event) => host.setName((e.target as HTMLInputElement).value)}
              />
            </label>
            <label class="meta">Scenario <ui-help label="scenario" text="Scenario for the new chat. Its first greeting seeds the tail; instruction and image style follow it."></ui-help>
              <ui-picker
                .items=${[
                  { key: "", label: "No scenario", meta: "custom setup; a blank greeting is provided" },
                  ...(card.scenarios ?? []).map((s) => ({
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
                @change=${(e: CustomEvent<{ key: string }>) => host.chooseScenario(e.detail.key)}
              ></ui-picker>
            </label>
            ${scenario?.note ? html`<div class="meta">${scenario.note}</div>` : null}
            <label class="meta">Connection <ui-help label="connection" text="Preselected from Generation → Defaults for new chats. You can change it later in Chat Settings."></ui-help>
              <ui-picker
                .items=${connectionOptions(host._connections)}
                .value=${host._connection}
                placeholder=${host._connections.length ? "select a connection…" : "no connections"}
                searchable
                virtual
                row-height="30"
                menu-height="280"
                empty-text="No chat connections yet"
                ?disabled=${host._connections.length === 0}
                action-icon="+"
                action-title="Create a connection in Settings → Connections"
                @change=${(e: CustomEvent<{ key: string }>) => host.setConnection(String(e.detail.key))}
                @select-action=${host.openConnections}
              ></ui-picker>
            </label>
            ${host._connections.length === 0
              ? html`<div class="meta">
                  No chat connections yet.
                  <button type="button" class="link" @click=${host.guideConnection}>
                    Create one in Settings → Connections
                  </button>
                </div>`
              : null}

            <div class="promptbook">
              <h4>Promptbook</h4>
              ${defaults.length
                ? html`<div class="chips">
                    ${defaults.map((name) => html`<span class="chip" title="included by the universe/profile">${displayName(name)} · default</span>`)}
                  </div>`
                : null}
              ${host._promptbook.length === 0
                ? html`<div class="muted">No promptbook entries yet.</div>`
                : html`
                    <input
                      placeholder="filter promptbook…"
                      .value=${host._promptFilter}
                      @input=${(e: Event) => host.setPromptFilter((e.target as HTMLInputElement).value)}
                    />
                    <div class="prompt-list">
                      ${extras.length
                        ? extras.map(
                            (entry) => html`<label class="prompt-row">
                              <input
                                type="checkbox"
                                .checked=${host._selectedPrompts.includes(entry.name)}
                                @change=${() => host.togglePrompt(entry.name)}
                              />
                              <span class="prompt-copy" title=${entry.text.slice(0, 300)}>
                                <span>${displayName(entry.name)}</span>
                                ${entry.note ? html`<span class="prompt-note">${entry.note}</span>` : null}
                                <span class="badge">${entry.placement === "post" ? "post" : "static"}</span>
                                <span class="badge">${(entry.scope?.length ? entry.scope : ["user", "party", "universe"]).join("/")}</span>
                              </span>
                            </label>`,
                          )
                        : html`<div class="muted">All entries are already included by default.</div>`}
                    </div>
                  `}
              ${host._selectedPrompts.length
                ? html`<div class="meta">${host._selectedPrompts.length} extra selected</div>`
                : null}
            </div>

            <button ?disabled=${host._busy} @click=${host.create}>${host._busy ? "creating…" : "create chat"}</button>
          </div>
        `
      : null}
    ${host._error ? html`<div class="error">${host._error}</div>` : null}
  `;
}
