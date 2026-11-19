// Nav + secret editor for the connections settings screen. The screen
// owns state and persistence; these render-only helpers keep the controller
// focused on selection/loading.
import { html } from "lit";
import type { API, Connection, SecretInfo } from "../api/types";

export type ConnectionSelection =
  | { kind: "secret"; name: string | null }
  | { kind: "api"; id: number | null }
  | { kind: "connection"; id: number | null };

export interface ConnectionEditorHost {
  _secrets: SecretInfo[];
  _apis: API[];
  _connections: Connection[];
  isSelected(kind: ConnectionSelection["kind"], key: string | number | null): boolean;
  select(kind: ConnectionSelection["kind"], key: string | number | null): void;
  secretInUse(name: string): boolean;
  apiLabel(id: number): string;
  deleteSecret(name: string): Promise<void>;
  deleteAPI(id: number): Promise<void>;
  deleteConnection(id: number): Promise<void>;
  copyConnection(c: Connection): Promise<void>;
  saveSecret(e: Event, existing: string | null): Promise<void>;
}

export function renderConnectionNav(host: ConnectionEditorHost, selection: ConnectionSelection | null) {
    const item = (
      kind: ConnectionSelection["kind"],
      key: string | number,
      title: string,
      meta: string,
      onDelete: () => void,
      onCopy?: () => void,
    ) => html`
      <div class="row">
        <button
          class="item ${host.isSelected(kind, key) ? "selected" : ""}"
          @click=${() => host.select(kind, key)}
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
            <button title="new secret" @click=${() => host.select("secret", null)}>+</button>
          </div>
          ${host._secrets.length
            ? host._secrets.map((s) =>
                item(
                  "secret",
                  s.name,
                  s.account ? `${s.name} (${s.account})` : s.name,
                  host.secretInUse(s.name) ? "in use" : "write-only value",
                  () => void host.deleteSecret(s.name),
                ),
              )
            : html`<span class="hint">none yet</span>`}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>APIs</strong>
            <button title="new API" @click=${() => host.select("api", null)}>+</button>
          </div>
          ${host._apis.length
            ? host._apis.map((a) =>
                item("api", a.id, `${a.name || a.protocol} #${a.id}`, `${a.protocol} · ${a.type} · ${a.connection || "configured endpoint"}`, () => void host.deleteAPI(a.id),
                ),
              )
            : html`<span class="hint">none yet</span>`}
        </div>

        <div class="group">
          <div class="group-head">
            <strong>Connections</strong>
            <button title="new connection" @click=${() => host.select("connection", null)}>+</button>
          </div>
          ${host._connections.length
            ? host._connections.map((c) =>
                item(
                  "connection",
                  c.id,
                  c.name,
                  `${host.apiLabel(c.api_id)}  |  ${c.config?.model || "no model"}`,
                  () => void host.deleteConnection(c.id),
                  () => void host.copyConnection(c),
                ),
              )
            : html`<span class="hint">none yet</span>`}
        </div>
      </nav>
    `;
  }


export function renderSecretForm(host: ConnectionEditorHost, name: string | null) {
    const account = name ? host._secrets.find((s) => s.name === name)?.account ?? "" : "";
    return html`
      <h3>${name ? `Secret: ${name}` : "New secret"}</h3>
      <form class="grid" @submit=${(e: Event) => host.saveSecret(e, name)}>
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
          ${name ? html`<button type="button" @click=${() => void host.deleteSecret(name)}>delete</button>` : null}
          <span class="hint">The stored value is never returned by the server.</span>
        </div>
      </form>
    `;
  }
