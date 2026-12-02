// Nav + secret editor for the connections settings screen. The screen
// owns state and persistence; these render-only helpers keep the controller
// focused on selection/loading.
import { html } from "lit";
import type { API, CacheGroup, Connection, SecretInfo } from "../../api/types";
import { CONNECTION_TYPES } from "../../api/types";
import {
  cacheMembership,
  connectionOptions,
  connectionsFor,
} from "../../state/connections";
import type { ProfileConnectionDefaults, ProfileDefaultNeed } from "../../state/connections";
import "../ui/ui-help";
import "../ui/ui-picker";
import type { PickerChangeDetail } from "../ui/ui-picker";

export type ConnectionSelection =
  | { kind: "secret"; name: string | null }
  | { kind: "api"; id: number | null }
  | { kind: "connection"; id: number | null };

export interface ConnectionEditorHost {
  _secrets: SecretInfo[];
  _apis: API[];
  _connections: Connection[];
  _cacheGroups: CacheGroup[];
  _profileDefaults: ProfileConnectionDefaults;
  _navQuery: string;
  _navType: string;
  isSelected(kind: ConnectionSelection["kind"], key: string | number | null): boolean;
  selectedConnectionId(): number | null;
  select(kind: ConnectionSelection["kind"], key: string | number | null): void;
  setNavQuery(value: string): void;
  setNavType(value: string): void;
  secretInUse(name: string): boolean;
  apiLabel(id: number): string;
  deleteSecret(name: string): Promise<void>;
  deleteAPI(id: number): Promise<void>;
  deleteConnection(id: number): Promise<void>;
  copyConnection(c: Connection): Promise<void>;
  saveSecret(e: Event, existing: string | null): Promise<void>;
  setProfileDefault(need: ProfileDefaultNeed, id: number): Promise<void>;
}

function typeBadge(type: string) {
  return html`<span class="badge type-${type}">${type.replace("_", " ")}</span>`;
}

