import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles, formStyles } from "../ui/styles";
import { api } from "../../api/client";
import type {
  API,
  CacheGroup,
  ClientAddressInfo,
  Connection,
  ConnectionTest,
  ConnectionType,
  ImageSettings,
  ModelInfo,
  ProviderSpec,
  SecretInfo,
  UpstreamProvider,
} from "../../api/types";
import { publishChange } from "../../state/changes";
import { formValue } from "../../state/forms";
import { loadProfile, saveUserConfig, subscribeProfile } from "../../state/profile";
import {
  connections,
  loadCacheGroups,
  profileConnectionDefaults,
  profileDefaultLabel,
  profileDefaultPatch,
} from "../../state/connections";
import type { ProfileConnectionDefaults, ProfileDefaultNeed } from "../../state/connections";
import { loadEffectiveConfig } from "../../state/effective";
import { ModelCatalog, ProviderCatalog } from "../../state/model-catalog";
import { getClientIPHint, setClientIPHint, detectLocalAddresses } from "../../state/client-address";
import { confirmAction } from "../overlays/prompt-dialog";
import {
  aggregateProviderKey,
  renderAPIForm,
  renderConnectionForm,
  defaultConnectionType,
} from "./connection-form-views";
import {
  filterAPIs,
  filterConnections,
  filterSecrets,
  renderAPIsPanel,
  renderCacheAside,
  renderConnectionsPanel,
  renderDefaultMenu,
  renderEditorShell,
  renderEditorStatus,
  renderSecretForm,
  renderSecretsPanel,
} from "./connection-editor-views";
import type { ConnectionDefaultMenu, ConnectionMobileList } from "./connection-editor-views";
import "../ui/ui-tabs";
import {
  DEFAULT_CONTEXT_SIZE,
  defaultChatDraft,
  draftFromChat,
  splitParams,
  type ChatDraft,
} from "../../state/chat-options";
import { apiPayload, connectionPayload } from "../../state/connection-forms";
import {
  connectionScrollDefaults,
  connectionScrollPayload,
  effectiveConnectionScroll,
  hasExplicitShares,
  sharesFromSplit,
  validateAdvancedShares,
  type EffectiveConnectionScroll,
} from "../../state/connection-scroll";
import "../chat/chat-options-editor";
import { errorMessage } from "../../api/errors";

type Selection =
  | { kind: "secret"; name: string | null }
  | { kind: "api"; id: number | null }
  | { kind: "connection"; id: number | null };

type MobileList = ConnectionMobileList;

function mediaMatches(query: string): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(query).matches
  );
}

// Cache collapse is session-only state; a narrow host starts collapsed while
// the three list panels stay side by side until the mobile breakpoint.
function defaultCacheCollapsed(): boolean {
  return mediaMatches("(max-width: 1100px)");
}

