// Presentational provider-endpoint and connection-profile forms for the
// connections settings screen. The host owns state and persistence; these
// functions only render, so the controller stays about selection/loading.
import { html } from "lit";
import type { TemplateResult } from "lit";
import { getClientIPHint } from "../state/client-address";
import { advancedFromChat, splitParams } from "../state/chat-options";
import type { ChatDraft } from "../state/chat-options";
import type {
  API,
  ClientAddressInfo,
  Connection,
  ConnectionTest,
  ModelInfo,
  ProviderSpec,
} from "../api/types";

export const TOKENIZERS: [string, string][] = [
  ["", "Auto (infer from model)"],
  ["cl100k_base", "cl100k_base"],
  ["o200k_base", "o200k_base"],
  ["p50k_base", "p50k_base"],
  ["r40k_base", "r40k_base"],
  ["rune", "rune (approximate / unknown)"],
];

export interface ConnectionFormHost {
  _providers: ProviderSpec[];
  _apis: API[];
  _clientInfo: ClientAddressInfo | null;
  _detecting: boolean;
  _apiProtocol: string;
  _apiEndpointMode: "api" | "client" | "fixed" | "bridge";
  _apiClientSource: "auto" | "proxy" | "remote" | "hint";
  _connectionType: "chat" | "image" | "multimodal" | "image_textgen";
  _connectionApiId: number;
  _chatDraft: ChatDraft;
  _models: ModelInfo[];
  _modelsLoading: boolean;
  _modelsError: string;
  _modelsApiId: number;
  _modelsConnectionId: number;
  _test: ConnectionTest | null;
  _testing: boolean;
  providerSpec(key: string): ProviderSpec | undefined;
  providerForApi(id: number): ProviderSpec | undefined;
  apiFor(id: number): API | undefined;
  apiLabel(id: number): string;
  apiOptions(selected?: number): TemplateResult[];
  saveAPI(e: Event, existing?: API): Promise<void>;
  deleteAPI(id: number): Promise<void>;
  detectAddress(): Promise<void>;
  saveHint(value: string): void;
  saveConnection(e: Event, existing?: Connection): Promise<void>;
  deleteConnection(id: number): Promise<void>;
  testConnection(c: Connection): Promise<void>;
  loadModels(apiId: number, force?: boolean): Promise<void>;
  loadConnectionModels(connId: number, force?: boolean): Promise<void>;
  onChatDraft: (e: CustomEvent<ChatDraft>) => void;
}

