// Presentational provider-endpoint and connection-profile forms for the
// connections settings screen. The host owns state and persistence; these
// functions only render, so the controller stays about selection/loading.
import { html } from "lit";
import { getClientIPHint } from "../../state/client-address";
import { advancedFromChat, splitParams } from "../../state/chat-options";
import type { ChatDraft } from "../../state/chat-options";
import { IMAGE_FOCUS } from "../../state/commands";
import { assignedDefaultRoles, profileDefaultLabel } from "../../state/connections";
import type { ProfileConnectionDefaults } from "../../state/connections";
import { sharePercent, summaryPercent } from "../../state/connection-scroll";
import type { EffectiveConnectionScroll } from "../../state/connection-scroll";
import { isAggregateProviderProtocol } from "../../state/model-catalog";
import type { PickerChangeDetail, PickerOption } from "../ui/ui-picker";
import "../ui/ui-picker";
import "../ui/ui-field";
import "../ui/ui-help";
import type {
  API,
  ClientAddressInfo,
  Connection,
  ConnectionTest,
  ConnectionType,
  ImageSettings,
  ModelInfo,
  ProviderSpec,
  UpstreamProvider,
} from "../../api/types";
import { CONNECTION_TYPES } from "../../api/types";
import { renderEditorShell, renderEditorStatus } from "./connection-editor-views";

export const TOKENIZERS: [string, string][] = [
  ["", "Auto (infer from model)"],
  ["cl100k_base", "cl100k_base"],
  ["o200k_base", "o200k_base"],
  ["p50k_base", "p50k_base"],
  ["r40k_base", "r40k_base"],
  ["rune", "rune (approximate / unknown)"],
];

