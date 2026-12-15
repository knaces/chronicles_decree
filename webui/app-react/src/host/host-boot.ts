// Boot order for the React host (ui-state-store.md 13.3). Every step is
// fail-soft except the version mismatch, which renders a blocking gate and
// halts with a named error. Reads never write: a UI with no rows boots against
// its defaults and issues zero PUT requests -- the one exception is the
// once-ever rail seed (P5.1b, `shell/tabs/seed.ts`) after the batch read, and it
// writes only when the row carries no `seeded` marker. The popout tab seed
// (P5.5, `seedPopoutTab`) writes no row at all: the instance tab store is
// session memory (`surfaces/instance-tab.ts`).
//
// Dependency-injected fetch/document/history/href/mount so the whole flow is
// testable in node; the zero-arg form uses globalThis.

import { UIStateClient } from "./ui-state-client";
import type { FetchLike, Row } from "./ui-state-client";
import {
  clearMirrorIfProfileChanged,
  defaultMirrorStorage,
} from "./ui-state-mirror";
import { CATALOG, catalogRows } from "./ui-state-catalog";
import { createRowStore } from "./ui-state-row";
import type { RowStore } from "./ui-state-row";
import { popoutKey } from "./popouts";
import { HostSync } from "./sync";
import { chatIdFromPath, chatSettingsTab, isChatId, normalizeLegacyRoute, windowKindFromPath } from "./url";
import { resolveUiId } from "./uiid";
import { seedRailTabs } from "../shell/tabs/seed";
import { surfaceInstanceKey } from "../surfaces/instances";
import { setTab } from "../surfaces/instance-tab";
import "../surfaces/index"; // the table must be seeded before a key is built

export interface HostEnv {
  baseUrl?: string;
  fetch?: FetchLike;
  href?: string;
  mount?: (context: HostContext) => void;
  document?: {
    getElementById(id: string): { innerHTML: string; querySelector(selector: string): unknown } | null;
  };
  history?: { replaceState(data: unknown, unused: string, url?: string): void };
  assign?: (url: string) => void;
  /** The popout document's lifecycle target; defaults to the real global. */
  events?: { addEventListener(type: string, listener: () => void): void };
}

export interface HostContext {
  uiId: string;
  client: UIStateClient;
  rows: Map<string, RowStore>;
  sync: HostSync;
  profileName: string;
  chatId: string | null;
  read(): Promise<void>;
}

/** Raised after the version gate is rendered so main.ts can log one line. */
export class HostBootHalted extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostBootHalted";
  }
}

type HostDocument = NonNullable<HostEnv["document"]>;

type HostHistory = NonNullable<HostEnv["history"]>;

type FetchResponse = { ok: boolean; status: number; json(): Promise<unknown> };

type BootInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  cache?: string;
};

type BootFetch = (url: string, init?: BootInit) => Promise<FetchResponse>;

interface UiMetadata {
  name?: string;
  version?: string;
  apiVersion?: number;
}

interface Globals {
  fetch?: BootFetch;
  document?: HostDocument;
  history?: HostHistory;
  location?: { href: string };
}

const globals = globalThis as unknown as Globals;

