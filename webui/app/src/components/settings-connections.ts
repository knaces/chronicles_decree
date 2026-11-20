import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import type {
  API,
  ClientAddressInfo,
  Connection,
  ConnectionTest,
  EndpointConfig,
  ImageDefaults,
  ModelInfo,
  ProviderSpec,
  SecretInfo,
} from "../api/types";
import { sync } from "../state/sync";
import { formValue } from "../state/forms";
import { connections } from "../state/connections";
import { loadDefaults } from "../state/defaults";
import { ModelCatalog } from "../state/model-catalog";
import { getClientIPHint, setClientIPHint, detectLocalAddresses } from "../state/client-address";
import { confirmAction } from "./prompt-dialog";
import { renderAPIForm, renderConnectionForm, defaultConnectionType } from "./connection-form-views";
import { renderConnectionNav, renderSecretForm } from "./connection-editor-views";
import {
  defaultChatDraft,
  draftFromChat,
  mergeChat,
  splitParams,
  validateChatDraft,
  type ChatDraft,
} from "../state/chat-options";
import "./chat-options-editor";

function parseObject(text: string, label: string): Record<string, unknown> {
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: expected a JSON object`);
  }
  return value as Record<string, unknown>;
}

function headers(text: string, label: string): Record<string, string> {
  return parseObject(text, label) as Record<string, string>;
}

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
        border-radius: 8px;
        background: var(--panel);
      }
      .group {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .nav-tools {
        position: sticky;
        top: 0;
        z-index: 1;
        display: grid;
        gap: 4px;
        padding-bottom: 4px;
        background: var(--panel);
      }
      .nav-tools input,
      .nav-tools select {
        font-size: 11px;
        padding: 3px 5px;
      }
      .group-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 2px 4px;
        font-size: 11px;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .group-head button {
        padding: 0 7px;
        line-height: 18px;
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
        gap: 4px;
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
      .item:hover {
        border-color: var(--border);
      }
      .item.selected {
        border-color: var(--accent);
        background: rgba(124, 156, 255, 0.08);
      }
      .name {
        max-width: 100%;
        font-size: 13px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .meta {
        max-width: 100%;
        font-size: 11px;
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
        font-size: 15px;
      }
      h4 {
        margin: 4px 0;
        font-size: 12px;
        color: var(--muted);
      }
      .options {
        display: grid;
        gap: 6px;
      }
      form.grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        max-width: 860px;
        align-items: start;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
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
        border-radius: 4px;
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
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
      .muted {
        color: var(--muted);
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      .endpoint-box {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
        display: grid;
        gap: 6px;
      }
      .status {
        grid-column: 1 / -1;
        font-size: 12px;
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
  declare _secrets: SecretInfo[];
  declare _providers: ProviderSpec[];
  declare _clientInfo: ClientAddressInfo | null;
  declare _detecting: boolean;
  declare _selection: Selection | null;
  declare _error: string;
  declare _ok: string;
  private catalog = new ModelCatalog(() => this.requestUpdate());
  get _models(): ModelInfo[] {
    return this.catalog.models;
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
  declare _connectionType: "chat" | "image" | "multimodal" | "image_textgen";
  declare _connectionApiId: number;
  declare _connectionModel: string;
  declare _imageDefaults: ImageDefaults;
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
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [apis, conns, secrets, providers, clientInfo, defaults] = await Promise.all([
        api.apis.list(),
        connections.load(true),
        api.secrets.list(),
        api.providers.list(),
        api.clientInfo(),
        loadDefaults().catch(() => null),
      ]);
      this._apis = apis.apis;
      this._connections = conns;
      this._secrets = secrets.secrets;
      this._providers = providers.providers;
      this._clientInfo = clientInfo;
      this._imageDefaults = defaults?.user.image ?? {};
      this.pruneSelection();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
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

  secretInUse(name: string): boolean {
    return this._apis.some((a) => a.config?.secret_name === name);
  }

  private connectionsChanged(): void {
    connections.invalidate();
    sync.post({ type: "CONNECTIONS_CHANGED" });
    window.dispatchEvent(new CustomEvent("chronicles:connections-changed"));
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
    this.resetChatDraft(conn);
    if (conn?.id) void this.loadConnectionModels(conn.id, false, this._connectionType);
    else if (apiId) void this.loadModels(apiId, false, this._connectionType);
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
  };

  loadModels(apiId: number, force = false, type?: string, all = false): Promise<void> {
    return this.catalog.loadAPI(apiId, force, type, all);
  }

  loadConnectionModels(connId: number, force = false, type?: string, all = false): Promise<void> {
    return this.catalog.loadConnection(connId, force, type, all);
  }

  private async loadClientInfo(apiId?: number): Promise<void> {
    try {
      this._clientInfo = await api.clientInfo({ apiId });
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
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
      const protocol = formValue(form, "protocol").trim() || "openai";
      const endpointMode = formValue(form, "endpoint_mode") || "api";
      const connection = endpointMode === "api"
        ? formValue(form, "connection").trim()
        : (existing?.connection ?? "").trim();
      const payload: Omit<API, "id"> = {
        name: formValue(form, "name").trim() || protocol,
        connection,
        protocol,
        config: {
          name: formValue(form, "name").trim() || protocol,
          endpoint: this.apiEndpoint(form),
          secret_name: formValue(form, "secret_name").trim() || undefined,
          auth_scheme: formValue(form, "auth_scheme") || undefined,
          headers: headers(formValue(form, "headers"), "headers"),
          max_concurrency: Number(formValue(form, "max_concurrency")) || undefined,
        },
      };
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
      this._error = err instanceof Error ? err.message : String(err);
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
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private apiEndpoint(form: HTMLFormElement): EndpointConfig {
    const mode = (formValue(form, "endpoint_mode") || "api") as EndpointConfig["mode"];
    const endpoint: EndpointConfig = { mode };
    if (mode === "fixed" || mode === "client") {
      endpoint.scheme = (formValue(form, "endpoint_scheme") || "http") as EndpointConfig["scheme"];
      endpoint.port = Number(formValue(form, "endpoint_port")) || undefined;
    }
    if (mode === "fixed") {
      endpoint.host = formValue(form, "endpoint_host").trim();
    }
    if (mode === "client") {
      endpoint.client = {
        source: (formValue(form, "client_source") || "auto") as NonNullable<EndpointConfig["client"]>["source"],
        trust_proxy: (form.elements.namedItem("trust_proxy") as HTMLInputElement | null)?.checked ?? false,
        use_webrtc: (form.elements.namedItem("use_webrtc") as HTMLInputElement | null)?.checked ?? false,
      };
    }
    return endpoint;
  }

  private providerConfig(form: HTMLFormElement, providerKey: string): Record<string, unknown> | undefined {
    if (providerKey !== "koboldcpp") return undefined;
    return {
      prompt_template: formValue(form, "kobold_prompt_template").trim() || undefined,
      max_context_length: Number(formValue(form, "kobold_max_context_length")) || undefined,
      rep_pen: Number(formValue(form, "kobold_rep_pen")) || undefined,
    };
  }

  async saveConnection(e: Event, existing?: Connection): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    this._error = "";
    this._ok = "";
    try {
      const type = formValue(form, "type") as Connection["type"];
      const apiId = Number(formValue(form, "api_id"));
      const providerKey = this.apiFor(apiId)?.protocol ?? this._apiProtocol;
      let params: Record<string, unknown>;
      if (type === "chat") {
        const other = parseObject(formValue(form, "other_params"), "other params");
        const advanced = parseObject(formValue(form, "advanced_chat"), "advanced chat JSON");
        const bodyRaw = formValue(form, "request_json").trim();
        const body = bodyRaw ? parseObject(bodyRaw, "body JSON") : null;
        const invalid = validateChatDraft(this._chatDraft);
        if (invalid) throw new Error(invalid);
        const chat = mergeChat(this._chatDraft, advanced, body);
        params = { ...other };
        if (Object.keys(chat).length > 0) params.chat = chat;
      } else {
        params = parseObject(formValue(form, "params"), "params");
      }

      const payload: Omit<Connection, "id"> = {
        type,
        name: formValue(form, "name"),
        api_id: apiId,
        config: {
          model: formValue(form, "model").trim(),
          provider_config: this.providerConfig(form, providerKey),
          tokenizer: formValue(form, "tokenizer") || undefined,
          params,
          extra_header: headers(formValue(form, "extra_header"), "extra_header"),
          max_concurrency: Number(formValue(form, "max_concurrency")) || undefined,
          party_specialized: (form.elements.namedItem("party_specialized_enabled") as HTMLInputElement | null)?.checked
            ? {
                enabled: true,
                min_window: Number(formValue(form, "party_specialized_min")) || 24000,
                max_window: Number(formValue(form, "party_specialized_max")) || 48000,
              }
            : undefined,
          multimodal:
            type === "multimodal"
              ? {
                  image: (form.elements.namedItem("mm_image") as HTMLInputElement | null)?.checked ?? false,
                  audio_generate: (form.elements.namedItem("mm_audio_generate") as HTMLInputElement | null)?.checked ?? false,
                  audio_stream: (form.elements.namedItem("mm_audio_stream") as HTMLInputElement | null)?.checked ?? false,
                  documents: (form.elements.namedItem("mm_documents") as HTMLInputElement | null)?.checked ?? false,
                }
              : undefined,
          image_textgen_pre: formValue(form, "image_textgen_pre").trim() || undefined,
          image_textgen_post: formValue(form, "image_textgen_post").trim() || undefined,
          image_width: Number(formValue(form, "image_width")) || undefined,
          image_height: Number(formValue(form, "image_height")) || undefined,
          image_steps: Number(formValue(form, "image_steps")) || undefined,
          image_cfg: Number(formValue(form, "image_cfg")) || undefined,
          image_prompt: formValue(form, "image_prompt").trim() || undefined,
          image_negativeprompt: formValue(form, "image_negativeprompt").trim() || undefined,
        },
      };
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
      this._apiProtocol = this.apiFor(saved.api_id)?.protocol ?? this._apiProtocol;
      this.resetChatDraft(saved);
      this._test = null;
      void this.loadConnectionModels(saved.id, true);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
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
      this._error = err instanceof Error ? err.message : String(err);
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
      this._error = err instanceof Error ? err.message : String(err);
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
        error: err instanceof Error ? err.message : String(err),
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
      this._error = err instanceof Error ? err.message : String(err);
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
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  apiOptions(selected?: number) {
    return this._apis.map(
      (a) => html`<option value=${String(a.id)} ?selected=${a.id === selected}>${a.name || a.protocol} · ${a.protocol} #${a.id}</option>`,
    );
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
