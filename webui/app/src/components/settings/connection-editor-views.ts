// Cache aside, the three virtualized panels, the shared editor shell, and the
// secret editor for the connections settings screen. The screen owns state and
// persistence; these render-only helpers keep the controller focused on
// selection/loading.
import { html, type TemplateResult } from "lit";
import type { API, CacheGroup, Connection, SecretInfo } from "../../api/types";
import { CONNECTION_TYPES } from "../../api/types";
import {
  assignedDefaultRoles,
  cacheMembership,
  connectionDefaultRoles,
  profileDefaultLabel,
} from "../../state/connections";
import type { ProfileConnectionDefaults, ProfileDefaultNeed } from "../../state/connections";
import "../ui/ui-help";
import "../ui/ui-popover";
import "../ui/ui-virtual-list";

export type ConnectionSelection =
  | { kind: "secret"; name: string | null }
  | { kind: "api"; id: number | null }
  | { kind: "connection"; id: number | null };

export type ConnectionMobileList = "secrets" | "apis" | "connections";

/** One screen-level quick-set popover anchored to a row star button. */
export interface ConnectionDefaultMenu {
  connectionId: number;
  anchor: HTMLElement;
}

const DEFAULT_ROLE_ORDER: readonly ProfileDefaultNeed[] = [
  "chat",
  "party",
  "universe",
  "image",
  "image_text",
];

// Shared editor view contract: the body owns the form grid and hints, the
// footer owns the action buttons, and the host owns submit/persistence.
export interface EditorView {
  body: TemplateResult;
  footer: TemplateResult;
  submit: (e: Event) => void | Promise<void>;
}

export interface EditorStatusHost {
  _error: string;
  _ok: string;
}

// One fixed shell for every connections editor: header and footer stay put
// while only the body scrolls.
export function renderEditorShell(
  title: string,
  view: EditorView,
  status?: TemplateResult | null,
): TemplateResult {
  return html`
    <section class="editor-panel">
      <header class="editor-head">
        <h3>${title}</h3>
      </header>
      <form class="editor-form" @submit=${view.submit}>
        <div class="editor-body">${view.body}</div>
        <footer class="editor-foot">
          ${status ? html`<div class="editor-status">${status}</div>` : null}
          <div class="editor-actions">${view.footer}</div>
        </footer>
      </form>
    </section>
  `;
}

// Screen-level error/ok lines plus an optional view-specific status (the
// connection test result). Null keeps the status row out of the footer.
export function renderEditorStatus(
  host: EditorStatusHost,
  extra?: TemplateResult | null,
): TemplateResult | null {
  if (!host._error && !host._ok && !extra) return null;
  return html`
    ${host._error ? html`<div class="error">${host._error}</div>` : null}
    ${host._ok ? html`<div class="ok">${host._ok}</div>` : null}
    ${extra ?? null}
  `;
}

export interface SecretEditorHost extends EditorStatusHost {
  _secrets: SecretInfo[];
  deleteSecret(name: string): Promise<void>;
  saveSecret(e: Event, existing: string | null): Promise<void>;
}

export interface ConnectionsWorkspaceHost {
  _secrets: SecretInfo[];
  _apis: API[];
  _connections: Connection[];
  _cacheGroups: CacheGroup[];
  _profileDefaults: ProfileConnectionDefaults;
  _defaultMenu: ConnectionDefaultMenu | null;
  _secretQuery: string;
  _apiQuery: string;
  _connectionQuery: string;
  _connectionTypeFilter: string;
  _cacheQuery: string;
  _cacheCollapsed: boolean;
  _mobileList: ConnectionMobileList;
  selectedKey(kind: ConnectionSelection["kind"]): string | null;
  selectedConnectionId(): number | null;
  select(kind: ConnectionSelection["kind"], key: string | number | null): void;
  secretInUse(name: string): boolean;
  apiLabel(id: number): string;
  deleteSecret(name: string): Promise<void>;
  deleteAPI(id: number): Promise<void>;
  deleteConnection(id: number): Promise<void>;
  copyConnection(connection: Connection): Promise<void>;
  setSecretQuery(value: string): void;
  setAPIQuery(value: string): void;
  setConnectionQuery(value: string): void;
  setConnectionTypeFilter(value: string): void;
  setCacheQuery(value: string): void;
  toggleCache(): void;
  openDefaultMenu(connectionId: number, anchor: HTMLElement): void;
  closeDefaultMenu(): void;
  setProfileDefault(need: ProfileDefaultNeed, id: number): Promise<void>;
}