export function renderConnectionNav(host: ConnectionEditorHost) {
    const query = (host._navQuery ?? "").trim().toLowerCase();
    const typeFilter = host._navType ?? "";
    const matches = (...parts: (string | number | undefined)[]) =>
      !query ||
      parts.some((part) => String(part ?? "").toLowerCase().includes(query));
    const secrets = host._secrets.filter((s) => matches(s.name, s.account));
    const apis = host._apis.filter((a) => matches(a.name, a.protocol, a.connection));
    const connections = host._connections.filter(
      (c) =>
        (!typeFilter || c.type === typeFilter) &&
        matches(c.name, c.type, c.config?.model, host.apiLabel(c.api_id)),
    );
    const connectionCount = (apiId: number) =>
      host._connections.filter((c) => c.api_id === apiId).length;

    const defaultRow = (need: ProfileDefaultNeed, label: string) => {
      const selected = host._profileDefaults[need];
      const list = connectionsFor(
        host._connections,
        need === "party" ? "chat" : need,
      );
      const head = [{ key: "unset", label: "unset (inherit)" }];
      if (selected > 0 && !list.some((connection) => connection.id === selected)) {
        head.push({ key: String(selected), label: `#${selected} (missing)` });
      }
      const options = connectionOptions(list, { head, meta: ["type", "model"] });
      return html`
        <div class="default-row" data-default=${need}>
          <span class="default-label">${label}</span>
          <ui-picker
            .items=${options}
            .value=${selected > 0 ? String(selected) : "unset"}
            placeholder="unset (inherit)"
            searchable
            search-placeholder="search connections…"
            empty-text="no connections"
            @change=${(e: CustomEvent<PickerChangeDetail>) =>
              void host.setProfileDefault(need, Number(e.detail.key) || 0)}
          ></ui-picker>
        </div>
      `;
    };

    const item = (
      kind: ConnectionSelection["kind"],
      key: string | number,
      title: string,
      meta: string,
      onDelete: () => void,
      onCopy?: () => void,
      badge?: unknown,
    ) => html`
      <div class="row">
        <button
          class="item ${host.isSelected(kind, key) ? "selected" : ""}"
          @click=${() => host.select(kind, key)}
        >
          <span class="line">
            <span class="name">${title}</span>
            ${badge ?? null}
          </span>
          <span class="meta">${meta}</span>
        </button>
        ${onCopy ? html`<button class="copy" title="copy" @click=${onCopy}>copy</button>` : null}
        <button class="del" title="delete" @click=${onDelete}>×</button>
      </div>
    `;

    return html`
      <nav>
        <div class="nav-tools">
          <input
            class="search"
            type="search"
            placeholder="filter names, models, types…"
            .value=${host._navQuery}
            @input=${(e: Event) => host.setNavQuery((e.target as HTMLInputElement).value)}
          />
          <select
            title="connection type"
            .value=${host._navType}
            @change=${(e: Event) => host.setNavType((e.target as HTMLSelectElement).value)}
          >
            <option value="">all connection types</option>
            ${CONNECTION_TYPES.map(
              (type) => html`<option value=${type}>${type.replace("_", " ")}</option>`,
            )}
          </select>
        </div>

        <div class="group profile-defaults">
          <div class="group-head">
            <strong>Profile defaults</strong>
          </div>
          <span class="hint">New chats and images inherit these until a chat overrides them.</span>
          ${defaultRow("party", "party text")}
          ${defaultRow("image", "image")}
          ${defaultRow("image_text", "image text")}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>Secrets (${secrets.length})</strong>
            <button title="new secret" @click=${() => host.select("secret", null)}>+</button>
          </div>
          ${secrets.length
            ? secrets.map((s) =>
                item(
                  "secret",
                  s.name,
                  s.account ? `${s.name} (${s.account})` : s.name,
                  host.secretInUse(s.name) ? "in use" : "write-only value",
                  () => void host.deleteSecret(s.name),
                ),
              )
            : html`<span class="hint">${query ? "no matches" : "none yet"}</span>`}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>APIs (${apis.length})</strong>
            <button title="new API" @click=${() => host.select("api", null)}>+</button>
          </div>
          ${apis.length
            ? apis.map((a) =>
                item(
                  "api",
                  a.id,
                  a.name || `${a.protocol} API`,
                  `${a.protocol} · #${a.id} · ${a.connection || "configured endpoint"} · ${connectionCount(a.id)} connection(s)`,
                  () => void host.deleteAPI(a.id),
                ),
              )
            : html`<span class="hint">${query ? "no matches" : "none yet"}</span>`}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>Connections (${connections.length})</strong>
            <button title="new connection" @click=${() => host.select("connection", null)}>+</button>
          </div>
          ${connections.length
            ? connections.map((c) =>
                item(
                  "connection",
                  c.id,
                  c.name,
                  `${host.apiLabel(c.api_id)}  |  ${c.config?.model || "no model"}`,
                  () => void host.deleteConnection(c.id),
                  () => void host.copyConnection(c),
                  typeBadge(c.type),
                ),
              )
            : html`<span class="hint">${query || typeFilter ? "no matches" : "none yet"}</span>`}
        </div>

        <div class="group cache-groups">
          <div class="group-head">
            <strong>Cache groups (${host._cacheGroups.length})</strong>
          </div>
          ${host._cacheGroups.length
            ? host._cacheGroups.map((group) => {
                const selected = cacheMembership(host._cacheGroups, host.selectedConnectionId());
                const sameGroup = selected?.group.key === group.key;
                return html`
                  <div class="cache-group" data-cache-group=${group.key}>
                    <div class="cache-title" title=${group.endpoint}>
                      <span class="cache-model">${group.model || "no model"}</span>
                      <span class="meta">${group.provider} · ${group.endpoint || "configured endpoint"}</span>
                    </div>
                    ${group.variants.map((variant) => {
                      const sameVariant = sameGroup && selected?.variant.key === variant.key;
                      return html`
                        <div class="cache-variant ${sameVariant ? "same-cache" : ""}">
                          <div class="cache-variant-head">
                            <span class="cache-label">${variant.label}</span>
                            ${sameGroup && !sameVariant
                              ? html`<span class="badge separate">separate cache</span>`
                              : null}
                          </div>
                          ${variant.connections.map((member) => {
                            const relation = sameGroup
                              ? sameVariant
                                ? "same-cache"
                                : "separate-cache"
                              : "";
                            const meta = `${member.type.replace("_", " ")}${
                              member.reasoning ? ` · reasoning ${member.reasoning}` : ""
                            }`;
                            return html`
                              <button
                                class="cache-member ${relation}"
                                title=${meta}
                                @click=${() => host.select("connection", member.id)}
                              >
                                <span class="name">${member.name}</span>
                                <span class="meta">${meta}</span>
                                ${relation === "separate-cache"
                                  ? html`<span class="badge separate">separate cache</span>`
                                  : null}
                              </button>
                            `;
                          })}
                        </div>
                      `;
                    })}
                  </div>
                `;
              })
            : html`<span class="hint">no text-capable connections yet</span>`}
        </div>
      </nav>
    `;
  }


export function renderSecretForm(host: ConnectionEditorHost, name: string | null) {
    const account = name ? host._secrets.find((s) => s.name === name)?.account ?? "" : "";
    return html`
      <h3>${name ? `Secret: ${name}` : "New secret"}</h3>
      <form class="grid" @submit=${(e: Event) => host.saveSecret(e, name)}>
        <label>name <ui-help
          label="secret name"
          text="Label used by API rows (for example openai or work). It is not the account or the value."
        ></ui-help>
          <input name="name" .value=${name ?? ""} ?readonly=${name !== null} placeholder="e.g. openai" />
        </label>
        <label>account (lowercase alphanumeric, optional) <ui-help
          label="secret account"
          text="Use distinct labels to force URLs with this secret account label to be treated as separate accounts, and therefore separate connection pools. Leaving blank or keeping the same label keeps a shared connection pool."
        ></ui-help>
          <input name="account" .value=${account} placeholder="e.g. work" />
        </label>
        <label>value (write-only) <ui-help
          label="secret value"
          text="The API key/token. It is encrypted at rest and never returned by the server."
        ></ui-help>
          <input name="value" type="password" placeholder=${name ? "new value" : "secret value"} />
        </label>
        <div class="row-actions full">
          <button type="submit">${name ? "update value" : "create secret"}</button>
          ${name ? html`<button type="button" @click=${() => void host.deleteSecret(name)}>delete</button>` : null}
          <span class="hint">The stored value is never returned by the server.</span>
        </div>
      </form>
    `;
  }