function shortTokens(n?: number): string {
  if (!n) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

// modelSummary is the one-line detail used by the picker's meta line and the
// selected-model hint. Empty means "nothing known", never "? ctx".
// authSummary / apiHasAuth surface the provider endpoint's auth state next to
// the connection, so a missing secret is visible before a 401.
function authSummary(api: API): string {
  const scheme = api.config?.auth_scheme ?? "bearer";
  if (scheme === "none") return "auth: none";
  return api.config?.secret_name
    ? `auth: ${scheme} · secret ${api.config.secret_name}`
    : `auth: ${scheme} · no secret`;
}

function apiHasAuth(api: API): boolean {
  const scheme = api.config?.auth_scheme ?? "bearer";
  return scheme === "none" || !!api.config?.secret_name;
}

function modelSummary(meta: ModelInfo): string {
  const parts: string[] = [];
  if (meta.context_window) parts.push(`${shortTokens(meta.context_window)} ctx`);
  if (meta.max_output_tokens) parts.push(`${shortTokens(meta.max_output_tokens)} out`);
  if (meta.input_cost_per_million || meta.output_cost_per_million) {
    const input = meta.input_cost_per_million ? `$${meta.input_cost_per_million.toFixed(2)}` : "?";
    const output = meta.output_cost_per_million ? `$${meta.output_cost_per_million.toFixed(2)}` : "?";
    parts.push(`${input}/${output} per 1M`);
  }
  if (meta.mode) parts.push(meta.mode);
  if (meta.supports_vision) parts.push("vision");
  if (meta.supports_reasoning) parts.push("reasoning");
  return parts.join(" · ");
}

// detectProviderForURL matches a preset by URL host. It mirrors the server
// behavior for generic openai rows: picking OpenAI-compatible and pasting a
// known provider URL still pulls models from that provider's path.
export function detectProviderForURL(
  providers: ProviderSpec[],
  rawBaseURL: string,
): ProviderSpec | undefined {
  const raw = rawBaseURL.trim();
  if (!raw) return undefined;
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (!host) return undefined;
  return providers.find((p) => {
    if (!p.default_base_url) return false;
    try {
      return new URL(p.default_base_url).hostname.toLowerCase() === host;
    } catch {
      return false;
    }
  });
}

// aggregateProviderKey resolves the concrete aggregate protocol for an API
// row, including a generic openai row pointed at a known router URL.
export function aggregateProviderKey(
  providers: ProviderSpec[],
  api?: API,
): string {
  if (!api) return "";
  if (isAggregateProviderProtocol(api.protocol)) return api.protocol;
  if (api.protocol !== "openai") return "";
  const detected = detectProviderForURL(providers, api.connection);
  return detected && isAggregateProviderProtocol(detected.key) ? detected.key : "";
}

// connectionTypesFor is the protocol capability list the connection type
// picker offers. The API row itself has no type; this is where it lives.
export function connectionTypesFor(provider?: ProviderSpec): ConnectionType[] {
  const types = (provider?.connection_types ?? []).filter((type): type is ConnectionType =>
    (CONNECTION_TYPES as readonly string[]).includes(type),
  );
  return types.length ? types : [...CONNECTION_TYPES];
}

// defaultConnectionType prefers chat when the protocol supports it.
export function defaultConnectionType(provider?: ProviderSpec): ConnectionType {
  const types = connectionTypesFor(provider);
  return types.includes("chat") ? "chat" : types[0];
}

export interface ConnectionFormHost {
  _providers: ProviderSpec[];
  _apis: API[];
  _connections: Connection[];
  _error: string;
  _ok: string;
  _clientInfo: ClientAddressInfo | null;
  _detecting: boolean;
  _apiProtocol: string;
  _apiBaseURL: string;
  _apiEndpointMode: "api" | "client" | "fixed" | "bridge";
  _apiClientSource: "auto" | "proxy" | "remote" | "hint";
  _connectionType: ConnectionType;
  _connectionApiId: number;
  _connectionModel: string;
  _connectionProvider: string;
  _imageDefaults: Partial<ImageSettings>;
  _profileDefaults: ProfileConnectionDefaults;
  _chatDraft: ChatDraft;
  _scrollDraft: EffectiveConnectionScroll;
  _scrollInclude: boolean;
  _models: ModelInfo[];
  _modelsLoading: boolean;
  _modelsError: string;
  _modelsApiId: number;
  _modelsConnectionId: number;
  _modelsPath: string;
  _modelsFiltered: boolean;
  _upstreamProviders: UpstreamProvider[];
  _upstreamProvidersLoading: boolean;
  _upstreamProvidersError: string;
  _upstreamProvidersStale: boolean;
  _test: ConnectionTest | null;
  _testing: boolean;
  providerSpec(key: string): ProviderSpec | undefined;
  providerForApi(id: number): ProviderSpec | undefined;
  apiFor(id: number): API | undefined;
  apiLabel(id: number): string;
  saveAPI(e: Event, existing?: API): Promise<void>;
  deleteAPI(id: number): Promise<void>;
  detectAddress(): Promise<void>;
  saveHint(value: string): void;
  saveConnection(e: Event, existing?: Connection): Promise<void>;
  deleteConnection(id: number): Promise<void>;
  testConnection(c: Connection): Promise<void>;
  loadModels(apiId: number, force?: boolean, type?: string, all?: boolean): Promise<void>;
  loadConnectionModels(connId: number, force?: boolean, type?: string, all?: boolean): Promise<void>;
  loadProviders(apiId: number, protocol: string, model: string, force?: boolean): Promise<void>;
  resetProviders(): void;
  onChatDraft: (e: CustomEvent<ChatDraft>) => void;
  onChatDraftChange: (value: ChatDraft) => void;
  onConnectionScroll: (value: EffectiveConnectionScroll) => void;
  resetConnectionScrollToShipped: (e: Event) => void;
  onConnectionModel: (value: string) => void;
  onConnectionProvider: (value: string) => void;
}

export function renderAPIForm(host: ConnectionFormHost, a?: API) {
    const cfg = a?.config ?? {};
    const protocol = host._apiProtocol || a?.protocol || "openai";
    const provider = host.providerSpec(protocol);
    const baseURL = host._apiBaseURL;
    const detected =
      protocol === "openai" ? detectProviderForURL(host._providers, baseURL) : undefined;
    const endpoint = cfg.endpoint ?? { mode: "api" };
    const endpointMode = host._apiEndpointMode || endpoint.mode || "api";
    const client = endpoint.client ?? {};
    const clientSource = host._apiClientSource || client.source || "auto";
    const defaultPort = provider?.default_local_port ?? 0;
    const info = host._clientInfo;
    return renderEditorShell(
      a ? `Provider endpoint: ${a.name || a.protocol} #${a.id}` : "New provider endpoint",
      {
        body: html`
          <div class="form-grid">
            <div class="full hint">
              An API is the provider account: protocol + endpoint + auth. Connection type, model,
              and generation settings belong to a connection under it.
            </div>
        <label>name <ui-help
          label="api name"
          text="Label for this provider account; it appears in connection pickers as the account a connection belongs to."
        ></ui-help>
          <input name="name" .value=${a?.name ?? ""} placeholder="OpenAI, OpenRouter, Local Kobold" />
        </label>
        <label>protocol <ui-help
          label="protocol"
          text="Transport family. It selects endpoint paths, supported connection types, and auth behavior; one API can back any number of connections."
        ></ui-help>
          <select
            name="protocol"
            .value=${protocol}
            @change=${(e: Event) => {
              const next = (e.target as HTMLSelectElement).value;
              host._apiProtocol = next;
              const spec = host.providerSpec(next);
              if (spec) {
                // A preset owns its base URL and paths; generic openai keeps
                // whatever the user typed.
                host._apiBaseURL = spec.default_base_url ?? "";
                if (!spec.endpoint_modes.includes(host._apiEndpointMode)) {
                  host._apiEndpointMode = "api";
                }
              }
            }}
          >
            ${host._providers.map(
              (p) => html`<option value=${p.key} ?selected=${p.key === protocol}>${p.label}</option>`,
            )}
          </select>
        </label>
        ${provider?.note
          ? html`<div class="full hint">
              ${provider.note}${provider.docs_url
                ? html` · <a href=${provider.docs_url} target="_blank" rel="noreferrer">docs</a>`
                : null}
            </div>`
          : null}
        ${provider
          ? html`<label>endpoint <ui-help
              label="endpoint mode"
              text="api uses the base URL as-is; fixed targets a host/IP you enter; client resolves the caller's address per request."
            ></ui-help>
              <select
                name="endpoint_mode"
                .value=${endpointMode}
                @change=${(e: Event) => {
                  host._apiEndpointMode = (e.target as HTMLSelectElement).value as typeof host._apiEndpointMode;
                }}
              >
                ${provider.endpoint_modes.map(
                  (mode) =>
                    html`<option value=${mode} ?selected=${mode === endpointMode}>${mode === "api" ? "api base URL" : mode}</option>`,
                )}
              </select>
            </label>`
          : null}
        <div class="full endpoint-box">
          ${endpointMode === "api"
            ? html`<label>base URL <ui-help
                label="base URL"
                text="Provider root used in api mode. Model, chat, and image paths are appended from the provider spec unless the connection overrides them."
              ></ui-help>
                <input
                  name="connection"
                  .value=${baseURL}
                  placeholder=${provider?.default_base_url ?? "https://api.openai.com/v1 (or local)"}
                  @change=${(e: Event) => {
                    host._apiBaseURL = (e.target as HTMLInputElement).value;
                  }}
                />
                <span class="hint">${provider?.default_base_url ? `Default: ${provider.default_base_url}. ` : ""}API mode uses this URL; client/fixed modes resolve the address at call time.</span>
              </label>`
            : html`
                <div class="row-actions">
                  <strong>Endpoint details</strong>
                  ${endpointMode === "fixed" || endpointMode === "client"
                    ? html`
                        <label>scheme <ui-help label="scheme" text="http or https for the resolved endpoint address."></ui-help>
                          <select name="endpoint_scheme" .value=${endpoint.scheme ?? "http"}>
                            <option value="http" ?selected=${(endpoint.scheme ?? "http") === "http"}>http</option>
                            <option value="https" ?selected=${endpoint.scheme === "https"}>https</option>
                          </select>
                        </label>
                        <label>port <ui-help label="port" text="Provider port for fixed/client endpoint modes."></ui-help>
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
                    ? html`<label>host / IP <ui-help label="host" text="Fixed target host or LAN IP the provider runs on."></ui-help>
                        <input name="endpoint_host" .value=${endpoint.host ?? ""} placeholder="192.168.1.50" />
                      </label>`
                    : null}
                </div>
                ${endpointMode === "client"
                  ? html`
                      <div class="row-actions">
                        <label>client address source <ui-help label="client address source" text="How the caller address is resolved: auto tries proxy headers, then the socket, then the browser hint; the other options force one source."></ui-help>
                          <select
                            name="client_source"
                            .value=${clientSource}
                            @change=${(e: Event) => {
                              host._apiClientSource = (e.target as HTMLSelectElement).value as typeof host._apiClientSource;
                            }}
                          >
                            <option value="auto" ?selected=${clientSource === "auto"}>auto (proxy -> socket -> hint)</option>
                            <option value="proxy" ?selected=${clientSource === "proxy"}>proxy header only</option>
                            <option value="remote" ?selected=${clientSource === "remote"}>direct socket only</option>
                            <option value="hint" ?selected=${clientSource === "hint"}>browser hint first</option>
                          </select>
                        </label>
                        <label class="check"><input type="checkbox" name="trust_proxy" .checked=${client.trust_proxy ?? false} /> trust proxy headers <ui-help label="trust proxy" text="Accept X-Forwarded-For/X-Real-IP when behind a reverse proxy. Only enable when a proxy you control sets them."></ui-help></label>
                        <label class="check"><input type="checkbox" name="use_webrtc" .checked=${client.use_webrtc ?? true} /> try WebRTC detection <ui-help label="WebRTC detection" text="Ask the browser for its local address as a fallback hint when the server cannot see it."></ui-help></label>
                        <button type="button" ?disabled=${host._detecting} @click=${host.detectAddress}>
                          ${host._detecting ? "detecting..." : "detect local address"}
                        </button>
                      </div>
                      <label class="full">client address hint <ui-help label="client address hint" text="Manual LAN address used when detection fails; IP literals only (private ranges by default)."></ui-help>
                        <input
                          .value=${getClientIPHint()}
                          placeholder="manual LAN address, e.g. 192.168.1.42"
                          @change=${(e: Event) => host.saveHint((e.target as HTMLInputElement).value)}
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
        ${provider
          ? html`<div class="full hint">
              paths: chat ${provider.default_chat_path || "/chat/completions"} · models
              ${provider.default_models_path || "/models"}${provider.default_image_path
                ? ` · image ${provider.default_image_path}`
                : ""}
            </div>`
          : null}
        ${detected
          ? html`<div class="full hint">
              This URL looks like <strong>${detected.label}</strong>. Model pulls already use
              ${detected.default_models_path || "/models"} automatically; switching the protocol
              makes it explicit.
              <button
                type="button"
                @click=${() => {
                  host._apiProtocol = detected.key;
                }}
              >
                use ${detected.label} protocol
              </button>
            </div>`
          : null}
        <label>secret name <ui-help label="secret name" text="Stored secret this API authenticates with. Secrets are write-only in Settings → Connections."></ui-help>
          <input name="secret_name" list="secretNames" .value=${cfg.secret_name ?? ""} placeholder="select or type" />
        </label>
        <label>auth scheme <ui-help label="auth scheme" text="bearer sends Authorization: Bearer; x-api-key sends X-Api-Key; none sends no auth header."></ui-help>
          <select name="auth_scheme" .value=${cfg.auth_scheme ?? "bearer"}>
            <option value="bearer" ?selected=${(cfg.auth_scheme ?? "bearer") === "bearer"}>bearer</option>
            <option value="x-api-key" ?selected=${cfg.auth_scheme === "x-api-key"}>x-api-key</option>
            <option value="none" ?selected=${cfg.auth_scheme === "none"}>none</option>
          </select>
        </label>
        <label>max concurrent <ui-help label="connection concurrency" text="Cap for this connection, inside the API absolute cap and the adaptive pool."></ui-help> (absolute) <ui-help label="max concurrent" text="Hard concurrency cap for this account, before per-connection caps and adaptive pools."></ui-help>
          <input name="max_concurrency" type="number" min="0" .value=${String(cfg.max_concurrency ?? 0)} />
        </label>
        <label class="full">headers JSON <ui-help label="headers JSON" text="Extra request headers merged into every call from this API. Values are sent as-is."></ui-help>
          <textarea name="headers" .value=${JSON.stringify(cfg.headers ?? {}, null, 2)}></textarea>
        </label>
          </div>
        `,
        footer: html`
          <button type="submit">${a ? "save" : "create provider endpoint"}</button>
          ${a ? html`<button type="button" @click=${() => void host.deleteAPI(a.id)}>delete</button>` : null}
        `,
        submit: (e: Event) => host.saveAPI(e, a),
      },
      renderEditorStatus(host),
    );
  }

// setFormValue writes a form control directly; the connection form owns the
// actual values, so a reset action edits the visible field before saving.
function setFormValue(form: HTMLFormElement, name: string, value: unknown): void {
  const field = form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
  if (field) field.value = value === undefined || value === null ? "" : String(value);
}

// imageDefaultText reads the effective profile image layer for one field.
function imageDefaultText(defaults: Partial<ImageSettings>, key: keyof ImageSettings): string {
  const value = defaults[key];
  return value === undefined || value === null ? "" : String(value);
}

// resetImageFields fills the selected visible fields from the profile layer and
// submits the form, which saves the full connection config.
function resetImageFields(e: Event, apply: (form: HTMLFormElement) => void): void {
  const form = (e.currentTarget as HTMLElement | null)?.closest("form");
  if (!form) return;
  apply(form);
  form.requestSubmit();
}

// The party window is only meaningful while the switch is on; the form has no
// reactive draft for the checkbox, so the visible inputs follow it directly.
function syncPartyWindows(checkbox: HTMLInputElement): void {
  const fieldset = checkbox.closest("fieldset");
  if (!fieldset) return;
  for (const input of fieldset.querySelectorAll<HTMLInputElement>(
    'input[name="party_specialized_min"], input[name="party_specialized_max"]',
  )) {
    input.disabled = !checkbox.checked;
  }
}

export function renderConnectionForm(host: ConnectionFormHost, c?: Connection) {
    const cfg = c?.config ?? {};
    const { chat, other } = splitParams((cfg.params ?? {}) as Record<string, unknown>);
    const advanced = advancedFromChat(chat);
    const body = chat.request_json;
    const bodyText = body && typeof body === "object" ? JSON.stringify(body, null, 2) : "";
    const apiId = c?.api_id ?? host._connectionApiId ?? host._apis[0]?.id;
    const provider = host.providerForApi(Number(apiId));
    const providerKey = provider?.key ?? host._apiProtocol;
    const api = host.apiFor(Number(apiId));
    const providerConfig = (cfg.provider_config ?? {}) as Record<string, unknown>;
    const modelValue = host._connectionModel || cfg.model || "";
    const modelMeta = host._models.find((m) => m.id === modelValue);
    const modelOptions: PickerOption[] = host._models.map((m) => ({
      key: m.id,
      label: m.id,
      meta: modelSummary(m) || undefined,
      keywords: [m.owned_by ?? "", m.mode ?? ""],
      badge: m.mode && m.mode !== "chat" ? m.mode : undefined,
    }));
    const providerValue = host._connectionProvider;
    const providerOptions: PickerOption[] = host._upstreamProviders.map((p) => {
      const name = p.name?.trim() ?? "";
      return {
        key: p.id,
        label: p.id,
        meta: name && name !== p.id ? name : undefined,
        keywords: [name],
        badge: p.available === false ? "unavailable" : undefined,
      };
    });
    const test = host._test;
    const apiPickerOptions: PickerOption[] = host._apis.map((a) => ({
      key: String(a.id),
      label: a.name || a.protocol,
      meta: `${a.protocol} #${a.id}`,
      keywords: [a.protocol],
    }));
    const typeOptions = connectionTypesFor(provider);
    const type = typeOptions.includes(host._connectionType) ? host._connectionType : typeOptions[0];
    const isChat = type !== "image";
    // image_textgen writes image descriptions; it is not a chat/party connection.
    const isPartyCapable = type === "chat" || type === "multimodal";
    const partyRoles = c ? assignedDefaultRoles(c, host._profileDefaults) : [];
    const partyRoleHint = partyRoles.length
      ? partyRoles.map(profileDefaultLabel).join(", ")
      : "none";
    const partyEnabled = cfg.party_specialized?.enabled ?? false;
    // The textgen image stage does not use the chat Scroll.
    const isScrollCapable = type === "chat" || type === "multimodal";
    const scroll = host._scrollDraft;
    const scrollBudget = scroll.budget;
    const scrollSimple = scrollBudget.mode !== "advanced";
    const setScroll = (patch: {
      budget?: Partial<EffectiveConnectionScroll["budget"]>;
      cache?: Partial<EffectiveConnectionScroll["cache"]>;
    }) => {
      host.onConnectionScroll({
        budget: { ...scrollBudget, ...patch.budget },
        cache: { ...scroll.cache, ...patch.cache },
      });
    };
    const setShare = (key: "reserved" | "verbatim" | "compression", raw: string) => {
      const shares = { ...scrollBudget.shares };
      if (raw.trim() === "") delete shares[key];
      else {
        const n = Number(raw);
        if (Number.isFinite(n)) shares[key] = Math.min(1, Math.max(0, n / 100));
      }
      setScroll({ budget: { shares } });
    };
    const numberPatch = (
      group: "budget" | "cache",
      key: string,
      value: string,
      min = 0,
      max = Number.MAX_SAFE_INTEGER,
    ) => {
      const n = value.trim() === "" ? 0 : Number(value);
      const next = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : 0;
      if (group === "budget") setScroll({ budget: { [key]: next } });
      else setScroll({ cache: { [key]: next } });
    };
    const contextSizeValue = host._chatDraft.context_size;
    const isImageTarget = type === "image" || type === "multimodal";
    const aggregateKey = aggregateProviderKey(host._providers, api);
    const focusDefault = (focus: string): string =>
      host._imageDefaults.image_focus_instructions?.[focus] ?? "";
    const focusValue = (focus: string): string =>
      c ? (cfg.image_focus_instructions?.[focus] ?? "") : focusDefault(focus);
    const focusOverride = (focus: string): boolean =>
      !!c && focusValue(focus) !== focusDefault(focus);
    const textValue = (key: "image_textgen_pre" | "image_textgen_post" | "image_prompt" | "image_negativeprompt", stored: string | undefined): string =>
      c ? (stored ?? "") : imageDefaultText(host._imageDefaults, key);
    const textOverride = (key: "image_textgen_pre" | "image_textgen_post" | "image_prompt" | "image_negativeprompt", stored: string | undefined): boolean =>
      !!c && textValue(key, stored) !== imageDefaultText(host._imageDefaults, key);
    const numberValue = (key: "image_width" | "image_height" | "image_steps" | "image_cfg", stored: number | undefined): string =>
      c ? String(stored ?? 0) : imageDefaultText(host._imageDefaults, key);
    const numberOverride = (key: "image_width" | "image_height" | "image_steps" | "image_cfg", stored: number | undefined): boolean =>
      !!c && numberValue(key, stored) !== imageDefaultText(host._imageDefaults, key);
    const imageBadge = (overridden: boolean) =>
      c
        ? html`<span class="badge ${overridden ? "over" : ""}">${overridden ? "override" : "profile default"}</span>`
        : null;
    const resetImageGroup = (e: Event, fields: readonly (keyof ImageSettings)[]) =>
      resetImageFields(e, (form) => {
        for (const field of fields) setFormValue(form, field, host._imageDefaults[field]);
      });
    const resetFocusGroup = (e: Event) =>
      resetImageFields(e, (form) => {
        for (const focus of IMAGE_FOCUS) {
          setFormValue(form, `image_focus_${focus}`, focusDefault(focus));
        }
      });
    const testStatus = test
      ? html`<div class="status ${test.ok ? "ok" : "error"}">
          ${test.ok ? "ok" : "failed"}  |  ${test.model ?? ""}${test.latency_ms ? `  |  ${test.latency_ms} ms` : ""}
          ${test.base_url ? html`  |  ${test.base_url}` : null}
          ${test.endpoint_source ? html`  |  via ${test.endpoint_source}` : null}
          ${test.reply ? html`  |  reply: ${test.reply}` : null}
          ${test.error ? html`  |  ${test.error}` : null}
        </div>`
      : null;
    return renderEditorShell(
      c ? `Connection: ${c.name} #${c.id}` : "New connection",
      {
        body: html`
          <div class="form-grid">
            <div class="full hint">
              A connection is one configuration on a provider account: its type, model, and
              generation settings. The same API can back chat and image connections.
            </div>
            <input type="hidden" name="api_id" .value=${String(apiId ?? "")} />
        <label>name <ui-help label="connection name" text="Label for this connection in chat, party, and image pickers."></ui-help> <input name="name" .value=${c?.name ?? ""} /></label>
        <label>provider endpoint <ui-help label="provider endpoint" text="API account that supplies the protocol, endpoint, and secret. Connections only carry type/model/generation settings."></ui-help>
          <ui-picker
            .items=${apiPickerOptions}
            .value=${String(apiId ?? "")}
            searchable
            search-placeholder="search endpoints…"
            placeholder="choose a provider endpoint…"
            empty-text="no provider endpoints"
            @change=${(e: CustomEvent<PickerChangeDetail>) => {
              const id = Number(e.detail.key);
              host._connectionApiId = id;
              host._apiProtocol = host.apiFor(id)?.protocol ?? "openai";
              const supported = connectionTypesFor(host.providerForApi(id));
              if (!supported.includes(host._connectionType)) {
                host._connectionType = defaultConnectionType(host.providerForApi(id));
              }
              void host.loadModels(id, true, host._connectionType);
              const key = aggregateProviderKey(host._providers, host.apiFor(id));
              if (key) void host.loadProviders(id, key, host._connectionModel, true);
              else host.resetProviders();
            }}
          ></ui-picker>
        </label>
        <div class="full hint">
          ${api ? `Via ${api.name || api.protocol}  |  ${api.protocol}  |  ${authSummary(api)}` : "Choose a provider endpoint."}
          ${api && !apiHasAuth(api) ? html`<strong> — image generation will be rejected (401) until this endpoint has a secret or auth scheme none</strong>` : null}
        </div>
        <label>type <ui-help label="connection type" text="chat or multimodal for text (multimodal can also target images when flagged); image for image targets; image_textgen only writes image descriptions."></ui-help>
          <select
            name="type"
            .value=${type}
            @change=${(e: Event) => {
              host._connectionType = (e.target as HTMLSelectElement).value as ConnectionType;
              // The provider catalog depends on the type (NanoGPT keeps image
              // models on their own endpoint), so refresh the picker.
              if (c?.id) void host.loadConnectionModels(c.id, true, host._connectionType);
              else if (apiId) void host.loadModels(Number(apiId), true, host._connectionType);
            }}
          >
            ${typeOptions.map((option) => html`<option value=${option} ?selected=${option === type}>${option.replace("_", " ")}</option>`)}
          </select>
        </label>
        <ui-field
          label="model"
          help="Provider model id. Limits, pricing, and capabilities come from the provider catalog or the cached LiteLLM metadata. Type a custom id or pick one."
        >
          <div class="row-actions">
            <ui-picker
              .items=${modelOptions}
              .value=${modelValue}
              create
              ?virtual=${true}
              row-height="38"
              placeholder="choose or type a model id…"
              search-placeholder="search models…"
              action-label=${host._modelsLoading ? "loading…" : "models"}
              action-title="fetch models for this connection type"
              ?action-disabled=${host._modelsLoading || !apiId}
              empty-text=${host._modelsPath
                ? "No models match this type — use show all or type an id."
                : "No models loaded — press models or type an id."}
              no-results-text="No matching models."
              @change=${(e: CustomEvent<PickerChangeDetail>) => host.onConnectionModel(String(e.detail.key))}
              @select-action=${() => {
                if (c?.id) void host.loadConnectionModels(c.id, true, host._connectionType);
                else void host.loadModels(Number(apiId), true, host._connectionType);
              }}
            ></ui-picker>
          </div>
        </ui-field>
        <input type="hidden" name="model" .value=${modelValue} />
        ${modelMeta && (modelSummary(modelMeta) || modelMeta.metadata_source)
          ? html`<div class="full hint">
              ${[modelSummary(modelMeta), modelMeta.metadata_source].filter(Boolean).join(" · ")}
            </div>`
          : null}
        ${aggregateKey
          ? html`
              <ui-field
                label="upstream provider"
                help="Optional provider slug for an aggregate router (NanoGPT/OpenRouter). Pick a cached provider or type a custom slug. Blank lets the router choose. Pinning one provider keeps its prompt cache warm; the router may add a provider-selection markup."
              >
                <ui-picker
                  .items=${providerOptions}
                  .value=${providerValue}
                  create
                  placeholder="auto (router chooses)"
                  empty-text="No providers loaded — type a slug."
                  no-results-text="No matching providers."
                  @change=${(e: CustomEvent<PickerChangeDetail>) =>
                    host.onConnectionProvider(String(e.detail.key))}
                ></ui-picker>
              </ui-field>
              <input type="hidden" name="provider" .value=${providerValue} />
              <label class="check-row">sticky / no fallback <ui-help label="sticky provider" text="Hard-pin the selected upstream provider and fail instead of falling back to another provider. Use this when prompt-cache affinity matters more than availability. Ignored when the provider field is blank."></ui-help>
                <input type="checkbox" name="provider_sticky" .checked=${cfg.provider_sticky === true} />
              </label>
              ${host._upstreamProvidersLoading || host._upstreamProvidersError || host._upstreamProviders.length
                ? html`<div class="full hint">
                    ${host._upstreamProvidersLoading
                      ? "loading providers…"
                      : `${host._upstreamProviders.length} provider(s)${host._upstreamProvidersStale ? " · cached" : ""}`}
                    <button
                      type="button"
                      class="link"
                      ?disabled=${host._upstreamProvidersLoading}
                      @click=${() => void host.loadProviders(Number(apiId), aggregateKey, modelValue, true)}
                    >refresh providers</button>
                    ${host._upstreamProvidersError ? html` · ${host._upstreamProvidersError}` : null}
                  </div>`
                : null}
            `
          : null}
        <label>tokenizer <ui-help label="tokenizer" text="Exact BPE name (cl100k_base, o200k_base, …) or blank to infer from the model; unknown values fall back to rune counting."></ui-help>
          <select name="tokenizer" .value=${cfg.tokenizer ?? ""}>
            ${TOKENIZERS.map(
              ([value, label]) => html`<option value=${value} ?selected=${(cfg.tokenizer ?? "") === value}>${label}</option>`,
            )}
          </select>
        </label>
        <label>max concurrent <ui-help label="connection concurrency" text="Cap for this connection, inside the API absolute cap and the adaptive pool."></ui-help>
          <input name="max_concurrency" type="number" min="0" .value=${String(cfg.max_concurrency ?? 0)} />
        </label>


        ${providerKey === "koboldcpp"
          ? html`
              <div class="full endpoint-box">
                <div class="row-actions">
                  <strong>KoboldCpp</strong>
                  <label>max context length <ui-help label="max context length" text="Default max context window (MCW) for chats on this connection; per-chat Settings → Context can override it."></ui-help>
                    <input
                      name="kobold_max_context_length"
                      type="number"
                      min="0"
                      .value=${String(providerConfig.max_context_length ?? 0)}
                    />
                  </label>
                  <label>rep pen <ui-help label="repetition penalty" text="KoboldCpp repetition penalty; uncommon for OpenAI-compatible providers."></ui-help>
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
                <label class="full">prompt template <ui-help label="prompt template" text="KoboldCpp wrapper using {{system}} and {{messages}}; leave blank for the provider default."></ui-help>
                  <textarea name="kobold_prompt_template" .value=${String(providerConfig.prompt_template ?? "")}></textarea>
                  <span class="hint">Supports {{system}} and {{messages}}. Empty uses the built-in roleplay template.</span>
                </label>
              </div>
            `
          : null}

        ${host._connectionType === "multimodal"
          ? html`
              <div class="full row-actions">
                <span class="hint">multimodal capabilities</span>
                <label class="check"><input type="checkbox" name="mm_image" .checked=${cfg.multimodal?.image ?? false} /> image <ui-help label="image capability" text="Lets this multimodal connection act as an image target."></ui-help></label>
                <label class="check"><input type="checkbox" name="mm_audio_generate" .checked=${cfg.multimodal?.audio_generate ?? false} /> audio generate</label>
                <label class="check"><input type="checkbox" name="mm_audio_stream" .checked=${cfg.multimodal?.audio_stream ?? false} /> audio stream</label>
                <label class="check"><input type="checkbox" name="mm_documents" .checked=${cfg.multimodal?.documents ?? false} /> documents</label>
              </div>
            `
          : null}

        ${isImageTarget
          ? html`
              <div class="full hint">
                Two-step targets run a text model first: it reads the scene and writes the image
                description, then the image driver renders it. Native multimodal image generation
                skips that stage and generates from the scene directly; provider knobs ride in
                <code>params.image.request_json</code>.
              </div>
              <div class="full hint">
                Image fields are stored on this connection. New connections start from the profile
                image defaults; a value that differs is marked override.
              </div>
              <div class="full row-actions">
                <strong>image text generation</strong>
                ${c
                  ? html`<button
                      type="button"
                      class="link image-default-reset"
                      data-group="text"
                      @click=${(e: Event) => resetImageGroup(e, ["image_textgen_pre", "image_textgen_post"])}
                    >use profile defaults</button>`
                  : null}
              </div>
              <label class="full">image text-generation pre ${imageBadge(textOverride("image_textgen_pre", cfg.image_textgen_pre))} <ui-help label="image textgen pre" text="System instructions for the text model that writes the image description in two-step targets."></ui-help> <span class="hint">— system instructions for the model that writes the image description</span>
                <textarea
                  name="image_textgen_pre"
                  .value=${textValue("image_textgen_pre", cfg.image_textgen_pre)}
                ></textarea>
              </label>
              <label class="full">image text-generation post ${imageBadge(textOverride("image_textgen_post", cfg.image_textgen_post))} <ui-help label="image textgen post" text="Extra guidance appended to the description request before the focus line."></ui-help> <span class="hint">— extra guidance appended to the description request, before the focus line</span>
                <textarea
                  name="image_textgen_post"
                  .value=${textValue("image_textgen_post", cfg.image_textgen_post)}
                ></textarea>
              </label>
              <div class="full options">
                <div class="row-actions">
                  <h4>Focus instructions</h4>
                  ${c
                    ? html`<button
                        type="button"
                        class="link image-default-reset"
                        data-group="focus"
                        @click=${resetFocusGroup}
                      >use profile defaults</button>`
                    : null}
                </div>
                <div class="full hint">
                  Reference text used for <code>/img &lt;focus&gt;</code>, inserted as
                  <code>Image focus: …</code>. A <code>/img &lt;text&gt;</code> command replaces
                  this with the typed text.
                </div>
                ${IMAGE_FOCUS.map(
                  (focus) => html`
                    <label class="full">
                      ${focus} ${imageBadge(focusOverride(focus))}
                      <span class="hint">inserted after “Image focus:”</span>
                      <textarea
                        name=${`image_focus_${focus}`}
                        .value=${focusValue(focus)}
                      ></textarea>
                    </label>
                  `,
                )}
              </div>
              <div class="full row-actions">
                <strong>image model variables</strong>
                ${c
                  ? html`<button
                      type="button"
                      class="link image-default-reset"
                      data-group="numbers"
                      @click=${(e: Event) => resetImageGroup(e, ["image_width", "image_height", "image_steps", "image_cfg"])}
                    >use profile defaults</button>`
                  : null}
              </div>
              <div class="grid full">
                <label>width ${imageBadge(numberOverride("image_width", cfg.image_width))} <ui-help label="width" text="Default generated width in pixels."></ui-help> <input name="image_width" type="number" min="0" .value=${numberValue("image_width", cfg.image_width)} /></label>
                <label>height ${imageBadge(numberOverride("image_height", cfg.image_height))} <ui-help label="height" text="Default generated height in pixels."></ui-help> <input name="image_height" type="number" min="0" .value=${numberValue("image_height", cfg.image_height)} /></label>
                <label>steps ${imageBadge(numberOverride("image_steps", cfg.image_steps))} <ui-help label="steps" text="Default diffusion steps for this target."></ui-help> <input name="image_steps" type="number" min="0" .value=${numberValue("image_steps", cfg.image_steps)} /></label>
                <label>CFG ${imageBadge(numberOverride("image_cfg", cfg.image_cfg))} <ui-help label="CFG" text="Default classifier-free guidance scale for this target."></ui-help> <input name="image_cfg" type="number" min="0" step="0.1" .value=${numberValue("image_cfg", cfg.image_cfg)} /></label>
              </div>
              <div class="full row-actions">
                <strong>prompt</strong>
                ${c
                  ? html`<button
                      type="button"
                      class="link image-default-reset"
                      data-group="prompt"
                      @click=${(e: Event) => resetImageGroup(e, ["image_prompt", "image_negativeprompt"])}
                    >use profile defaults</button>`
                  : null}
              </div>
              <label class="full">image prompt template ${imageBadge(textOverride("image_prompt", cfg.image_prompt))} <ui-help label="image prompt template" text="Applied to the generated description; {{prompt}} is replaced and a template without it is used as a prefix."></ui-help>
                <textarea
                  name="image_prompt"
                  .value=${textValue("image_prompt", cfg.image_prompt)}
                ></textarea>
                <span class="hint">
                  <code>{{prompt}}</code> is the generated description. A template without the macro is
                  used as a prefix so the description is never dropped.
                </span>
              </label>
              <label class="full">image negative prompt ${imageBadge(textOverride("image_negativeprompt", cfg.image_negativeprompt))} <ui-help label="image negative prompt" text="Optional exclusions sent to the image provider; {{prompt}} also resolves here."></ui-help>
                <textarea name="image_negativeprompt" .value=${textValue("image_negativeprompt", cfg.image_negativeprompt)}></textarea>
                <span class="hint">Optional exclusions. <code>{{prompt}}</code> also resolves here when present.</span>
              </label>
            `
          : null}

        ${isChat
          ? html`
              <div class="full options">
                <h4>Chat options</h4>
                <chat-options-editor
                  .draft=${host._chatDraft}
                  .modelContextWindow=${modelMeta?.context_window ?? 0}
                  .modelMaxOutputTokens=${modelMeta?.max_output_tokens ?? 0}
                  .hideContextSize=${isScrollCapable && scrollSimple}
                  @chat-options-change=${host.onChatDraft}
                ></chat-options-editor>
              </div>
              ${isPartyCapable
                ? html`
                    <fieldset class="full party-payload">
                      <legend>Party short payload</legend>
                      <div class="options">
                        <label class="check-row">
                          <input
                            type="checkbox"
                            name="party_specialized_enabled"
                            .checked=${partyEnabled}
                            @change=${(e: Event) => syncPartyWindows(e.currentTarget as HTMLInputElement)}
                          />
                          Force short party payload (specialization)
                        </label>
                        <div class="hint">
                          Profile role: ${partyRoleHint}.${partyRoles.length
                            ? " A chat can still select this connection; the profile role is a hint, not a guarantee."
                            : " No profile role; a chat can still select this connection."}
                        </div>
                        <div class="hint">
                          Only applies when this connection is the chat/universe connection; party
                          calls use this connection instead of a separate party connection; and
                          party configuration is forced specialization (this switch) instead of the
                          default piggyback mode.
                        </div>
                        <div class="grid">
                          <label>min window <ui-help
                            label="party min window"
                            text="Fallback floor used only when the connection has no context size; it never raises the short-payload cap."
                          ></ui-help>
                            <input
                              name="party_specialized_min"
                              type="number"
                              min="0"
                              placeholder="24000"
                              ?disabled=${!partyEnabled}
                              .value=${cfg.party_specialized?.min_window ? String(cfg.party_specialized.min_window) : ""}
                            />
                          </label>
                          <label>max window <ui-help
                            label="party max window"
                            text="Short-payload ceiling in tokens; 0 uses the connection context size."
                          ></ui-help>
                            <input
                              name="party_specialized_max"
                              type="number"
                              min="0"
                              placeholder="48000"
                              ?disabled=${!partyEnabled}
                              .value=${cfg.party_specialized?.max_window ? String(cfg.party_specialized.max_window) : ""}
                            />
                          </label>
                        </div>
                        <div class="hint">
                          Enabling this on the scene connection deliberately breaks provider cache
                          reuse for party and universe-reaction calls. A separate party connection
                          already uses the short format.
                        </div>
                      </div>
                    </fieldset>
                  `
                : null}
              ${isScrollCapable
                ? html`
                    <fieldset class="full connection-scroll">
                      <legend>Scroll</legend>
                      <div class="grid">
                        <label>Mode <ui-help
                          label="scroll mode"
                          text="Simple uses the shipped formula with one max context window. Advanced exposes the protected blocks, split, formula scale, and cache lifecycle."
                        ></ui-help>
                          <select
                            .value=${scrollBudget.mode}
                            @change=${(e: Event) =>
                              setScroll({
                                budget: {
                                  mode: (e.target as HTMLSelectElement).value as "simple" | "advanced",
                                },
                              })}
                          >
                            <option value="simple">Simple</option>
                            <option value="advanced">Advanced</option>
                          </select>
                        </label>
                      </div>
                      ${scrollSimple
                        ? html`
                            <div class="grid">
                              <label>Max context window <ui-help
                                label="max context window"
                                text="Prompt budget (MCW) for chats on this connection. A chat context override wins; unset falls back to 48000."
                              ></ui-help>
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  placeholder="48000"
                                  .value=${contextSizeValue === null ? "" : String(contextSizeValue)}
                                  @change=${(e: Event) => {
                                    const raw = (e.target as HTMLInputElement).value.trim();
                                    const n = raw === "" ? null : Number(raw);
                                    host.onChatDraftChange({
                                      ...host._chatDraft,
                                      context_size:
                                        n !== null && Number.isFinite(n)
                                          ? Math.max(0, Math.round(n))
                                          : null,
                                    });
                                  }}
                                />
                              </label>
                            </div>
                            <div class="hint">Uses the shipped formula for the rest.</div>
                          `
                        : html`
                            <div class="hint">
                              AT = MCW - INSTRUCT - current turn - recent rounds - lore.
                              MCW comes from Chat options above.
                            </div>
                            <div class="grid">
                              ${(
                                [
                                  ["reserved", "Reserved append headroom (R)"],
                                  ["verbatim", "Verbatim history (V)"],
                                  ["compression", "Compressed history (C)"],
                                ] as const
                              ).map(
                                ([key, label]) => html`
                                  <label>${label} % <ui-help
                                    label=${`${key} share`}
                                    text="Share of the available-token pool (AT). Blank uses the formula; 0 disables the bucket."
                                  ></ui-help>
                                    <input
                                      type="number"
                                      min="0"
                                      max="100"
                                      step="1"
                                      placeholder="formula"
                                      .value=${sharePercent(scrollBudget.shares[key])}
                                      @change=${(e: Event) =>
                                        setShare(key, (e.target as HTMLInputElement).value)}
                                    />
                                  </label>
                                `,
                              )}
                              <label>Summary (S) %
                                <input
                                  type="number"
                                  disabled
                                  .value=${String(summaryPercent(scrollBudget))}
                                />
                                <span class="hint">S = AT - R - V - C</span>
                              </label>
                            </div>
                            ${scrollBudget.shares.reserved !== undefined ||
                            scrollBudget.shares.verbatim !== undefined ||
                            scrollBudget.shares.compression !== undefined
                              ? (scrollBudget.shares.reserved ?? 0) +
                                  (scrollBudget.shares.verbatim ?? 0) +
                                  (scrollBudget.shares.compression ?? 0) >
                                1
                                ? html`<div class="hint">
                                    R + V + C exceed 100%; the server clamps compression,
                                    then verbatim.
                                  </div>`
                                : null
                              : null}

                            <details>
                              <summary>Protected blocks</summary>
                              <div class="grid">
                                <label>Current turn tokens <ui-help
                                  label="current turn tokens"
                                  text="Cache-build reserve when the chat has no user turn. 0 uses the percent."
                                ></ui-help>
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    .value=${String(scrollBudget.current_turn_tokens)}
                                    @change=${(e: Event) =>
                                      numberPatch("budget", "current_turn_tokens", (e.target as HTMLInputElement).value)}
                                  />
                                </label>
                                <label>Current turn percent
                                  <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="1"
                                    .value=${String(scrollBudget.current_turn_percent)}
                                    @change=${(e: Event) =>
                                      numberPatch("budget", "current_turn_percent", (e.target as HTMLInputElement).value, 0, 100)}
                                  />
                                </label>
                                <label>Recent rounds <ui-help
                                  label="recent rounds"
                                  text="Newest logical turns kept verbatim. The allocator may trim at most half under pressure."
                                ></ui-help>
                                  <input
                                    type="number"
                                    min="0"
                                    max="256"
                                    step="1"
                                    .value=${String(scrollBudget.recent_rounds)}
                                    @change=${(e: Event) =>
                                      numberPatch("budget", "recent_rounds", (e.target as HTMLInputElement).value, 0, 256)}
                                  />
                                </label>
                              </div>
                            </details>

                            <details>
                              <summary>Formula scale</summary>
                              <div class="grid">
                                <label>Ramp min
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    .value=${String(scrollBudget.ramp_min)}
                                    @change=${(e: Event) =>
                                      numberPatch("budget", "ramp_min", (e.target as HTMLInputElement).value)}
                                  />
                                </label>
                                <label>Ramp max
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    .value=${String(scrollBudget.ramp_max)}
                                    @change=${(e: Event) =>
                                      numberPatch("budget", "ramp_max", (e.target as HTMLInputElement).value)}
                                  />
                                </label>
                                <label>Preset
                                  <select
                                    .value=${scrollBudget.preset}
                                    @change=${(e: Event) =>
                                      setScroll({
                                        budget: {
                                          preset: (e.target as HTMLSelectElement)
                                            .value as "balanced" | "traditional",
                                        },
                                      })}
                                  >
                                    <option value="balanced">balanced</option>
                                    <option value="traditional">traditional</option>
                                  </select>
                                </label>
                                <label>Rebuild turns <ui-help
                                  label="rebuild turns"
                                  text="0 = auto (AutoRebuildTurns(MCW))."
                                ></ui-help>
                                  <input
                                    type="number"
                                    min="0"
                                    max="256"
                                    step="1"
                                    placeholder="0 = auto"
                                    .value=${String(scrollBudget.rebuild_turns)}
                                    @change=${(e: Event) =>
                                      numberPatch("budget", "rebuild_turns", (e.target as HTMLInputElement).value, 0, 256)}
                                  />
                                </label>
                              </div>
                            </details>

                            <details>
                              <summary>Cache lifecycle</summary>
                              <div class="grid">
                                <label>Idle TTL (seconds)
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    .value=${String(scroll.cache.ttl_secs)}
                                    @change=${(e: Event) =>
                                      numberPatch("cache", "ttl_secs", (e.target as HTMLInputElement).value)}
                                  />
                                </label>
                                <label>Death TTL (seconds)
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    .value=${String(scroll.cache.death_secs)}
                                    @change=${(e: Event) =>
                                      numberPatch("cache", "death_secs", (e.target as HTMLInputElement).value)}
                                  />
                                </label>
                                <label>Prompt cache key
                                  <select
                                    .value=${scroll.cache.prompt_cache_key}
                                    @change=${(e: Event) =>
                                      setScroll({
                                        cache: {
                                          prompt_cache_key: (e.target as HTMLSelectElement)
                                            .value as "auto" | "on" | "off",
                                        },
                                      })}
                                  >
                                    <option value="auto">auto</option>
                                    <option value="on">on</option>
                                    <option value="off">off</option>
                                  </select>
                                </label>
                                <label>Previous response id
                                  <select
                                    .value=${scroll.cache.previous_response_id}
                                    @change=${(e: Event) =>
                                      setScroll({
                                        cache: {
                                          previous_response_id: (e.target as HTMLSelectElement)
                                            .value as "auto" | "on" | "off",
                                        },
                                      })}
                                  >
                                    <option value="auto">auto</option>
                                    <option value="on">on</option>
                                    <option value="off">off</option>
                                  </select>
                                </label>
                              </div>
                            </details>
                          `}
                      <div class="row-actions">
                        <button type="button" @click=${host.resetConnectionScrollToShipped}>
                          reset to shipped
                        </button>
                        <span class="hint">
                          ${host._scrollInclude
                            ? "this connection stores its own Scroll block"
                            : "using the shipped connection.scroll block"}
                        </span>
                      </div>
                    </fieldset>
                  `
                : null}
              <label class="full">advanced chat JSON (unmanaged keys: path, stop, seed, stream, ...) <ui-help label="advanced chat JSON" text="Sent as params.chat after the structured chat options. Unmanaged keys are preserved; use it for provider-only knobs."></ui-help>
                <textarea name="advanced_chat" .value=${JSON.stringify(advanced, null, 2)}></textarea>
              </label>
              <label class="full">other params JSON (sections outside chat) <ui-help label="other params JSON" text="Params for sections other than chat (for example image or TTS). Merged before request_json."></ui-help>
                <textarea name="other_params" .value=${JSON.stringify(other, null, 2)}></textarea>
              </label>
              <label class="full">body JSON (merged last; params.chat.request_json) <ui-help label="body JSON" text="Merged into the provider request body last, so it wins over every other option."></ui-help>
                <textarea name="request_json" .value=${bodyText}></textarea>
              </label>
            `
          : html`<label class="full">params JSON
              <textarea name="params" .value=${JSON.stringify(cfg.params ?? {}, null, 2)}></textarea>
            </label>`}

        <label class="full">extra headers JSON <ui-help label="extra headers JSON" text="Connection-level header overrides; they win over API headers with the same name."></ui-help>
          <textarea name="extra_header" .value=${JSON.stringify(cfg.extra_header ?? {}, null, 2)}></textarea>
        </label>
        ${host._modelsError ? html`<div class="error full">models: ${host._modelsError}</div>` : null}
        ${host._models.length || host._modelsPath
          ? html`<div class="hint full">
              ${host._models.length} ${host._modelsFiltered ? type : ""} model(s)
              ${host._modelsPath ? `from ${host._modelsPath}` : ""}
              ${host._modelsConnectionId ? ` (connection #${host._modelsConnectionId})` : host._modelsApiId ? ` (${host.apiLabel(host._modelsApiId)})` : ""}
              ${host._modelsFiltered ? null : " · unfiltered"}
              <button
                type="button"
                class="link"
                ?disabled=${host._modelsLoading}
                @click=${() => {
                  const conn = host._connections.find((row) => row.id === host._modelsConnectionId);
                  if (conn?.id) {
                    void host.loadConnectionModels(conn.id, true, host._connectionType, host._modelsFiltered);
                  } else if (apiId) {
                    void host.loadModels(Number(apiId), true, host._connectionType, host._modelsFiltered);
                  }
                }}
              >${host._modelsFiltered ? "show all" : "filter by type"}</button>
            </div>`
          : null}
          </div>
        `,
        footer: html`
          <button type="submit">${c ? "save" : "create connection"}</button>
          ${c
            ? html`
                <button type="button" ?disabled=${host._testing} @click=${() => void host.testConnection(c)}>
                  ${host._testing ? "testing..." : "test connection"}
                </button>
                <button type="button" @click=${() => void host.deleteConnection(c.id)}>delete</button>
              `
            : html`<span class="hint">save first to test</span>`}
        `,
        submit: (e: Event) => host.saveConnection(e, c),
      },
      renderEditorStatus(host, testStatus),
    );
  }