function defaultBootFetch(): BootFetch {
  const fetchFn = globals.fetch;
  if (typeof fetchFn !== "function") throw new Error("host: fetch is unavailable");
  return fetchFn.bind(globalThis) as BootFetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function parseHref(href: string): URL | null {
  try {
    return new URL(href, "http://localhost");
  } catch {
    return null;
  }
}

function rowKey(namespace: string, key: string, scope: string): string {
  return `${namespace}/${key}@${scope}`;
}

async function readMetadata(fetchFn: BootFetch, uiId: string): Promise<UiMetadata | null> {
  try {
    const res = await fetchFn(`/${encodeURIComponent(uiId)}/ui.json`, { cache: "no-cache" });
    if (!res.ok) return null;
    const body = await res.json();
    if (!isRecord(body)) return null;
    const metadata: UiMetadata = {};
    if (typeof body.name === "string") metadata.name = body.name;
    if (typeof body.version === "string") metadata.version = body.version;
    if (typeof body.apiVersion === "number") metadata.apiVersion = body.apiVersion;
    if (metadata.name === undefined && metadata.version === undefined && metadata.apiVersion === undefined) {
      return null;
    }
    return metadata;
  } catch {
    // Metadata is cosmetic; a broken ui.json never hides the folder.
    return null;
  }
}

function renderVersionGate(
  document: HostDocument | undefined,
  uiId: string,
  metadata: UiMetadata,
  serverVersion: string,
): void {
  const root = document?.getElementById("root");
  if (!root) return;
  const name = metadata.name ?? uiId;
  const apiVersion = String(metadata.apiVersion ?? "");
  const uiVersion = metadata.version ? `${metadata.version} (api ${apiVersion})` : `api ${apiVersion}`;
  root.innerHTML =
    `<div data-ui-gate="version" data-ui-version="${escapeHtml(apiVersion)}"` +
    ` style="font-family: system-ui, sans-serif; padding: 2rem; max-width: 40rem;">` +
    `<h1 style="margin: 0 0 0.5rem;">${escapeHtml(name)}</h1>` +
    `<p style="margin: 0 0 0.5rem;">This UI targets ${escapeHtml(uiVersion)}; the server` +
    ` speaks ${escapeHtml(serverVersion)}.</p>` +
    `<p style="margin: 0;"><button type="button" onclick="location.reload()">Reload</button>` +
    ` <a href="/">Open default UI</a></p>` +
    `</div>`;
}

async function checkVersion(
  fetchFn: BootFetch,
  document: HostDocument | undefined,
  uiId: string,
  metadata: UiMetadata,
): Promise<void> {
  if (typeof metadata.apiVersion !== "number") return;
  let serverApiVersion: number | undefined;
  let serverVersion = "unknown";
  try {
    const res = await fetchFn("/ui-version", { cache: "no-cache" });
    if (!res.ok) throw new Error(`ui-version returned ${res.status}`);
    const body = await res.json();
    if (!isRecord(body)) throw new Error("ui-version returned a non-object body");
    if (typeof body.apiVersion === "number") serverApiVersion = body.apiVersion;
    if (typeof body.version === "string") serverVersion = body.version;
  } catch (err) {
    // A handshake network failure must not turn a working UI into a broken one.
    console.warn("host: version handshake failed", err);
    return;
  }
  if (serverApiVersion === undefined || serverApiVersion === metadata.apiVersion) return;
  renderVersionGate(document, uiId, metadata, serverVersion);
  throw new HostBootHalted(
    `host: ${uiId} targets api ${metadata.apiVersion} but the server speaks ${serverApiVersion}`,
  );
}

function renderHostShell(
  document: HostDocument | undefined,
  uiId: string,
  metadata: UiMetadata | null,
): void {
  const root = document?.getElementById("root");
  if (!root) return;
  const name = metadata?.name ? `${metadata.name} (${uiId})` : uiId;
  root.innerHTML =
    `<div data-ui-surface="host" style="font-family: system-ui, sans-serif; padding: 2rem;">` +
    `<h1 style="margin: 0 0 0.5rem;">${escapeHtml(name)}</h1>` +
    `<p style="margin: 0;">host scaffold ready</p>` +
    `</div>`;
}

function catalogSelect(): Record<string, string[]> {
  const select: Record<string, string[]> = {};
  for (const row of CATALOG) {
    const keys = select[row.namespace];
    if (keys) keys.push(row.key);
    else select[row.namespace] = [row.key];
  }
  return select;
}

/**
 * A popout document announces its own close (`POPOUT_CLOSED`) so the master can
 * restore the host the surface came from with one `{host}` patch plus
 * `tabs.open` (ui-remaining-surfaces.md 8.3). The key is rebuilt with the same
 * `popoutKey` the master opened, from this document's own path and search
 * (`?chat`, `?tab`, `?turn` -- R-1); a bfcache restore that hides twice is not a
 * second restore, because the master only re-hosts a key whose host is still
 * `popout`.
 */
function installPopoutClosedEmitter(env: HostEnv, sync: HostSync, url: URL, uiId: string): void {
  const kind = windowKindFromPath(url.pathname, uiId);
  if (kind === null) return;
  const target =
    env.events ?? (typeof globalThis.addEventListener === "function" ? globalThis : undefined);
  if (!target) return;
  const key = popoutKey({
    kind,
    chatId: url.searchParams.get("chat") ?? undefined,
    tab: url.searchParams.get("tab") ?? undefined,
    turn: url.searchParams.get("turn") ?? undefined,
  });
  target.addEventListener("pagehide", () => sync.publishPopoutClosed(key));
}

/**
 * A popout document seeds the instance tab store from its own `?tab=` (D-5a-1),
 * so the body reads one source in both hosts: the master wrote the tab through
 * `openSurface` before the popout opened, and this document restates it from the
 * URL through the same instance grammar and the same normalizer
 * (`chatSettingsTab`). Only a tab-bearing kind does this, and the key's chat
 * scope is the `?chat=` the popout pinned -- `chatIdFromPath` answers null here
 * because a popout path is `/window/<kind>`, not `/chat/<id>`.
 */
function seedPopoutTab(url: URL, uiId: string): void {
  if (windowKindFromPath(url.pathname, uiId) !== "chat-settings") return;
  const chat = url.searchParams.get("chat");
  if (chat === null || !isChatId(chat)) return;
  const key = surfaceInstanceKey({ kind: "chat-settings", chatId: chat });
  setTab(key, chatSettingsTab(url.searchParams.get("tab")));
}

export async function bootstrapHost(env: HostEnv = {}): Promise<HostContext> {
  const fetchFn = env.fetch ?? defaultBootFetch();
  const document = env.document ?? globals.document;
  const history = env.history ?? globals.history;
  const href = env.href ?? globals.location?.href ?? "/";

  // 1. Identity: the static host segment, bound exactly once.
  const baseUrl = env.baseUrl ?? import.meta.env?.BASE_URL ?? "/";
  const uiId = resolveUiId(baseUrl);

  // 2. Metadata, then 3. the apiVersion handshake when the UI declares one.
  const metadata = await readMetadata(fetchFn, uiId);
  if (metadata) await checkVersion(fetchFn, document, uiId, metadata);

  // 4. Legacy query routes are normalized once, before routing.
  let current = parseHref(href);
  if (current) {
    const next = normalizeLegacyRoute(current, uiId);
    if (next !== null) {
      history?.replaceState(null, "", next);
      current = parseHref(next) ?? current;
    }
  }
  const pathname = current?.pathname ?? "/";
  const chatId = chatIdFromPath(pathname, uiId);

  // 5. Profile name only. user.config.ui / user.config.layout are NOT read or
  // written here: that migration is preview-only and lands with Phase 3.
  let profileName = "";
  try {
    const res = await fetchFn("/user");
    if (res.ok) {
      const body = await res.json();
      if (isRecord(body) && typeof body.name === "string") profileName = body.name;
    }
  } catch (err) {
    console.warn("host: profile read failed", err);
  }

  // 6. Cross-account hygiene before any store reads its mirror.
  clearMirrorIfProfileChanged(defaultMirrorStorage(), profileName);

  const client = new UIStateClient({ uiId, fetch: env.fetch });

  // 7. One store per catalog row, rehydrated synchronously before paint.
  const rows = new Map<string, RowStore>();
  for (const row of catalogRows()) {
    const store = createRowStore({
      uiId,
      namespace: row.namespace,
      key: row.key,
      scope: row.scope,
      client,
      profileName,
    });
    store.rehydrate();
    rows.set(rowKey(row.namespace, row.key, row.scope), store);
  }

  const select = catalogSelect();
  const scopes = chatId === null ? ["ui"] : ["ui", `chat:${chatId}`];

  // 8. Render the host shell, then hand off to the mounted app.
  renderHostShell(document, uiId, metadata);

  async function read(): Promise<void> {
    try {
      const result = await client.read({ scopes, select });
      for (const row of result.rows) {
        const store = rows.get(rowKey(row.namespace, row.key, row.scope));
        if (!store) continue;
        // A pending mirror row keeps its local value until its write resolves
        // (section 13.4); the server row otherwise wins.
        if (store.getState().pending) continue;
        store.applyRemote(row);
      }
    } catch (err) {
      // Offline boot keeps the mirror and renders; it never blocks the mount.
      console.warn("host: ui state read failed", err);
    }
  }

  const sync = new HostSync({ uiId });

  // A popout document reports its own close (R2.2); the master's manager turns
  // the message into one `{host}` patch plus `tabs.open`.
  if (current) installPopoutClosedEmitter(env, sync, current, uiId);
  // ...and restates its active tab in the instance tab store (D-5a-1).
  if (current) seedPopoutTab(current, uiId);

  const context: HostContext = {
    uiId,
    client,
    rows,
    sync,
    profileName,
    chatId,
    read,
  };

  env.mount?.(context);

  // 9. Batch read for the boot scopes.
  await read();

  // 10. The once-ever rail seed (P5.1b). It runs after the read so it can tell an
  // absent row from a row the user already emptied, and it writes nothing on the
  // landing route: a chat-scoped rail tab cannot be keyed without a chat.
  const railsStore = rows.get(rowKey("tabs", "rails", "ui"));
  if (railsStore && chatId !== null) {
    // A persisted in-app window already owns its surface instance: seeding the
    // default rail tab for the same key too would render a second body in the
    // rail. A popout keeps its rail slot (placeholder), so only "window" host
    // keys are excluded.
    const windowKeys = new Set<string>();
    const registryValue = rows.get(rowKey("windows", "registry", "ui"))?.getState().value;
    if (isRecord(registryValue) && Array.isArray(registryValue.open)) {
      const hostMap = isRecord(registryValue.host) ? registryValue.host : {};
      for (const key of registryValue.open) {
        if (typeof key === "string" && (hostMap[key] ?? "window") === "window") {
          windowKeys.add(key);
        }
      }
    }
    seedRailTabs({ store: railsStore, chatId, excludeKeys: windowKeys });
  }

  // 10. Cross-window hint: re-read exactly the changed row, never trust a body.
  sync.subscribe((message) => {
    if (message.type !== "UI_STATE_CHANGED") return;
    if (message.uiId !== uiId) return;
    const store: RowStore | undefined = rows.get(
      rowKey(message.namespace, message.key, message.scope),
    );
    if (!store) return;
    void client
      .get(message.namespace, message.key, message.scope)
      .then((row: Row | undefined) => store.applyRemote(row))
      .catch((err) => console.warn("host: ui state re-read failed", err));
  });

  return context;
}
