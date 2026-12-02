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
import { renderConnectionNav, renderSecretForm } from "./connection-editor-views";
import {
  defaultChatDraft,
  draftFromChat,
  splitParams,
  type ChatDraft,
} from "../../state/chat-options";
import { apiPayload, connectionPayload } from "../../state/connection-forms";
import "../chat/chat-options-editor";
import { errorMessage } from "../../api/errors";

type Selection =
  | { kind: "secret"; name: string | null }
  | { kind: "api"; id: number | null }
  | { kind: "connection"; id: number | null };

// Connections tab: master-detail editor for secrets, APIs, and their
// downstream connections (provider discovery + connection testing).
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
    _connectionType: { state: true },
    _connectionApiId: { state: true },
    _connectionModel: { state: true },
    _connectionProvider: { state: true },
    _imageDefaults: { state: true },
    _apiProtocol: { state: true },
    _apiBaseURL: { state: true },
    _apiEndpointMode: { state: true },
    _apiClientSource: { state: true },
    _navQuery: { state: true },
    _navType: { state: true },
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
      }
      nav {
        flex: 0 0 260px;
        min-height: 0;
        overflow: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 6px;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
      }
      .group {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .profile-defaults {
        gap: 4px;
        padding-bottom: 6px;
        border-bottom: 1px dashed var(--border);
      }
      .default-row {
        display: grid;
        gap: 2px;
      }
      .default-label {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .default-row ui-picker {
        display: block;
        width: 100%;
        font-size: var(--font-label);
      }
      .nav-tools {
        position: sticky;
        top: 0;
        z-index: 1;
        display: grid;
        gap: var(--space-1);
        padding-bottom: 4px;
        background: var(--panel);
      }
      .nav-tools input,
      .nav-tools select {
        font-size: var(--font-hint);
        padding: 3px 5px;
      }
      .group-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 2px 4px;
        font-size: var(--font-hint);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .group-head button {
        padding: 0 7px;
        line-height: 18px;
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
      .row {
        display: flex;
        gap: 2px;
        align-items: stretch;
      }
      .item {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        text-align: left;
        background: transparent;
        border: 1px solid transparent;
        padding: 3px 6px;
      }
      .line {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        width: 100%;
        min-width: 0;
      }
      .line .name {
        flex: 1;
        min-width: 0;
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
      .badge.type-chat {
        color: var(--accent);
        border-color: var(--accent);
      }
      .badge.type-image {
        color: var(--success);
        border-color: var(--success);
      }
      .badge.type-multimodal {
        color: var(--dialogue);
        border-color: var(--dialogue);
      }
      .badge.type-image_textgen {
        color: var(--muted);
        border-color: var(--border-strong);
      }
      .badge.over {
        color: var(--accent);
        border-color: var(--accent);
      }
      .item:hover {
        border-color: var(--border);
      }
      .item.selected {
        border-color: var(--accent);
        background: rgba(124, 156, 255, 0.08);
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
      .del {
        padding: 0 5px;
        color: var(--danger);
        border-color: transparent;
        background: transparent;
      }
      .del:hover {
        color: var(--danger);
        border-color: var(--danger);
      }
      .copy {
        padding: 0 5px;
        color: var(--muted);
        border-color: transparent;
        background: transparent;
      }
      .copy:hover {
        color: var(--text);
        border-color: var(--border);
      }
      main {
        flex: 1;
        min-width: 0;
        min-height: 0;
        overflow: auto;
        padding: 2px 4px;
      }
      h3 {
        margin: 0 0 8px;
        font-size: var(--font-title);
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
      form.grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--space-2);
        max-width: 860px;
        align-items: start;
      }
      .full {
        grid-column: 1 / -1;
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

      .endpoint-box {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px;
        display: grid;
        gap: 6px;
      }
      .status {
        grid-column: 1 / -1;
        font-size: var(--font-label);
        border-top: 1px dashed var(--border);
        padding-top: 6px;
      }
      @media (max-width: 780px) {
        :host {
          flex-direction: column;
        }
        nav {
          flex: 0 0 auto;
          max-height: 38vh;
        }
        .grid {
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
  private catalog = new ModelCatalog(() => this.requestUpdate());
  private providerCatalog = new ProviderCatalog(() => this.requestUpdate());
  private loadSeq = 0;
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
  declare _connectionType: ConnectionType;
  declare _connectionApiId: number;
  declare _connectionModel: string;
  declare _connectionProvider: string;
  declare _imageDefaults: Partial<ImageSettings>;
  declare _apiProtocol: string;
  declare _apiBaseURL: string;
  declare _apiEndpointMode: "api" | "client" | "fixed" | "bridge";
  declare _apiClientSource: "auto" | "proxy" | "remote" | "hint";
  declare _navQuery: string;
  declare _navType: string;

  constructor() {
    super();
    this._apis = [];
    this._connections = [];
    this._cacheGroups = [];
    this._profileDefaults = { party: 0, image: 0, image_text: 0 };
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
    this._connectionType = "chat";
    this._connectionApiId = 0;
    this._connectionModel = "";
    this._connectionProvider = "";
    this._imageDefaults = {};
    this._navQuery = "";
    this._navType = "";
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
  }

  apiFor(id: number): API | undefined {
    return this._apis.find((a) => a.id === id);
  }

  setNavQuery(value: string): void {
    this._navQuery = value;
  }

  setNavType(value: string): void {
    this._navType = value;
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
      this._ok =
        value > 0
          ? `${need.replace("_", " ")} default saved`
          : `${need.replace("_", " ")} default unset`;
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
    this._error = "";
    this._ok = "";
    this._test = null;
    this.catalog.clearError();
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
    if (conn?.id) void this.loadConnectionModels(conn.id, false, this._connectionType);
    else if (apiId) void this.loadModels(apiId, false, this._connectionType);
    this.refreshProviders(apiId, this._connectionModel);
  }

  /** Rebuilds the structured chat draft from a connection's params.chat. */
  private resetChatDraft(conn?: Connection): void {
    const { chat } = splitParams((conn?.config?.params ?? {}) as Record<string, unknown>);
    this._chatDraft = draftFromChat(chat);
  }

  onChatDraft = (e: CustomEvent<ChatDraft>): void => {
    this._chatDraft = e.detail;
  };

  onConnectionModel = (value: string): void => {
    this._connectionModel = value;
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
      const payload = connectionPayload(form, {
        providerKey,
        chatDraft: this._chatDraft,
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

  private renderEditor() {
    const sel = this._selection;
    if (!sel) {
      return html`<div class="muted">Select an item on the left, or create one with a + button.</div>`;
    }
    if (sel.kind === "secret") return renderSecretForm(this, sel.name);
    if (sel.kind === "api") {
      if (sel.id === null) return renderAPIForm(this);
      const a = this.selectedAPI();
      return a ? renderAPIForm(this, a) : html`<div class="muted">API not found.</div>`;
    }
    if (sel.id === null) return renderConnectionForm(this);
    const c = this.selectedConnection();
    return c ? renderConnectionForm(this, c) : html`<div class="muted">Connection not found.</div>`;
  }

  render() {
    return html`
      <datalist id="secretNames">
        ${this._secrets.map((s) => html`<option value=${s.name}></option>`)}
      </datalist>
      ${renderConnectionNav(this)}
      <main>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${this._ok ? html`<div class="ok">${this._ok}</div>` : null}
        ${this.renderEditor()}
      </main>
    `;
  }
}

customElements.define("settings-connections", SettingsConnections);