// Connections tab: cache-group aside plus three virtualized panels (secrets,
// APIs, connections) and one shared-shell editor for the selected item.
export class SettingsConnections extends LitElement {
  static properties = {
    _apis: { state: true },
    _connections: { state: true },
    _cacheGroups: { state: true },
    _profileDefaults: { state: true },
    _secrets: { state: true },
    _providers: { state: true },
    _clientInfo: { state: true },
    _detecting: { state: true },
    _selection: { state: true },
    _error: { state: true },
    _ok: { state: true },

    _test: { state: true },
    _testing: { state: true },
    _chatDraft: { state: true },
    _contextSizeTouched: { state: true },
    _scrollDraft: { state: true },
    _scrollInclude: { state: true },
    _scrollError: { state: true },
    _scrollPrefillLoading: { state: true },
    _connectionScrollDefaults: { state: true },
    _connectionType: { state: true },
    _connectionApiId: { state: true },
    _connectionModel: { state: true },
    _connectionProvider: { state: true },
    _imageDefaults: { state: true },
    _apiProtocol: { state: true },
    _apiBaseURL: { state: true },
    _apiEndpointMode: { state: true },
    _apiClientSource: { state: true },
    _secretQuery: { state: true },
    _apiQuery: { state: true },
    _connectionQuery: { state: true },
    _connectionTypeFilter: { state: true },
    _cacheQuery: { state: true },
    _cacheCollapsed: { state: true },
    _mobileList: { state: true },
    _defaultMenu: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    formStyles,
    css`
      :host {
        display: flex;
        gap: 10px;
        height: 100%;
        min-height: 0;
        overflow: hidden;
      }
      .cache-aside {
        flex: 0 0 280px;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        overflow: hidden;
      }
      .cache-aside.collapsed {
        flex-basis: 40px;
      }
      .cache-head {
        flex: none;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
      }
      .cache-head strong {
        flex: 1;
        min-width: 0;
        font-size: var(--font-label);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cache-toggle {
        flex: none;
        padding: 0 6px;
        line-height: 18px;
      }
      .cache-filter {
        flex: none;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
      }
      .cache-filter input {
        width: 100%;
        min-width: 0;
        font-size: var(--font-hint);
        padding: 3px 5px;
      }
      .cache-body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 4px;
      }
      .cache-aside.collapsed .cache-head {
        flex-direction: column;
        align-items: center;
        padding: 6px 4px;
        border-bottom: 0;
      }
      .cache-aside.collapsed .cache-head strong {
        writing-mode: vertical-rl;
        font-size: var(--font-hint);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .workspace {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: grid;
        grid-template-rows: minmax(170px, 0.42fr) minmax(0, 1fr);
        gap: 10px;
      }
      .lists-row {
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      .mobile-tabs {
        display: none;
      }
      .panels {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
      }
      .panel {
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        overflow: hidden;
      }
      .panel-head {
        flex: none;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
      }
      .panel-head strong {
        min-width: 0;
        font-size: var(--font-label);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .panel-head .count {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .panel-head button {
        flex: none;
        margin-left: auto;
        padding: 0 7px;
        line-height: 18px;
      }
      .panel-filters {
        flex: none;
        display: grid;
        gap: var(--space-1);
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
      }
      .panel-filters input,
      .panel-filters select {
        width: 100%;
        min-width: 0;
        font-size: var(--font-hint);
        padding: 3px 5px;
      }
      .panel-body {
        flex: 1;
        min-height: 0;
        display: flex;
      }
      .panel-body virtual-list {
        flex: 1;
        min-width: 0;
        min-height: 0;
      }
      .empty {
        padding: var(--space-2);
        font-size: var(--font-label);
        color: var(--muted);
      }
      .cache-group {
        display: grid;
        gap: 3px;
        padding: 4px 2px 6px;
        border-top: 1px dashed var(--border);
      }
      .cache-group:first-of-type {
        border-top: 0;
      }
      .cache-title {
        display: flex;
        flex-direction: column;
        min-width: 0;
        padding: 0 4px;
      }
      .cache-model {
        font-size: var(--font-label);
      }
      .cache-variant {
        display: grid;
        gap: 2px;
        padding-left: 6px;
      }
      .cache-variant-head {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        justify-content: space-between;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .cache-variant.same-cache .cache-label {
        color: var(--accent);
      }
      .cache-member {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 1px;
        text-align: left;
        background: transparent;
        border: 1px solid transparent;
        padding: 2px 5px;
      }
      .cache-member:hover {
        border-color: var(--border);
      }
      .cache-member.same-cache {
        border-color: var(--accent);
        background: rgba(124, 156, 255, 0.08);
      }
      .cache-member.separate-cache {
        opacity: 0.75;
      }
      .badge.separate {
        text-transform: none;
        letter-spacing: 0;
        color: var(--muted);
        border-color: var(--border-strong);
      }
      .badge {
        flex: 0 0 auto;
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 5px;
        font-size: 9px;
        line-height: 14px;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        color: var(--muted);
      }
      .badge.over {
        color: var(--accent);
        border-color: var(--accent);
      }
      .name {
        max-width: 100%;
        font-size: calc(var(--font-label) + 1px);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .meta {
        max-width: 100%;
        font-size: var(--font-hint);
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      main {
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .editor-panel {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
      }
      .editor-head {
        flex: none;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
      }
      .editor-head h3 {
        margin: 0;
        font-size: var(--font-title);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .editor-form {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      .editor-body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 10px;
      }
      .editor-foot {
        flex: none;
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: var(--space-2);
        padding: 8px 10px;
        border-top: 1px solid var(--border);
      }
      .editor-status {
        flex: 1 1 220px;
        min-width: 0;
        max-height: 4em;
        overflow-y: auto;
        font-size: var(--font-label);
      }
      .editor-actions {
        flex: 0 0 auto;
        margin-left: auto;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      h4 {
        margin: 4px 0;
        font-size: var(--font-label);
        color: var(--muted);
      }
      .options {
        display: grid;
        gap: 6px;
      }
      .form-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--space-2);
        align-items: start;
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
      textarea {
        min-height: 3.2em;
      }
      .row-actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .ok {
        color: var(--success);
      }
      .default-menu {
        display: grid;
        gap: 3px;
        min-width: 180px;
      }
      .default-menu-title {
        font-size: var(--font-label);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .default-menu-hint {
        margin-bottom: 2px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .default-role {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 4px;
        border-radius: var(--radius-sm);
        cursor: pointer;
      }
      .default-role.disabled {
        opacity: 0.45;
        cursor: default;
      }
      .default-role input {
        width: auto;
        margin: 0;
        padding: 0;
        accent-color: var(--accent);
      }

      .endpoint-box {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px;
        display: grid;
        gap: 6px;
      }
      .status {
        font-size: var(--font-label);
      }
      @media (max-width: 860px) {
        :host {
          flex-direction: column;
        }
        .cache-aside,
        .cache-aside.collapsed {
          flex: 0 0 auto;
        }
        .cache-aside.collapsed .cache-head {
          flex-direction: row;
          align-items: center;
          padding: 6px 8px;
          border-bottom: 0;
        }
        .cache-aside.collapsed .cache-head strong {
          writing-mode: horizontal-tb;
          font-size: var(--font-label);
          letter-spacing: normal;
          text-transform: none;
          color: var(--text);
        }
        .cache-aside:not(.collapsed) .cache-body {
          max-height: 220px;
        }
        .workspace {
          flex: 1;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .mobile-tabs {
          display: block;
          flex: none;
        }
        .lists-row {
          flex: 0 0 auto;
        }
        .panels {
          display: block;
          height: clamp(180px, 34vh, 320px);
        }
        .panel {
          display: none;
          height: 100%;
        }
        .panel.active {
          display: flex;
        }
        main {
          flex: 1;
          min-height: 0;
        }
      }
      @media (max-width: 1000px) {
        .form-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  declare _apis: API[];
  declare _connections: Connection[];
  declare _cacheGroups: CacheGroup[];
  declare _profileDefaults: ProfileConnectionDefaults;
  declare _secrets: SecretInfo[];
  private detachProfile?: () => void;
  declare _providers: ProviderSpec[];
  declare _clientInfo: ClientAddressInfo | null;
  declare _detecting: boolean;
  declare _selection: Selection | null;
  declare _error: string;
  declare _ok: string;
  private catalog = new ModelCatalog(() => {
    this.applyContextSizeDefault();
    this.requestUpdate();
  });
  private providerCatalog = new ProviderCatalog(() => this.requestUpdate());
  private loadSeq = 0;
  private scrollPrefillSeq = 0;
  get _models(): ModelInfo[] {
    return this.catalog.models;
  }
  get _upstreamProviders(): UpstreamProvider[] {
    return this.providerCatalog.providers;
  }
  get _upstreamProvidersLoading(): boolean {
    return this.providerCatalog.loading;
  }
  get _upstreamProvidersError(): string {
    return this.providerCatalog.error;
  }
  get _upstreamProvidersStale(): boolean {
    return this.providerCatalog.stale;
  }
  get _modelsApiId(): number {
    return this.catalog.apiId;
  }
  get _modelsConnectionId(): number {
    return this.catalog.connectionId;
  }
  get _modelsLoading(): boolean {
    return this.catalog.loading;
  }
  get _modelsError(): string {
    return this.catalog.error;
  }
  get _modelsPath(): string {
    return this.catalog.modelsPath;
  }
  get _modelsFiltered(): boolean {
    return this.catalog.filtered;
  }
  declare _test: ConnectionTest | null;
  declare _testing: boolean;
  declare _chatDraft: ChatDraft;
  declare _contextSizeTouched: boolean;
  declare _scrollDraft: EffectiveConnectionScroll;
  declare _scrollInclude: boolean;
  declare _scrollError: string;
  declare _scrollPrefillLoading: boolean;
  declare _connectionScrollDefaults: EffectiveConnectionScroll;
  declare _connectionType: ConnectionType;
  declare _connectionApiId: number;
  declare _connectionModel: string;
  declare _connectionProvider: string;
  declare _imageDefaults: Partial<ImageSettings>;
  declare _apiProtocol: string;
  declare _apiBaseURL: string;
  declare _apiEndpointMode: "api" | "client" | "fixed" | "bridge";
  declare _apiClientSource: "auto" | "proxy" | "remote" | "hint";
  declare _secretQuery: string;
  declare _apiQuery: string;
  declare _connectionQuery: string;
  declare _connectionTypeFilter: string;
  declare _cacheQuery: string;
  declare _cacheCollapsed: boolean;
  declare _mobileList: MobileList;
  declare _defaultMenu: ConnectionDefaultMenu | null;

  constructor() {
    super();
    this._apis = [];
    this._connections = [];
    this._cacheGroups = [];
    this._profileDefaults = { chat: 0, party: 0, universe: 0, image: 0, image_text: 0 };
    this._secrets = [];
    this._providers = [];
    this._clientInfo = null;
    this._detecting = false;
    this._selection = null;
    this._error = "";
    this._ok = "";

    this._test = null;
    this._testing = false;
    this._chatDraft = defaultChatDraft();
    this._contextSizeTouched = false;
    this._scrollDraft = connectionScrollDefaults();
    this._scrollInclude = false;
    this._scrollError = "";
    this._scrollPrefillLoading = false;
    this._connectionScrollDefaults = connectionScrollDefaults();
    this._connectionType = "chat";
    this._connectionApiId = 0;
    this._connectionModel = "";
    this._connectionProvider = "";
    this._imageDefaults = {};
    this._secretQuery = "";
    this._apiQuery = "";
    this._connectionQuery = "";
    this._connectionTypeFilter = "";
    this._cacheQuery = "";
    this._cacheCollapsed = defaultCacheCollapsed();
    this._mobileList = "connections";
    this._defaultMenu = null;
    this._apiProtocol = "openai";
    this._apiBaseURL = "";
    this._apiEndpointMode = "api";
    this._apiClientSource = "auto";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.detachProfile = subscribeProfile((profile) => {
      this._profileDefaults = profileConnectionDefaults(profile.config);
    });
    void this.load();
  }

  disconnectedCallback(): void {
    this.detachProfile?.();
    this.detachProfile = undefined;
    super.disconnectedCallback();
  }

  // The shell keeps the header/footer fixed; a new selection starts the
  // scrollable body at the top instead of inheriting the previous offset.
  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has("_selection")) return;
    const body = this.renderRoot.querySelector(".editor-body");
    if (body) body.scrollTop = 0;
  }

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    try {
      const [apis, conns, secrets, providers, clientInfo, effective, cacheGroups, profile] =
        await Promise.all([
          api.apis.list(),
          connections.load(true),
          api.secrets.list(),
          api.providers.list(),
          api.clientInfo(),
          loadEffectiveConfig().catch(() => null),
          loadCacheGroups().catch((): CacheGroup[] => []),
          loadProfile(),
        ]);
      // A newer load (triggered by a save or another refresh) owns the view.
      if (seq !== this.loadSeq) return;
      this._apis = apis.apis;
      this._connections = conns;
      this._cacheGroups = cacheGroups;
      this._profileDefaults = profileConnectionDefaults(profile.config);
      this._secrets = secrets.secrets;
      this._providers = providers.providers;
      this._clientInfo = clientInfo;
      this._imageDefaults = effective?.defaults?.image ?? {};
      this._connectionScrollDefaults = connectionScrollDefaults(effective?.connection_scroll);
      this.pruneSelection();
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this._error = errorMessage(err);
    }
  }

  private pruneSelection(): void {
    const sel = this._selection;
    if (!sel) return;
    if (sel.kind === "api" && sel.id !== null && !this._apis.some((a) => a.id === sel.id)) {
      this._selection = null;
    }
    if (
      sel.kind === "connection" &&
      sel.id !== null &&
      !this._connections.some((c) => c.id === sel.id)
    ) {
      this._selection = null;
    }
    if (sel.kind === "secret" && sel.name !== null && !this._secrets.some((s) => s.name === sel.name)) {
      this._selection = null;
    }
    const menu = this._defaultMenu;
    if (menu && !this._connections.some((c) => c.id === menu.connectionId)) {
      this._defaultMenu = null;
    }
  }

  apiFor(id: number): API | undefined {
    return this._apis.find((a) => a.id === id);
  }

  setSecretQuery(value: string): void {
    this._secretQuery = value;
  }

  setAPIQuery(value: string): void {
    this._apiQuery = value;
  }

  setConnectionQuery(value: string): void {
    this._connectionQuery = value;
  }

  setConnectionTypeFilter(value: string): void {
    this._connectionTypeFilter = value;
  }

  setCacheQuery(value: string): void {
    this._cacheQuery = value;
  }

  toggleCache(): void {
    this._cacheCollapsed = !this._cacheCollapsed;
  }

  /** Typed virtual-list selection key; a new-item selection stays unselected. */
  selectedKey(kind: Selection["kind"]): string | null {
    const sel = this._selection;
    if (!sel || sel.kind !== kind) return null;
    if (sel.kind === "secret") return sel.name === null ? null : `secret:${sel.name}`;
    return sel.id === null ? null : `${sel.kind}:${sel.id}`;
  }

  apiLabel(id: number): string {
    const a = this.apiFor(id);
    return a ? `${a.name || a.protocol} · ${a.protocol} #${a.id}` : `api #${id}`;
  }