function matches(query: string, ...parts: (string | number | undefined | null)[]): boolean {
  if (!query) return true;
  return parts.some((part) => String(part ?? "").toLowerCase().includes(query));
}

export function filterSecrets(
  secrets: readonly SecretInfo[],
  rawQuery: string,
): SecretInfo[] {
  const query = rawQuery.trim().toLowerCase();
  return secrets.filter((secret) => matches(query, secret.name, secret.account));
}

export function filterAPIs(apis: readonly API[], rawQuery: string): API[] {
  const query = rawQuery.trim().toLowerCase();
  return apis.filter((api) => matches(query, api.name, api.protocol, api.connection));
}

export function filterConnections(
  list: readonly Connection[],
  rawQuery: string,
  typeFilter: string,
  apiLabel: (id: number) => string,
): Connection[] {
  const query = rawQuery.trim().toLowerCase();
  return list.filter(
    (connection) =>
      (!typeFilter || connection.type === typeFilter) &&
      matches(query, connection.name, connection.type, connection.config?.model, apiLabel(connection.api_id)),
  );
}

// A group stays visible when the group itself or any member matches, so the
// same-CacheKey highlight keeps its sibling context.
export function filterCacheGroups(
  groups: readonly CacheGroup[],
  rawQuery: string,
): CacheGroup[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...groups];
  return groups.filter((group) => {
    if (matches(query, group.model, group.provider, group.endpoint)) return true;
    return group.variants.some(
      (variant) =>
        matches(query, variant.label) ||
        variant.connections.some((member) => matches(query, member.name)),
    );
  });
}

function emptyHint(query: string): string {
  return query.trim() ? "no matches" : "none yet";
}

function typeBadge(type: string): TemplateResult {
  return html`<span class="badge">${type.replace("_", " ")}</span>`;
}