export function renderAPIForm(host: ConnectionFormHost, a?: API) {
    const cfg = a?.config ?? {};
    const protocol = host._apiProtocol || a?.protocol || "openai";
    const provider = host.providerSpec(protocol);
    const endpoint = cfg.endpoint ?? { mode: "api" };
    const endpointMode = host._apiEndpointMode || endpoint.mode || "api";
    const client = endpoint.client ?? {};
    const clientSource = host._apiClientSource || client.source || "auto";
    const defaultPort = provider?.default_local_port ?? 0;
    const info = host._clientInfo;
    const types = provider?.connection_types?.length
      ? provider.connection_types
      : ["chat", "image", "multimodal", "image_textgen"];
    return html`
      <h3>${a ? `Provider endpoint: ${a.name || a.protocol} #${a.id}` : "New provider endpoint"}</h3>
      <form class="grid" @submit=${(e: Event) => host.saveAPI(e, a)}>
        <label>name
          <input name="name" .value=${a?.name ?? ""} placeholder="OpenAI, OpenRouter, Local Kobold" />
        </label>
        <label>protocol
          <select
            name="protocol"
            .value=${protocol}
            @change=${(e: Event) => {
              const next = (e.target as HTMLSelectElement).value;
              host._apiProtocol = next;
              const spec = host.providerSpec(next);
              if (spec && !spec.endpoint_modes.includes(host._apiEndpointMode)) {
                host._apiEndpointMode = "api";
              }
            }}
          >
            ${host._providers.map(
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
                  host._apiEndpointMode = (e.target as HTMLSelectElement).value as typeof host._apiEndpointMode;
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
                              host._apiClientSource = (e.target as HTMLSelectElement).value as typeof host._apiClientSource;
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
                        <button type="button" ?disabled=${host._detecting} @click=${host.detectAddress}>
                          ${host._detecting ? "detecting..." : "detect local address"}
                        </button>
                      </div>
                      <label class="full">client address hint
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
          ${a ? html`<button type="button" @click=${() => void host.deleteAPI(a.id)}>delete</button>` : null}
        </div>
      </form>
    `;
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
    const test = host._test;
    const isChat = host._connectionType !== "image";
    const isImageTarget = host._connectionType === "image" || host._connectionType === "multimodal";
    return html`
      <h3>${c ? `Connection: ${c.name} #${c.id}` : "New connection"}</h3>
      <form class="grid" @submit=${(e: Event) => host.saveConnection(e, c)}>
        <label>type
          <select
            name="type"
            .value=${host._connectionType}
            @change=${(e: Event) => {
              host._connectionType = (e.target as HTMLSelectElement).value as "chat" | "image" | "multimodal" | "image_textgen";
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
              host._connectionApiId = id;
              host._apiProtocol = host.apiFor(id)?.protocol ?? "openai";
              void host.loadModels(id, true);
            }}
          >
            ${host.apiOptions(Number(apiId))}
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
              ?disabled=${host._modelsLoading || !apiId}
              @click=${() => {
                if (c?.id) void host.loadConnectionModels(c.id, true);
                else void host.loadModels(Number(apiId), true);
              }}
            >${host._modelsLoading ? "loading..." : "models"}</button>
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

        ${host._connectionType === "multimodal"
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
              <div class="full hint">
                Two-step targets use the textgen pre/post and prompt template. Native multimodal image
                generation ignores them and generates from the scene directly; provider knobs ride in
                <code>params.image.request_json</code>.
              </div>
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
                  .draft=${host._chatDraft}
                  @chat-options-change=${host.onChatDraft}
                ></chat-options-editor>
              </div>
              <label class="full">advanced chat JSON (unmanaged keys: path, stop, seed, stream, ...)
                <textarea name="advanced_chat" .value=${JSON.stringify(advanced, null, 2)}></textarea>
              </label>
              <div class="full options">
                <h4>Party specialization</h4>
                <label class="check">
                  <input type="checkbox" name="party_specialized_enabled" .checked=${cfg.party_specialized?.enabled ?? false} />
                  short party payload on this connection
                </label>
                <div class="grid">
                  <label>min window
                    <input name="party_specialized_min" type="number" min="0" placeholder="24000"
                      .value=${cfg.party_specialized?.min_window ? String(cfg.party_specialized.min_window) : ""} />
                  </label>
                  <label>max window
                    <input name="party_specialized_max" type="number" min="0" placeholder="48000"
                      .value=${cfg.party_specialized?.max_window ? String(cfg.party_specialized.max_window) : ""} />
                  </label>
                </div>
                <div class="hint">
                  Enabling this on the universe connection deliberately breaks provider cache reuse for party calls.
                  A different party connection always uses the short format.
                </div>
              </div>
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
          ${host._models.map((m) => html`<option value=${m.id}></option>`)}
        </datalist>
        ${host._modelsError ? html`<div class="error full">models: ${host._modelsError}</div>` : null}
        ${host._models.length
          ? html`<div class="hint full">${host._models.length} model(s) from ${host._modelsConnectionId ? `connection #${host._modelsConnectionId}` : host.apiLabel(host._modelsApiId)}</div>`
          : null}
        <div class="row-actions full">
          <button type="submit">${c ? "save" : "create connection"}</button>
          ${c
            ? html`
                <button type="button" ?disabled=${host._testing} @click=${() => void host.testConnection(c)}>
                  ${host._testing ? "testing..." : "test connection"}
                </button>
                <button type="button" @click=${() => void host.deleteConnection(c.id)}>delete</button>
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