  providerSpec(key: string): ProviderSpec | undefined {
    return this._providers.find((p) => p.key === key);
  }

  providerForApi(id: number): ProviderSpec | undefined {
    const a = this.apiFor(id);
    return a ? this.providerSpec(a.protocol) : undefined;
  }

  private selectedAPI(): API | undefined {
    const sel = this._selection;
    return sel?.kind === "api" && sel.id !== null ? this.apiFor(sel.id) : undefined;
  }

  private selectedConnection(): Connection | undefined {
    const sel = this._selection;
    return sel?.kind === "connection" && sel.id !== null
      ? this._connections.find((c) => c.id === sel.id)
      : undefined;
  }

  selectedConnectionId(): number | null {
    const sel = this._selection;
    return sel?.kind === "connection" ? sel.id : null;
  }

  secretInUse(name: string): boolean {
    return this._apis.some((a) => a.config?.secret_name === name);
  }

  private connectionsChanged(): void {
    connections.invalidate();
    publishChange("connections");
  }

  /** One popover at a time, anchored to the clicked row star. */
  openDefaultMenu(connectionId: number, anchor: HTMLElement): void {
    this._defaultMenu = { connectionId, anchor };
  }

  closeDefaultMenu(): void {
    this._defaultMenu = null;
  }

  /**
   * Quick set for one profile default through the shared sparse profile patch.
   * Selecting the current value is a no-op, so an unset default stays absent
   * instead of being written as 0. Unsetting clears only that type's owners.
   */
  async setProfileDefault(need: ProfileDefaultNeed, id: number): Promise<void> {
    const value = Number.isFinite(id) && id > 0 ? Math.trunc(id) : 0;
    if (this._profileDefaults[need] === value) return;
    const previous = this._profileDefaults;
    this._profileDefaults = { ...previous, [need]: value };
    this._error = "";
    this._ok = "";
    try {
      const { config, clear } = profileDefaultPatch(need, value);
      const saved = await saveUserConfig(config, clear);
      this._profileDefaults = profileConnectionDefaults(saved);
      const label = profileDefaultLabel(need);
      this._ok =
        value > 0 ? `${label} default saved` : `${label} default unset`;
    } catch (err) {
      this._profileDefaults = previous;
      this._error = errorMessage(err);
    }
  }

