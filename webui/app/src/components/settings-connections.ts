import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import type {
  API,
  ClientAddressInfo,
  Connection,
  ConnectionTest,
  EndpointConfig,
  ModelInfo,
  ProviderSpec,
  SecretInfo,
} from "../api/types";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { getClientIPHint, setClientIPHint, detectLocalAddresses } from "../state/client-address";
import { confirmAction } from "./prompt-dialog";
import {
  advancedFromChat,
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

const TOKENIZERS: [string, string][] = [
  ["", "Auto (infer from model)"],
  ["cl100k_base", "cl100k_base"],
  ["o200k_base", "o200k_base"],
  ["p50k_base", "p50k_base"],
  ["r40k_base", "r40k_base"],
  ["rune", "rune (approximate / unknown)"],
];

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
    _models: { state: true },
    _modelsApiId: { state: true },
    _modelsConnectionId: { state: true },
    _modelsLoading: { state: true },
    _modelsError: { state: true },
    _test: { state: true },
    _testing: { state: true },
    _chatDraft: { state: true },
    _connectionType: { state: true },
    _connectionApiId: { state: true },
    _apiProtocol: { state: true },
    _apiEndpointMode: { state: true },
    _apiClientSource: { state: true },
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
      @media (max-width: 760px) {
        :host {
          flex-direction: column;
        }
        nav {
          flex: 0 0 auto;
          max-height: 38vh;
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
  declare _models: ModelInfo[];
  declare _modelsApiId: number;
  declare _modelsConnectionId: number;
  declare _modelsLoading: boolean;
  declare _modelsError: string;
  declare _test: ConnectionTest | null;
  declare _testing: boolean;
  declare _chatDraft: ChatDraft;
  declare _connectionType: "chat" | "image" | "multimodal" | "image_textgen";
  declare _connectionApiId: number;
  declare _apiProtocol: string;
  declare _apiEndpointMode: "api" | "client" | "fixed" | "bridge";
  declare _apiClientSource: "auto" | "proxy" | "remote" | "hint";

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
    this._models = [];
    this._modelsApiId = 0;
    this._modelsConnectionId = 0;
    this._modelsLoading = false;
    this._modelsError = "";
    this._test = null;
    this._testing = false;
    this._chatDraft = defaultChatDraft();
    this._connectionType = "chat";
    this._connectionApiId = 0;
    this._apiProtocol = "openai";
    this._apiEndpointMode = "api";
    this._apiClientSource = "auto";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [apis, conns, secrets, providers, clientInfo] = await Promise.all([
        api.apis.list(),
        api.connections.list(),
        api.secrets.list(),
        api.providers.list(),
        api.clientInfo(),
      ]);
      this._apis = apis.apis;
      this._connections = conns.connections;
      this._secrets = secrets.secrets;
      this._providers = providers.providers;
      this._clientInfo = clientInfo;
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

  private field(form: HTMLFormElement, name: string): string {
    return (
      (form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null)
        ?.value ?? ""
    );
  }

  private apiFor(id: number): API | undefined {
    return this._apis.find((a) => a.id === id);
  }

  private apiLabel(id: number): string {
    const a = this.apiFor(id);
    return a ? `${a.name || a.protocol} · ${a.protocol} #${a.id}` : `api #${id}`;
  }

  private providerSpec(key: string): ProviderSpec | undefined {
    return this._providers.find((p) => p.key === key);
  }

  private providerForApi(id: number): ProviderSpec | undefined {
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

  private secretInUse(name: string): boolean {
    return this._apis.some((a) => a.config?.secret_name === name);
  }

  private connectionsChanged(): void {
    sync.post({ type: "CONNECTIONS_CHANGED" });
    window.dispatchEvent(new CustomEvent("chronicles:connections-changed"));
  }

  private isSelected(kind: Selection["kind"], key: string | number | null): boolean {
    const sel = this._selection;
    if (!sel || sel.kind !== kind) return false;
    if (kind === "secret") return sel.kind === "secret" && sel.name === key;
    return sel.kind !== "secret" && sel.id === key;
  }

  private select(kind: Selection["kind"], key: string | number | null): void {
    this._error = "";
    this._ok = "";
    this._test = null;
    this._modelsError = "";
    if (kind === "secret") {
      this._selection = { kind, name: key as string | null };
      return;
    }
    if (kind === "api") {
      this._selection = { kind, id: key as number | null };
      const a = key === null ? undefined : this.apiFor(Number(key));
      const protocol = a?.protocol ?? "openai";
      this._apiProtocol = protocol;
      this._apiEndpointMode = (a?.config?.endpoint?.mode ?? "api") as typeof this._apiEndpointMode;
      this._apiClientSource = (a?.config?.endpoint?.client?.source ?? "auto") as typeof this._apiClientSource;
      if (a?.id) void this.loadClientInfo(a.id).then(() => this.maybeDetectAddress(a));
      return;
    }
    this._selection = { kind: "connection", id: key as number | null };
    const conn = this.selectedConnection();
    this._connectionType = conn?.type ?? "chat";
    this.resetChatDraft(conn);
    const apiId = conn?.api_id ?? this._apis[0]?.id ?? 0;
    this._connectionApiId = apiId;
    this._apiProtocol = this.apiFor(apiId)?.protocol ?? "openai";
    if (conn?.id) void this.loadConnectionModels(conn.id);
    else if (apiId) void this.loadModels(apiId);
  }

  /** Rebuilds the structured chat draft from a connection's params.chat. */
  private resetChatDraft(conn?: Connection): void {
    const { chat } = splitParams((conn?.config?.params ?? {}) as Record<string, unknown>);
    this._chatDraft = draftFromChat(chat);
  }

  private onChatDraft = (e: CustomEvent<ChatDraft>): void => {
    this._chatDraft = e.detail;
  };

  private async loadModels(apiId: number, force = false): Promise<void> {
    if (!apiId) return;
    if (!force && apiId === this._modelsApiId) return;
    this._modelsLoading = true;
    this._modelsError = "";
    try {
      const res = await api.apis.models(apiId);
      this._models = res.models;
      this._modelsApiId = apiId;
      this._modelsConnectionId = 0;
    } catch (err) {
      this._models = [];
      this._modelsApiId = apiId;
      this._modelsConnectionId = 0;
      this._modelsError = err instanceof Error ? err.message : String(err);
    } finally {
      this._modelsLoading = false;
    }
  }

  private async loadConnectionModels(connId: number, force = false): Promise<void> {
    if (!connId) return;
    if (!force && connId === this._modelsConnectionId) return;
    this._modelsLoading = true;
    this._modelsError = "";
    try {
      const res = await api.connections.models(connId);
      this._models = res.models;
      this._modelsConnectionId = connId;
      this._modelsApiId = 0;
    } catch (err) {
      this._models = [];
      this._modelsConnectionId = connId;
      this._modelsApiId = 0;
      this._modelsError = err instanceof Error ? err.message : String(err);
    } finally {
      this._modelsLoading = false;
    }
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

  private async detectAddress(): Promise<void> {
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

  private saveHint(value: string): void {
    setClientIPHint(value);
    void this.loadClientInfo(this.selectedEndpointAPIId());
  }

  private async saveAPI(e: Event, existing?: API): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    this._error = "";
    this._ok = "";
    try {
      const protocol = this.field(form, "protocol").trim() || "openai";
      const endpointMode = this.field(form, "endpoint_mode") || "api";
      const connection = endpointMode === "api"
        ? this.field(form, "connection").trim()
        : (existing?.connection ?? "").trim();
      const payload: Omit<API, "id"> = {
        name: this.field(form, "name").trim() || protocol,
        type: this.field(form, "type") as API["type"],
        connection,
        protocol,
        config: {
          name: this.field(form, "name").trim() || protocol,
          endpoint: this.apiEndpoint(form),
          secret_name: this.field(form, "secret_name").trim() || undefined,
          auth_scheme: this.field(form, "auth_scheme") || undefined,
          headers: headers(this.field(form, "headers"), "headers"),
          max_concurrency: Number(this.field(form, "max_concurrency")) || undefined,
        },
      };
      const saved = existing
        ? await api.apis.update(existing.id, payload)
        : await api.apis.create(payload);
      this._ok = existing ? "API saved" : "API created";
      await this.load();
      this._selection = { kind: "api", id: saved.id };
      this._apiProtocol = saved.protocol;
      this._apiEndpointMode = (saved.config?.endpoint?.mode ?? "api") as typeof this._apiEndpointMode;
      this._apiClientSource = (saved.config?.endpoint?.client?.source ?? "auto") as typeof this._apiClientSource;
      void this.loadClientInfo(saved.id).then(() => this.maybeDetectAddress(saved));
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async deleteAPI(id: number): Promise<void> {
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
    const mode = (this.field(form, "endpoint_mode") || "api") as EndpointConfig["mode"];
    const endpoint: EndpointConfig = { mode };
    if (mode === "fixed" || mode === "client") {
      endpoint.scheme = (this.field(form, "endpoint_scheme") || "http") as EndpointConfig["scheme"];
      endpoint.port = Number(this.field(form, "endpoint_port")) || undefined;
    }
    if (mode === "fixed") {
      endpoint.host = this.field(form, "endpoint_host").trim();
    }
    if (mode === "client") {
      endpoint.client = {
        source: (this.field(form, "client_source") || "auto") as NonNullable<EndpointConfig["client"]>["source"],
        trust_proxy: (form.elements.namedItem("trust_proxy") as HTMLInputElement | null)?.checked ?? false,
        use_webrtc: (form.elements.namedItem("use_webrtc") as HTMLInputElement | null)?.checked ?? false,
      };
    }
    return endpoint;
  }

  private providerConfig(form: HTMLFormElement, providerKey: string): Record<string, unknown> | undefined {
    if (providerKey !== "koboldcpp") return undefined;
    return {
      prompt_template: this.field(form, "kobold_prompt_template").trim() || undefined,
      max_context_length: Number(this.field(form, "kobold_max_context_length")) || undefined,
      rep_pen: Number(this.field(form, "kobold_rep_pen")) || undefined,
    };
  }

  private async saveConnection(e: Event, existing?: Connection): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    this._error = "";
    this._ok = "";
    try {
      const type = this.field(form, "type") as Connection["type"];
      const apiId = Number(this.field(form, "api_id"));
      const providerKey = this.apiFor(apiId)?.protocol ?? this._apiProtocol;
      let params: Record<string, unknown>;
      if (type === "chat") {
        const other = parseObject(this.field(form, "other_params"), "other params");
        const advanced = parseObject(this.field(form, "advanced_chat"), "advanced chat JSON");
        const bodyRaw = this.field(form, "request_json").trim();
        const body = bodyRaw ? parseObject(bodyRaw, "body JSON") : null;
        const invalid = validateChatDraft(this._chatDraft);
        if (invalid) throw new Error(invalid);
        const chat = mergeChat(this._chatDraft, advanced, body);
        params = { ...other };
        if (Object.keys(chat).length > 0) params.chat = chat;
      } else {
        params = parseObject(this.field(form, "params"), "params");
      }

      const payload: Omit<Connection, "id"> = {
        type,
        name: this.field(form, "name"),
        api_id: apiId,
        config: {
          model: this.field(form, "model").trim(),
          provider_config: this.providerConfig(form, providerKey),
          tokenizer: this.field(form, "tokenizer") || undefined,
          params,
          extra_header: headers(this.field(form, "extra_header"), "extra_header"),
          max_concurrency: Number(this.field(form, "max_concurrency")) || undefined,
          multimodal:
            type === "multimodal"
              ? {
                  image: (form.elements.namedItem("mm_image") as HTMLInputElement | null)?.checked ?? false,
                  audio_generate: (form.elements.namedItem("mm_audio_generate") as HTMLInputElement | null)?.checked ?? false,
                  audio_stream: (form.elements.namedItem("mm_audio_stream") as HTMLInputElement | null)?.checked ?? false,
                  documents: (form.elements.namedItem("mm_documents") as HTMLInputElement | null)?.checked ?? false,
                }
              : undefined,
          image_textgen_pre: this.field(form, "image_textgen_pre").trim() || undefined,
          image_textgen_post: this.field(form, "image_textgen_post").trim() || undefined,
          image_width: Number(this.field(form, "image_width")) || undefined,
          image_height: Number(this.field(form, "image_height")) || undefined,
          image_steps: Number(this.field(form, "image_steps")) || undefined,
          image_cfg: Number(this.field(form, "image_cfg")) || undefined,
          image_prompt: this.field(form, "image_prompt").trim() || undefined,
          image_negativeprompt: this.field(form, "image_negativeprompt").trim() || undefined,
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
      this._apiProtocol = this.apiFor(saved.api_id)?.protocol ?? this._apiProtocol;
      this.resetChatDraft(saved);
      this._test = null;
      void this.loadConnectionModels(saved.id, true);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async deleteConnection(id: number): Promise<void> {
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

  private async copyConnection(c: Connection): Promise<void> {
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

  private async testConnection(c: Connection): Promise<void> {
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

  private async saveSecret(e: Event, existing: string | null): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const name = (existing ?? this.field(form, "name")).trim();
    const value = this.field(form, "value");
    const account = this.field(form, "account").trim();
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

  private async deleteSecret(name: string): Promise<void> {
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

  private apiOptions(selected?: number) {
    return this._apis.map(
      (a) => html`<option value=${String(a.id)} ?selected=${a.id === selected}>${a.name || a.protocol} · ${a.protocol} #${a.id}</option>`,
    );
  }

  private renderNav() {
    const item = (
      kind: Selection["kind"],
      key: string | number,
      title: string,
      meta: string,
      onDelete: () => void,
      onCopy?: () => void,
    ) => html`
      <div class="row">
        <button
          class="item ${this.isSelected(kind, key) ? "selected" : ""}"
          @click=${() => this.select(kind, key)}
        >
          <span class="name">${title}</span>
          <span class="meta">${meta}</span>
        </button>
        ${onCopy ? html`<button class="copy" title="copy" @click=${onCopy}>copy</button>` : null}
        <button class="del" title="delete" @click=${onDelete}>×</button>
      </div>
    `;

    return html`
      <nav>
        <div class="group">
          <div class="group-head">
            <strong>Secrets</strong>
            <button title="new secret" @click=${() => this.select("secret", null)}>+</button>
          </div>
          ${this._secrets.length
            ? this._secrets.map((s) =>
                item(
                  "secret",
                  s.name,
                  s.account ? `${s.name} (${s.account})` : s.name,
                  this.secretInUse(s.name) ? "in use" : "write-only value",
                  () => void this.deleteSecret(s.name),
                ),
              )
            : html`<span class="hint">none yet</span>`}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>APIs</strong>
            <button title="new API" @click=${() => this.select("api", null)}>+</button>
          </div>
          ${this._apis.length
            ? this._apis.map((a) =>
                item("api", a.id, `${a.name || a.protocol} #${a.id}`, `${a.protocol} · ${a.type} · ${a.connection || "configured endpoint"}`, () => void this.deleteAPI(a.id),
                ),
              )
            : html`<span class="hint">none yet</span>`}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>Connections</strong>
            <button title="new connection" @click=${() => this.select("connection", null)}>+</button>
          </div>
          ${this._connections.length
            ? this._connections.map((c) =>
                item(
                  "connection",
                  c.id,
                  c.name,
                  `${this.apiLabel(c.api_id)}  |  ${c.config?.model || "no model"}`,
                  () => void this.deleteConnection(c.id),
                  () => void this.copyConnection(c),
                ),
              )
            : html`<span class="hint">none yet</span>`}
        </div>
      </nav>
    `;
  }

  private renderSecretForm(name: string | null) {
    const account = name ? this._secrets.find((s) => s.name === name)?.account ?? "" : "";
    return html`
      <h3>${name ? `Secret: ${name}` : "New secret"}</h3>
      <form class="grid" @submit=${(e: Event) => this.saveSecret(e, name)}>
        <label>name
          <input name="name" .value=${name ?? ""} ?readonly=${name !== null} placeholder="e.g. openai" />
        </label>
        <label>account (lowercase alphanumeric, optional)
          <input name="account" .value=${account} placeholder="e.g. work" />
        </label>
        <label>value (write-only)
          <input name="value" type="password" placeholder=${name ? "new value" : "secret value"} />
        </label>
        <div class="row-actions full">
          <button type="submit">${name ? "update value" : "create secret"}</button>
          ${name ? html`<button type="button" @click=${() => void this.deleteSecret(name)}>delete</button>` : null}
          <span class="hint">The stored value is never returned by the server.</span>
        </div>
      </form>
    `;
  }

  private renderAPIForm(a?: API) {
    const cfg = a?.config ?? {};
    const protocol = this._apiProtocol || a?.protocol || "openai";
    const provider = this.providerSpec(protocol);
    const endpoint = cfg.endpoint ?? { mode: "api" };
    const endpointMode = this._apiEndpointMode || endpoint.mode || "api";
    const client = endpoint.client ?? {};
    const clientSource = this._apiClientSource || client.source || "auto";
    const defaultPort = provider?.default_local_port ?? 0;
    const info = this._clientInfo;
    const types = provider?.connection_types?.length
      ? provider.connection_types
      : ["chat", "image", "multimodal", "image_textgen"];
    return html`
      <h3>${a ? `Provider endpoint: ${a.name || a.protocol} #${a.id}` : "New provider endpoint"}</h3>
      <form class="grid" @submit=${(e: Event) => this.saveAPI(e, a)}>
        <label>name
          <input name="name" .value=${a?.name ?? ""} placeholder="OpenAI, OpenRouter, Local Kobold" />
        </label>
        <label>protocol
          <select
            name="protocol"
            .value=${protocol}
            @change=${(e: Event) => {
              const next = (e.target as HTMLSelectElement).value;
              this._apiProtocol = next;
              const spec = this.providerSpec(next);
              if (spec && !spec.endpoint_modes.includes(this._apiEndpointMode)) {
                this._apiEndpointMode = "api";
              }
            }}
          >
            ${this._providers.map(
              (p) => html`<option value=${p.key}>${p.label}</option>`,
            )}
          </select>
        </label>
        <label>type
          <select name="type" .value=${a?.type ?? types[0] ?? "chat"}>
            ${types.map((type) => html`<option value=${type}>${type}</option>`)}
          </select>
        </label>
        ${provider
          ? html`<label>endpoint
              <select
                name="endpoint_mode"
                .value=${endpointMode}
                @change=${(e: Event) => {
                  this._apiEndpointMode = (e.target as HTMLSelectElement).value as typeof this._apiEndpointMode;
                }}
              >
                ${provider.endpoint_modes.map(
                  (mode) => html`<option value=${mode}>${mode === "api" ? "api base URL" : mode}</option>`,
                )}
              </select>
            </label>`
          : null}
        <div class="full endpoint-box">
          ${endpointMode === "api"
            ? html`<label>base URL
                <input name="connection" .value=${a?.connection ?? ""} placeholder="https://api.openai.com/v1 (or local)" />
                <span class="hint">API mode uses this URL; client/fixed modes resolve the address at call time.</span>
              </label>`
            : html`
                <div class="row-actions">
                  <strong>Endpoint details</strong>
                  ${endpointMode === "fixed" || endpointMode === "client"
                    ? html`
                        <label>scheme
                          <select name="endpoint_scheme" .value=${endpoint.scheme ?? "http"}>
                            <option value="http">http</option>
                            <option value="https">https</option>
                          </select>
                        </label>
                        <label>port
                          <input
                            name="endpoint_port"
                            type="number"
                            min="1"
                            max="65535"
                            .value=${String(endpoint.port ?? defaultPort)}
                            placeholder=${defaultPort ? String(defaultPort) : "port"}
                          />
                        </label>
                      `
                    : null}
                  ${endpointMode === "fixed"
                    ? html`<label>host / IP
                        <input name="endpoint_host" .value=${endpoint.host ?? ""} placeholder="192.168.1.50" />
                      </label>`
                    : null}
                </div>
                ${endpointMode === "client"
                  ? html`
                      <div class="row-actions">
                        <label>client address source
                          <select
                            name="client_source"
                            .value=${clientSource}
                            @change=${(e: Event) => {
                              this._apiClientSource = (e.target as HTMLSelectElement).value as typeof this._apiClientSource;
                            }}
                          >
                            <option value="auto">auto (proxy -> socket -> hint)</option>
                            <option value="proxy">proxy header only</option>
                            <option value="remote">direct socket only</option>
                            <option value="hint">browser hint first</option>
                          </select>
                        </label>
                        <label class="check"><input type="checkbox" name="trust_proxy" .checked=${client.trust_proxy ?? false} /> trust proxy headers</label>
                        <label class="check"><input type="checkbox" name="use_webrtc" .checked=${client.use_webrtc ?? true} /> try WebRTC detection</label>
                        <button type="button" ?disabled=${this._detecting} @click=${this.detectAddress}>
                          ${this._detecting ? "detecting..." : "detect local address"}
                        </button>
                      </div>
                      <label class="full">client address hint
                        <input
                          .value=${getClientIPHint()}
                          placeholder="manual LAN address, e.g. 192.168.1.42"
                          @change=${(e: Event) => this.saveHint((e.target as HTMLInputElement).value)}
                        />
                        <span class="hint">Stored per browser. WebRTC is best-effort and may be blocked.</span>
                      </label>
                      ${info
                        ? html`<div class="hint">
                            remote ${info.remote_ip || "?"} | proxy ${info.proxy_ip || "?"} | hint ${info.hint_ip || "?"}
                            ${info.endpoint_source ? html` | using ${info.endpoint_source}` : null}
                            ${info.resolution_error ? html` | ${info.resolution_error}` : null}
                          </div>`
                        : null}
                    `
                  : null}
              `}
        </div>
        <label>secret name
          <input name="secret_name" list="secretNames" .value=${cfg.secret_name ?? ""} placeholder="select or type" />
        </label>
        <label>auth scheme
          <select name="auth_scheme" .value=${cfg.auth_scheme ?? "bearer"}>
            <option value="bearer">bearer</option>
            <option value="x-api-key">x-api-key</option>
            <option value="none">none</option>
          </select>
        </label>
        <label>max concurrent (absolute)
          <input name="max_concurrency" type="number" min="0" .value=${String(cfg.max_concurrency ?? 0)} />
        </label>
        <label class="full">headers JSON
          <textarea name="headers" .value=${JSON.stringify(cfg.headers ?? {}, null, 2)}></textarea>
        </label>

        <div class="row-actions full">
          <button type="submit">${a ? "save" : "create provider endpoint"}</button>
          ${a ? html`<button type="button" @click=${() => void this.deleteAPI(a.id)}>delete</button>` : null}
        </div>
      </form>
    `;
  }

  private renderConnectionForm(c?: Connection) {
    const cfg = c?.config ?? {};
    const { chat, other } = splitParams((cfg.params ?? {}) as Record<string, unknown>);
    const advanced = advancedFromChat(chat);
    const body = chat.request_json;
    const bodyText = body && typeof body === "object" ? JSON.stringify(body, null, 2) : "";
    const apiId = c?.api_id ?? this._connectionApiId ?? this._apis[0]?.id;
    const provider = this.providerForApi(Number(apiId));
    const providerKey = provider?.key ?? this._apiProtocol;
    const api = this.apiFor(Number(apiId));
    const providerConfig = (cfg.provider_config ?? {}) as Record<string, unknown>;
    const test = this._test;
    const isChat = this._connectionType !== "image";
    const isImageTarget = this._connectionType === "image" || this._connectionType === "multimodal";
    return html`
      <h3>${c ? `Connection: ${c.name} #${c.id}` : "New connection"}</h3>
      <form class="grid" @submit=${(e: Event) => this.saveConnection(e, c)}>
        <label>type
          <select
            name="type"
            .value=${this._connectionType}
            @change=${(e: Event) => {
              this._connectionType = (e.target as HTMLSelectElement).value as "chat" | "image" | "multimodal" | "image_textgen";
            }}
          >
            <option value="chat">chat</option>
            <option value="image">image</option>
            <option value="multimodal">multimodal</option>
            <option value="image_textgen">image_textgen</option>
          </select>
        </label>
        <label>name <input name="name" .value=${c?.name ?? ""} /></label>
        <label>provider endpoint
          <select
            name="api_id"
            @change=${(e: Event) => {
              const id = Number((e.target as HTMLSelectElement).value);
              this._connectionApiId = id;
              this._apiProtocol = this.apiFor(id)?.protocol ?? "openai";
              void this.loadModels(id, true);
            }}
          >
            ${this.apiOptions(Number(apiId))}
          </select>
        </label>
        <div class="full hint">
          ${api ? `Via ${api.name || api.protocol}  |  ${api.protocol}` : "Choose a provider endpoint."}
        </div>
        <label>model
          <div class="row-actions">
            <input name="model" list="modelOptions" .value=${cfg.model ?? ""} placeholder="model id" />
            <button
              type="button"
              title="fetch model list from the provider"
              ?disabled=${this._modelsLoading || !apiId}
              @click=${() => {
                if (c?.id) void this.loadConnectionModels(c.id, true);
                else void this.loadModels(Number(apiId), true);
              }}
            >${this._modelsLoading ? "loading..." : "models"}</button>
          </div>
        </label>
        <label>tokenizer
          <select name="tokenizer" .value=${cfg.tokenizer ?? ""}>
            ${TOKENIZERS.map(
              ([value, label]) => html`<option value=${value} ?selected=${(cfg.tokenizer ?? "") === value}>${label}</option>`,
            )}
          </select>
        </label>
        <label>max concurrent
          <input name="max_concurrency" type="number" min="0" .value=${String(cfg.max_concurrency ?? 0)} />
        </label>


        ${providerKey === "koboldcpp"
          ? html`
              <div class="full endpoint-box">
                <div class="row-actions">
                  <strong>KoboldCpp</strong>
                  <label>max context length
                    <input
                      name="kobold_max_context_length"
                      type="number"
                      min="0"
                      .value=${String(providerConfig.max_context_length ?? 0)}
                    />
                  </label>
                  <label>rep pen
                    <input
                      name="kobold_rep_pen"
                      type="number"
                      min="0"
                      max="2"
                      step="0.05"
                      .value=${String(providerConfig.rep_pen ?? 0)}
                    />
                  </label>
                </div>
                <label class="full">prompt template
                  <textarea name="kobold_prompt_template" .value=${String(providerConfig.prompt_template ?? "")}></textarea>
                  <span class="hint">Supports {{system}} and {{messages}}. Empty uses the built-in roleplay template.</span>
                </label>
              </div>
            `
          : null}

        ${this._connectionType === "multimodal"
          ? html`
              <div class="full row-actions">
                <span class="hint">multimodal capabilities</span>
                <label class="check"><input type="checkbox" name="mm_image" .checked=${cfg.multimodal?.image ?? false} /> image</label>
                <label class="check"><input type="checkbox" name="mm_audio_generate" .checked=${cfg.multimodal?.audio_generate ?? false} /> audio generate</label>
                <label class="check"><input type="checkbox" name="mm_audio_stream" .checked=${cfg.multimodal?.audio_stream ?? false} /> audio stream</label>
                <label class="check"><input type="checkbox" name="mm_documents" .checked=${cfg.multimodal?.documents ?? false} /> documents</label>
              </div>
            `
          : null}

        ${isImageTarget
          ? html`
              <label class="full">image text-generation pre
                <textarea name="image_textgen_pre" .value=${cfg.image_textgen_pre ?? ""}></textarea>
              </label>
              <label class="full">image text-generation post
                <textarea name="image_textgen_post" .value=${cfg.image_textgen_post ?? ""}></textarea>
              </label>
              <div class="grid full">
                <label>width <input name="image_width" type="number" min="0" .value=${String(cfg.image_width ?? 0)} /></label>
                <label>height <input name="image_height" type="number" min="0" .value=${String(cfg.image_height ?? 0)} /></label>
                <label>steps <input name="image_steps" type="number" min="0" .value=${String(cfg.image_steps ?? 0)} /></label>
                <label>CFG <input name="image_cfg" type="number" min="0" step="0.1" .value=${String(cfg.image_cfg ?? 0)} /></label>
              </div>
              <label class="full">image prompt template
                <textarea name="image_prompt" .value=${cfg.image_prompt ?? ""}></textarea>
              </label>
              <label class="full">image negative prompt
                <textarea name="image_negativeprompt" .value=${cfg.image_negativeprompt ?? ""}></textarea>
              </label>
            `
          : null}

        ${isChat
          ? html`
              <div class="full options">
                <h4>Chat options</h4>
                <chat-options-editor
                  .draft=${this._chatDraft}
                  @chat-options-change=${this.onChatDraft}
                ></chat-options-editor>
              </div>
              <label class="full">advanced chat JSON (unmanaged keys: path, stop, seed, stream, ...)
                <textarea name="advanced_chat" .value=${JSON.stringify(advanced, null, 2)}></textarea>
              </label>
              <label class="full">other params JSON (sections outside chat)
                <textarea name="other_params" .value=${JSON.stringify(other, null, 2)}></textarea>
              </label>
              <label class="full">body JSON (merged last; params.chat.request_json)
                <textarea name="request_json" .value=${bodyText}></textarea>
              </label>
            `
          : html`<label class="full">params JSON
              <textarea name="params" .value=${JSON.stringify(cfg.params ?? {}, null, 2)}></textarea>
            </label>`}

        <label class="full">extra headers JSON
          <textarea name="extra_header" .value=${JSON.stringify(cfg.extra_header ?? {}, null, 2)}></textarea>
        </label>
        <datalist id="modelOptions">
          ${this._models.map((m) => html`<option value=${m.id}></option>`)}
        </datalist>
        ${this._modelsError ? html`<div class="error full">models: ${this._modelsError}</div>` : null}
        ${this._models.length
          ? html`<div class="hint full">${this._models.length} model(s) from ${this._modelsConnectionId ? `connection #${this._modelsConnectionId}` : this.apiLabel(this._modelsApiId)}</div>`
          : null}
        <div class="row-actions full">
          <button type="submit">${c ? "save" : "create connection"}</button>
          ${c
            ? html`
                <button type="button" ?disabled=${this._testing} @click=${() => void this.testConnection(c)}>
                  ${this._testing ? "testing..." : "test connection"}
                </button>
                <button type="button" @click=${() => void this.deleteConnection(c.id)}>delete</button>
              `
            : html`<span class="hint">save first to test</span>`}
        </div>
        ${test
          ? html`<div class="status ${test.ok ? "ok" : "error"}">
              ${test.ok ? "ok" : "failed"}  |  ${test.model ?? ""}${test.latency_ms ? `  |  ${test.latency_ms} ms` : ""}
              ${test.base_url ? html`  |  ${test.base_url}` : null}
              ${test.endpoint_source ? html`  |  via ${test.endpoint_source}` : null}
              ${test.reply ? html`  |  reply: ${test.reply}` : null}
              ${test.error ? html`  |  ${test.error}` : null}
            </div>`
          : null}
      </form>
    `;
  }

  private renderEditor() {
    const sel = this._selection;
    if (!sel) {
      return html`<div class="muted">Select an item on the left, or create one with a + button.</div>`;
    }
    if (sel.kind === "secret") return this.renderSecretForm(sel.name);
    if (sel.kind === "api") {
      if (sel.id === null) return this.renderAPIForm();
      const a = this.selectedAPI();
      return a ? this.renderAPIForm(a) : html`<div class="muted">API not found.</div>`;
    }
    if (sel.id === null) return this.renderConnectionForm();
    const c = this.selectedConnection();
    return c ? this.renderConnectionForm(c) : html`<div class="muted">Connection not found.</div>`;
  }

  render() {
    return html`
      <datalist id="secretNames">
        ${this._secrets.map((s) => html`<option value=${s.name}></option>`)}
      </datalist>
      ${this.renderNav()}
      <main>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${this._ok ? html`<div class="ok">${this._ok}</div>` : null}
        ${this.renderEditor()}
      </main>
    `;
  }
}

customElements.define("settings-connections", SettingsConnections);