export function renderCacheAside(host: ConnectionsWorkspaceHost): TemplateResult {
  const groups = filterCacheGroups(host._cacheGroups, host._cacheQuery);
  const collapsed = host._cacheCollapsed;
  const membership = cacheMembership(host._cacheGroups, host.selectedConnectionId());
  return html`
    <aside class="cache-aside ${collapsed ? "collapsed" : ""}">
      <header class="cache-head">
        <button
          type="button"
          class="cache-toggle"
          title=${collapsed ? "expand cache groups" : "collapse cache groups"}
          aria-expanded=${collapsed ? "false" : "true"}
          @click=${host.toggleCache}
        >
          ${collapsed ? "»" : "«"}
        </button>
        <strong>Cache groups (${groups.length})</strong>
      </header>
      ${collapsed
        ? null
        : html`
            <div class="cache-filter">
              <input
                type="search"
                data-filter="cache"
                placeholder="filter groups, members…"
                .value=${host._cacheQuery}
                @input=${(e: Event) => host.setCacheQuery((e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="cache-body">
              ${groups.length
                ? groups.map((group) => {
                    const sameGroup = membership?.group.key === group.key;
                    return html`
                      <div class="cache-group" data-cache-group=${group.key}>
                        <div class="cache-title" title=${group.endpoint}>
                          <span class="cache-model">${group.model || "no model"}</span>
                          <span class="meta">${group.provider} · ${group.endpoint || "configured endpoint"}</span>
                        </div>
                        ${group.variants.map((variant) => {
                          const sameVariant = sameGroup && membership?.variant.key === variant.key;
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
                                    type="button"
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
                : html`<div class="empty">
                    ${host._cacheQuery.trim() ? "no matches" : "no text-capable connections yet"}
                  </div>`}
            </div>
          `}
    </aside>
  `;
}

interface PanelSpec {
  id: ConnectionMobileList;
  kind: ConnectionSelection["kind"];
  title: string;
  count: number;
  addTitle: string;
  filter: TemplateResult;
  body: TemplateResult;
}

function renderPanel(host: ConnectionsWorkspaceHost, spec: PanelSpec): TemplateResult {
  return html`
    <section
      id="connections-${spec.id}"
      class="panel ${host._mobileList === spec.id ? "active" : ""}"
      data-panel=${spec.id}
      role="tabpanel"
    >
      <header class="panel-head">
        <strong>${spec.title}</strong>
        <span class="count">${spec.count}</span>
        <button type="button" title=${spec.addTitle} @click=${() => host.select(spec.kind, null)}>+</button>
      </header>
      <div class="panel-filters">${spec.filter}</div>
      <div class="panel-body">${spec.body}</div>
    </section>
  `;
}

export function renderSecretsPanel(host: ConnectionsWorkspaceHost): TemplateResult {
  const secrets = filterSecrets(host._secrets, host._secretQuery);
  const renderRow = (secret: SecretInfo, selected: string | number | null) => {
    const isSelected = selected === `secret:${secret.name}`;
    return html`
      <div
        class="row ${isSelected ? "selected" : ""}"
        @click=${() => host.select("secret", secret.name)}
      >
        <div class="row-main">
          <span class="row-name">${secret.name}</span>
          <span class="row-meta">
            ${secret.account || "no account"} ·
            ${host.secretInUse(secret.name) ? "in use" : "write-only"}
          </span>
        </div>
        <button
          type="button"
          class="del"
          title="delete secret"
          @click=${(e: Event) => {
            e.stopPropagation();
            void host.deleteSecret(secret.name);
          }}
        >
          ×
        </button>
      </div>
    `;
  };
  return renderPanel(host, {
    id: "secrets",
    kind: "secret",
    title: "Secrets",
    count: secrets.length,
    addTitle: "new secret",
    filter: html`
      <input
        type="search"
        data-filter="secrets"
        placeholder="filter name, account…"
        .value=${host._secretQuery}
        @input=${(e: Event) => host.setSecretQuery((e.target as HTMLInputElement).value)}
      />
    `,
    body: secrets.length
      ? html`<virtual-list
          data-panel="secrets"
          .items=${secrets}
          .rowHeight=${56}
          .selectedKey=${host.selectedKey("secret")}
          .resetKey=${`${host._secretQuery}|${secrets.length}`}
          .renderItem=${renderRow}
        ></virtual-list>`
      : html`<div class="empty">${emptyHint(host._secretQuery)}</div>`,
  });
}

export function renderAPIsPanel(host: ConnectionsWorkspaceHost): TemplateResult {
  const apis = filterAPIs(host._apis, host._apiQuery);
  const connectionCount = (apiId: number) =>
    host._connections.filter((connection) => connection.api_id === apiId).length;
  const renderRow = (api: API, selected: string | number | null) => {
    const isSelected = selected === `api:${api.id}`;
    return html`
      <div class="row ${isSelected ? "selected" : ""}" @click=${() => host.select("api", api.id)}>
        <div class="row-main">
          <span class="row-name">${api.name || `${api.protocol} API`}</span>
          <span class="row-meta">
            ${api.protocol} · #${api.id} · ${api.connection || "configured endpoint"} ·
            ${connectionCount(api.id)} connection(s)
          </span>
        </div>
        <button
          type="button"
          class="del"
          title="delete API"
          @click=${(e: Event) => {
            e.stopPropagation();
            void host.deleteAPI(api.id);
          }}
        >
          ×
        </button>
      </div>
    `;
  };
  return renderPanel(host, {
    id: "apis",
    kind: "api",
    title: "APIs",
    count: apis.length,
    addTitle: "new API",
    filter: html`
      <input
        type="search"
        data-filter="apis"
        placeholder="filter name, protocol, base URL…"
        .value=${host._apiQuery}
        @input=${(e: Event) => host.setAPIQuery((e.target as HTMLInputElement).value)}
      />
    `,
    body: apis.length
      ? html`<virtual-list
          data-panel="apis"
          .items=${apis}
          .rowHeight=${56}
          .selectedKey=${host.selectedKey("api")}
          .resetKey=${`${host._apiQuery}|${apis.length}`}
          .renderItem=${renderRow}
        ></virtual-list>`
      : html`<div class="empty">${emptyHint(host._apiQuery)}</div>`,
  });
}

export function renderConnectionsPanel(host: ConnectionsWorkspaceHost): TemplateResult {
  const list = filterConnections(
    host._connections,
    host._connectionQuery,
    host._connectionTypeFilter,
    (id) => host.apiLabel(id),
  );
  const hasFilter = !!host._connectionQuery.trim() || !!host._connectionTypeFilter;
  const renderRow = (connection: Connection, selected: string | number | null) => {
    const isSelected = selected === `connection:${connection.id}`;
    const roles = assignedDefaultRoles(connection, host._profileDefaults);
    const roleTitles = roles.map(profileDefaultLabel).join(", ");
    const defaultsTitle = roles.length
      ? `profile defaults: ${roleTitles}`
      : "set profile default";
    const menuOpen = host._defaultMenu?.connectionId === connection.id;
    return html`
      <div
        class="row ${isSelected ? "selected" : ""}"
        @click=${() => host.select("connection", connection.id)}
      >
        <div class="row-main">
          <span class="row-name">${connection.name}</span>
          <span class="row-meta">${host.apiLabel(connection.api_id)} · ${connection.config?.model || "no model"}</span>
        </div>
        ${typeBadge(connection.type)}
        ${roles.length
          ? html`<span class="badge default" title=${defaultsTitle}>default</span>`
          : null}
        <button
          type="button"
          class="star"
          title=${defaultsTitle}
          aria-haspopup="dialog"
          aria-expanded=${menuOpen ? "true" : "false"}
          @click=${(e: Event) => {
            e.stopPropagation();
            host.openDefaultMenu(connection.id, e.currentTarget as HTMLElement);
          }}
        >
          ${roles.length ? "★" : "☆"}
        </button>
        <button
          type="button"
          class="copy"
          title="copy"
          @click=${(e: Event) => {
            e.stopPropagation();
            void host.copyConnection(connection);
          }}
        >
          copy
        </button>
        <button
          type="button"
          class="del"
          title="delete"
          @click=${(e: Event) => {
            e.stopPropagation();
            void host.deleteConnection(connection.id);
          }}
        >
          ×
        </button>
      </div>
    `;
  };
  return renderPanel(host, {
    id: "connections",
    kind: "connection",
    title: "Connections",
    count: list.length,
    addTitle: "new connection",
    filter: html`
      <input
        type="search"
        data-filter="connections"
        placeholder="filter name, type, model…"
        .value=${host._connectionQuery}
        @input=${(e: Event) => host.setConnectionQuery((e.target as HTMLInputElement).value)}
      />
      <select
        data-filter="connection-type"
        title="connection type"
        .value=${host._connectionTypeFilter}
        @change=${(e: Event) =>
          host.setConnectionTypeFilter((e.target as HTMLSelectElement).value)}
      >
        <option value="">all connection types</option>
        ${CONNECTION_TYPES.map(
          (type) => html`<option value=${type}>${type.replace("_", " ")}</option>`,
        )}
      </select>
    `,
    body: list.length
      ? html`<virtual-list
          data-panel="connections"
          .items=${list}
          .rowHeight=${60}
          .selectedKey=${host.selectedKey("connection")}
          .resetKey=${`${host._connectionQuery}|${host._connectionTypeFilter}|${list.length}`}
          .renderItem=${renderRow}
        ></virtual-list>`
      : html`<div class="empty">${hasFilter ? "no matches" : "none yet"}</div>`,
  });
}

/**
 * One screen-level quick set for the four profile defaults. The owner keeps
 * the anchor so a row that scrolls out of the virtual window cannot leave a
 * floating panel behind; each role writes only its own sparse patch.
 */
export function renderDefaultMenu(host: ConnectionsWorkspaceHost): TemplateResult {
  const menu = host._defaultMenu;
  const connection = menu
    ? host._connections.find((item) => item.id === menu.connectionId)
    : undefined;
  const capable = connection ? connectionDefaultRoles(connection) : [];
  return html`
    <ui-popover
      .open=${connection !== undefined}
      .anchor=${menu?.anchor ?? null}
      placement="bottom-end"
      label="profile defaults"
      @popover-close=${() => host.closeDefaultMenu()}
    >
      ${connection
        ? html`
            <div class="default-menu">
              <strong class="default-menu-title">${connection.name}</strong>
              <span class="default-menu-hint">profile defaults</span>
              ${DEFAULT_ROLE_ORDER.map((need) => {
                const enabled = capable.includes(need);
                const checked = host._profileDefaults[need] === connection.id;
                return html`
                  <label class="default-role ${enabled ? "" : "disabled"}">
                    <input
                      type="checkbox"
                      data-default-role=${need}
                      .checked=${checked}
                      ?disabled=${!enabled}
                      @change=${() => {
                        if (!enabled) return;
                        void host.setProfileDefault(need, checked ? 0 : connection.id);
                      }}
                    />
                    <span>${profileDefaultLabel(need)}</span>
                  </label>
                `;
              })}
            </div>
          `
        : null}
    </ui-popover>
  `;
}

export function renderSecretForm(host: SecretEditorHost, name: string | null) {
  const account = name ? host._secrets.find((s) => s.name === name)?.account ?? "" : "";
  return renderEditorShell(
    name ? `Secret: ${name}` : "New secret",
    {
      body: html`
        <div class="form-grid">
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
          <div class="full hint">The stored value is never returned by the server.</div>
        </div>
      `,
      footer: html`
        <button type="submit">${name ? "update value" : "create secret"}</button>
        ${name ? html`<button type="button" @click=${() => void host.deleteSecret(name)}>delete</button>` : null}
      `,
      submit: (e: Event) => host.saveSecret(e, name),
    },
    renderEditorStatus(host),
  );
}