  isSelected(kind: Selection["kind"], key: string | number | null): boolean {
    const sel = this._selection;
    if (!sel || sel.kind !== kind) return false;
    if (kind === "secret") return sel.kind === "secret" && sel.name === key;
    return sel.kind !== "secret" && sel.id === key;
  }

  select(kind: Selection["kind"], key: string | number | null): void {
    this.closeDefaultMenu();
    this._error = "";
    this._ok = "";
    this._test = null;
    this.catalog.clearError();
    // Cache members live outside the compact tab strip; selecting one reveals
    // the Connections panel instead of leaving the active tab on another list.
    if (kind === "connection" && mediaMatches("(max-width: 860px)")) {
      this._mobileList = "connections";
    }
    if (kind === "secret") {
      this._selection = { kind, name: key as string | null };
      this.providerCatalog.reset();
      return;
    }
    if (kind === "api") {
      this._selection = { kind, id: key as number | null };
      const a = key === null ? undefined : this.apiFor(Number(key));
      const protocol = a?.protocol ?? "openai";
      this._apiProtocol = protocol;
      this._apiBaseURL = a?.connection ?? "";
      this._apiEndpointMode = (a?.config?.endpoint?.mode ?? "api") as typeof this._apiEndpointMode;
      this._apiClientSource = (a?.config?.endpoint?.client?.source ?? "auto") as typeof this._apiClientSource;
      this.providerCatalog.reset();
      if (a?.id) void this.loadClientInfo(a.id).then(() => this.maybeDetectAddress(a));
      return;
    }
    this._selection = { kind: "connection", id: key as number | null };
    const conn = this.selectedConnection();
    const apiId = conn?.api_id ?? this._apis[0]?.id ?? 0;
    this._connectionApiId = apiId;
    this._apiProtocol = this.apiFor(apiId)?.protocol ?? "openai";
    this._connectionType = conn?.type ?? defaultConnectionType(this.providerForApi(apiId));
    this._connectionModel = conn?.config?.model ?? "";
    this._connectionProvider = conn?.provider ?? "";
    this.resetChatDraft(conn);
    this.resetConnectionScroll(conn);
    if (conn?.id) void this.loadConnectionModels(conn.id, false, this._connectionType);
    else if (apiId) void this.loadModels(apiId, false, this._connectionType);
    this.refreshProviders(apiId, this._connectionModel);
  }

  /** Rebuilds the structured chat draft from a connection's params.chat. */
  private resetChatDraft(conn?: Connection): void {
    const { chat } = splitParams((conn?.config?.params ?? {}) as Record<string, unknown>);
    const draft = draftFromChat(chat);
    this._contextSizeTouched = draft.context_size !== null;
    if (draft.context_size === null) draft.context_size = this.defaultContextSize();
    this._chatDraft = draft;
  }

  private modelContextWindow(): number {
    if (!this.modelsMatchSelection()) return 0;
    return this._models.find((m) => m.id === this._connectionModel)?.context_window ?? 0;
  }

  // The model catalog is cached across selections; only trust it when it was
  // produced for the current connection (or the current API for a new row).
  private modelsMatchSelection(): boolean {
    const conn = this._selection?.kind === "connection" ? this.selectedConnection() : undefined;
    if (conn?.id) return this.catalog.connectionId === conn.id;
    return this.catalog.connectionId === 0 && this.catalog.apiId === this._connectionApiId;
  }

  private defaultContextSize(): number {
    const modelMax = this.modelContextWindow();
    return modelMax > 0 ? modelMax : DEFAULT_CONTEXT_SIZE;
  }

  // Context size is required in the UI. Fill it from the model catalog while
  // the user has not edited it; never overwrite an explicit value.
  private applyContextSizeDefault(): void {
    if (this._selection?.kind !== "connection") return;
    if (this._contextSizeTouched) return;
    if (this._connectionType !== "chat" && this._connectionType !== "multimodal") return;
    const current = this._chatDraft.context_size;
    const modelMax = this.modelContextWindow();
    if (modelMax > 0) {
      if (current !== modelMax) {
        this._chatDraft = { ...this._chatDraft, context_size: modelMax };
      }
      return;
    }
    if (current === null || current <= 0) {
      this._chatDraft = { ...this._chatDraft, context_size: DEFAULT_CONTEXT_SIZE };
    }
  }

  /**
   * Rebuilds the connection Scroll draft. A stored block is included on save;
   * an absent block is prefilled from the shipped defaults and stays omitted
   * until the user edits it.
   */
  private resetConnectionScroll(conn?: Connection): void {
    const stored = conn?.config?.scroll;
    this.scrollPrefillSeq++;
    this._scrollDraft = effectiveConnectionScroll(stored, this._connectionScrollDefaults);
    this._scrollInclude = !!stored;
    this._scrollError = "";
    this._scrollPrefillLoading = false;
  }

  onChatDraft = (e: CustomEvent<ChatDraft>): void => {
    if (e.detail.context_size !== this._chatDraft.context_size) {
      this._contextSizeTouched = true;
    }
    this._chatDraft = e.detail;
  };

  onConnectionScroll = (value: EffectiveConnectionScroll): void => {
    this._scrollDraft = value;
    this._scrollInclude = true;
    this._scrollError = "";
  };

  onScrollModeChange = (mode: "simple" | "advanced"): void => {
    this._scrollError = "";
    const budget = { ...this._scrollDraft.budget, mode };
    this._scrollDraft = { ...this._scrollDraft, budget };
    this._scrollInclude = true;
    if (mode === "advanced" && !hasExplicitShares(budget)) {
      void this.prefillScrollShares(false);
    }
  };

  recomputeScrollShares = (): void => {
    void this.prefillScrollShares(true);
  };

  // Fill Advanced shares from the server-owned Simple split. Only absent
  // shares are filled automatically; Recompute forces a replacement.
  private async prefillScrollShares(force: boolean): Promise<void> {
    if (!force && hasExplicitShares(this._scrollDraft.budget)) return;
    const contextSize = this._chatDraft.context_size;
    if (!contextSize || contextSize <= 0) {
      this._scrollError = "Set a context size before calculating shares.";
      return;
    }
    const seq = ++this.scrollPrefillSeq;
    this._scrollPrefillLoading = true;
    this._scrollError = "";
    try {
      const split = await api.connections.scrollShares({
        context_size: contextSize,
        preset: this._scrollDraft.budget.preset,
        ramp_min: this._scrollDraft.budget.ramp_min,
        ramp_max: this._scrollDraft.budget.ramp_max,
      });
      if (seq !== this.scrollPrefillSeq || this._scrollDraft.budget.mode !== "advanced") return;
      this._scrollDraft = {
        ...this._scrollDraft,
        budget: {
          ...this._scrollDraft.budget,
          shares: sharesFromSplit(split),
        },
      };
      this._scrollInclude = true;
    } catch (err) {
      if (seq === this.scrollPrefillSeq) this._scrollError = errorMessage(err);
    } finally {
      if (seq === this.scrollPrefillSeq) this._scrollPrefillLoading = false;
    }
  }

  onConnectionModel = (value: string): void => {
    this._connectionModel = value;
    if (!this._contextSizeTouched) {
      const modelMax = this.modelContextWindow();
      this._chatDraft = {
        ...this._chatDraft,
        context_size: modelMax > 0 ? modelMax : DEFAULT_CONTEXT_SIZE,
      };
    }
    const apiId = this._connectionApiId || this.selectedConnection()?.api_id || this._apis[0]?.id || 0;
    this.refreshProviders(apiId, value);
  };

  onConnectionProvider = (value: string): void => {
    this._connectionProvider = value;
  };

  loadModels(apiId: number, force = false, type?: string, all = false): Promise<void> {
    return this.catalog.loadAPI(apiId, force, type, all);
  }

  loadConnectionModels(connId: number, force = false, type?: string, all = false): Promise<void> {
    return this.catalog.loadConnection(connId, force, type, all);
  }

  loadProviders(apiId: number, protocol: string, model: string, force = false): Promise<void> {
    return this.providerCatalog.load(apiId, protocol, model, force);
  }

  resetProviders(): void {
    this.providerCatalog.reset();
  }

  private refreshProviders(apiId: number, model: string): void {
    const key = aggregateProviderKey(this._providers, this.apiFor(apiId));
    if (key) void this.loadProviders(apiId, key, model);
    else this.providerCatalog.reset();
  }

  private async loadClientInfo(apiId?: number): Promise<void> {
    try {
      this._clientInfo = await api.clientInfo({ apiId });
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private selectedEndpointAPIId(): number | undefined {
    const sel = this._selection;
    if (sel?.kind === "api") return sel.id ?? undefined;
    if (sel?.kind === "connection") return this.selectedConnection()?.api_id;
    return undefined;
  }

  async detectAddress(): Promise<void> {
    this._detecting = true;
    try {
      const found = await detectLocalAddresses();
      if (found.length > 0) {
        setClientIPHint(found[0]);
        this._ok = `detected client address ${found[0]}`;
        await this.loadClientInfo(this.selectedEndpointAPIId());
      } else {
        this._error = "WebRTC did not expose a LAN address; enter it manually";
      }
    } finally {
      this._detecting = false;
    }
  }

  private async maybeDetectAddress(a?: API): Promise<void> {
    if (!a?.config?.endpoint || a.config.endpoint.mode !== "client") return;
    if (a.config.endpoint.client?.use_webrtc === false) return;
    if (getClientIPHint()) return;
    this._detecting = true;
    try {
      const found = await detectLocalAddresses();
      if (found.length > 0) {
        setClientIPHint(found[0]);
        await this.loadClientInfo(a.id);
      }
    } finally {
      this._detecting = false;
    }
  }

  saveHint(value: string): void {
    setClientIPHint(value);
    void this.loadClientInfo(this.selectedEndpointAPIId());
  }

  async saveAPI(e: Event, existing?: API): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    this._error = "";
    this._ok = "";
    try {
      const payload = apiPayload(form, existing);
      const saved = existing
        ? await api.apis.update(existing.id, payload)
        : await api.apis.create(payload);
      this._ok = existing ? "API saved" : "API created";
      await this.load();
      this._selection = { kind: "api", id: saved.id };
      this._apiProtocol = saved.protocol;
      this._apiBaseURL = saved.connection ?? "";
      this._apiEndpointMode = (saved.config?.endpoint?.mode ?? "api") as typeof this._apiEndpointMode;
      this._apiClientSource = (saved.config?.endpoint?.client?.source ?? "auto") as typeof this._apiClientSource;
      void this.loadClientInfo(saved.id).then(() => this.maybeDetectAddress(saved));
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  async deleteAPI(id: number): Promise<void> {
    if (!(await confirmAction(
      "Delete API",
      "Delete this API? Connections under it must be removed first.",
      true,
      "Delete",
    ))) return;
    try {
      await api.apis.remove(id);
      if (this._selection?.kind === "api" && this._selection.id === id) this._selection = null;
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  async saveConnection(e: Event, existing?: Connection): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    this._error = "";
    this._ok = "";
    try {
      const apiId = Number(formValue(form, "api_id"));
      const providerKey = this.apiFor(apiId)?.protocol ?? this._apiProtocol;
      const type = formValue(form, "type") as ConnectionType;
      const chatScroll = type === "chat" || type === "multimodal";
      if (chatScroll && (!this._chatDraft.context_size || this._chatDraft.context_size <= 0)) {
        this._error = "Context size is required.";
        return;
      }
      if (chatScroll && this._scrollDraft.budget.mode === "advanced") {
        const invalid = validateAdvancedShares(this._scrollDraft.budget);
        if (invalid) {
          this._error = invalid;
          return;
        }
      }
      const payload = connectionPayload(form, {
        providerKey,
        chatDraft: this._chatDraft,
        scroll:
          chatScroll && this._scrollInclude
            ? connectionScrollPayload(this._scrollDraft)
            : undefined,
      });
      const saved = existing
        ? await api.connections.update(existing.id, payload)
        : await api.connections.create(payload);
      this._ok = existing ? "connection saved" : "connection created";
      await this.load();
      this.connectionsChanged();
      this._selection = { kind: "connection", id: saved.id };
      this._connectionType = saved.type;
      this._connectionApiId = saved.api_id;
      this._connectionModel = saved.config?.model ?? "";
      this._connectionProvider = saved.provider ?? "";
      this._apiProtocol = this.apiFor(saved.api_id)?.protocol ?? this._apiProtocol;
      this.resetChatDraft(saved);
      this.resetConnectionScroll(saved);
      this._test = null;
      void this.loadConnectionModels(saved.id, true);
      this.refreshProviders(saved.api_id, this._connectionModel);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  async deleteConnection(id: number): Promise<void> {
    if (!(await confirmAction("Delete connection", "Delete this connection?", true, "Delete"))) return;
    try {
      await api.connections.remove(id);
      this.connectionsChanged();
      if (this._selection?.kind === "connection" && this._selection.id === id) {
        this._selection = null;
      }
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  async copyConnection(c: Connection): Promise<void> {
    this._error = "";
    this._ok = "";
    try {
      const { id: _id, ...rest } = c;
      const copy = await api.connections.create({ ...rest, name: `${c.name} COPY` });
      this._ok = `copied to ${copy.name}`;
      await this.load();
      this.connectionsChanged();
      this.select("connection", copy.id);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  async testConnection(c: Connection): Promise<void> {
    this._testing = true;
    this._test = null;
    try {
      this._test = await api.connections.test(c.id);
    } catch (err) {
      this._test = {
        ok: false,
        latency_ms: 0,
        error: errorMessage(err),
      };
    } finally {
      this._testing = false;
    }
  }

  async saveSecret(e: Event, existing: string | null): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const name = (existing ?? formValue(form, "name")).trim();
    const value = formValue(form, "value");
    const account = formValue(form, "account").trim();
    if (!name || !value) {
      this._error = "secret name and value are required";
      return;
    }
    this._error = "";
    this._ok = "";
    try {
      await api.secrets.set(name, value, account);
      await this.load();
      this._selection = { kind: "secret", name };
      this._ok = existing ? "secret updated" : "secret created";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  async deleteSecret(name: string): Promise<void> {
    if (!(await confirmAction("Delete secret", `Delete secret "${name}"?`, true, "Delete"))) return;
    try {
      await api.secrets.remove(name);
      if (this._selection?.kind === "secret" && this._selection.name === name) {
        this._selection = null;
      }
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private emptyEditor(title: string, message: string) {
    return renderEditorShell(
      title,
      {
        body: html`<div class="muted">${message}</div>`,
        footer: html``,
        submit: (e: Event) => e.preventDefault(),
      },
      renderEditorStatus(this),
    );
  }

  private renderEditor() {
    const sel = this._selection;
    if (!sel) {
      return this.emptyEditor(
        "Connections",
        "Select an item on the left, or create one with a + button.",
      );
    }
    if (sel.kind === "secret") return renderSecretForm(this, sel.name);
    if (sel.kind === "api") {
      if (sel.id === null) return renderAPIForm(this);
      const a = this.selectedAPI();
      return a ? renderAPIForm(this, a) : this.emptyEditor("Provider endpoint", "API not found.");
    }
    if (sel.id === null) return renderConnectionForm(this);
    const c = this.selectedConnection();
    return c ? renderConnectionForm(this, c) : this.emptyEditor("Connection", "Connection not found.");
  }

  render() {
    const counts = {
      secrets: filterSecrets(this._secrets, this._secretQuery).length,
      apis: filterAPIs(this._apis, this._apiQuery).length,
      connections: filterConnections(
        this._connections,
        this._connectionQuery,
        this._connectionTypeFilter,
        (id) => this.apiLabel(id),
      ).length,
    };
    return html`
      <datalist id="secretNames">
        ${this._secrets.map((s) => html`<option value=${s.name}></option>`)}
      </datalist>
      ${renderCacheAside(this)}
      <div class="workspace">
        <div class="lists-row">
          <ui-tabs
            class="mobile-tabs"
            panel-prefix="connections-"
            .tabs=${[
              { id: "secrets", label: `Secrets (${counts.secrets})` },
              { id: "apis", label: `APIs (${counts.apis})` },
              { id: "connections", label: `Connections (${counts.connections})` },
            ]}
            .active=${this._mobileList}
            @tab-change=${(e: CustomEvent<string>) => {
              this.closeDefaultMenu();
              this._mobileList = e.detail as MobileList;
            }}
          ></ui-tabs>
          <div class="panels" @list-scroll=${() => this.closeDefaultMenu()}>
            ${renderSecretsPanel(this)} ${renderAPIsPanel(this)}
            ${renderConnectionsPanel(this)}
          </div>
        </div>
        <main>${this.renderEditor()}</main>
      </div>
      ${renderDefaultMenu(this)}
    `;
  }
}

customElements.define("settings-connections", SettingsConnections);
