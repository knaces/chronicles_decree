// Worker-scoped base fixtures (ui-foundation.md Phase 0, I-33/I-34): one real
// Go server per worker with its own fresh data dir, seeded from immutable
// templates. Every worker proves isolation through its own seeded rows.
import { test as base, expect } from "@playwright/test";
import type { WorkerInfo } from "@playwright/test";
import { dataDirFor, portFor, serverUrlFor } from "../workers/ports";
import { joinUi, normalizeUiBase, uiIdFromBase } from "./config";
import { layoutShellValue, loadStates } from "./states";
import type { LayoutShellValue, StateRow } from "./states";

export interface E2EServer {
  readonly index: number;
  readonly port: number;
  readonly url: string;
  readonly dataDir: string;
  readonly uiBase: string;
  /** This worker's `layout/shell.wide.left`, seeded and readable only here. */
  readonly expectedLayoutLeft: number;
  /** Absolute URL for a path relative to the UI base; never a bare base. */
  uiUrl(path?: string): string;
}

interface Seed {
  server: E2EServer;
  chatId: string;
}

interface WorkerFixtures {
  seed: Seed;
  server: E2EServer;
  chatId: string;
}

interface TestFixtures {}

const HEALTH_TIMEOUT_MS = 120_000;
const JSON_HEADERS = { "content-type": "application/json" };

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function bodyOrThrow(res: Response, what: string): Promise<unknown> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${text}`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${what}: response is not JSON: ${text.slice(0, 200)}`);
  }
}

async function getJson(url: string, what: string): Promise<unknown> {
  return bodyOrThrow(await fetch(url), what);
}

async function postJson(url: string, payload: unknown, what: string): Promise<unknown> {
  return bodyOrThrow(
    await fetch(url, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    }),
    what,
  );
}

async function waitForHealth(url: string): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.status === 200) return;
    } catch {
      // server not listening yet
    }
    await pause(250);
  }
  throw new Error(`e2e: ${url}/healthz did not answer within ${HEALTH_TIMEOUT_MS}ms`);
}

async function setupProfile(url: string, index: number): Promise<void> {
  const setup = await fetch(`${url}/auth/setup`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ username: `e2e-w${index}`, password: "", mode: "single" }),
  });
  if (setup.status !== 409 && !setup.ok) {
    throw new Error(`auth setup: HTTP ${setup.status} ${await setup.text()}`);
  }

  const imported = await postJson(
    `${url}/profile/defaults/import`,
    { universes: ["*"], characters: ["*"], mode: "skip" },
    "defaults import",
  );
  const marker = isRecord(imported) ? imported.universes : undefined;
  if (!isRecord(marker)) {
    throw new Error(`defaults import: response has no universes marker (${JSON.stringify(imported)})`);
  }
  const total = ["added", "updated", "overwritten", "renamed", "skipped", "duplicate"].reduce(
    (sum, key) => sum + Number(marker[key] ?? 0),
    0,
  );
  if (total === 0) {
    throw new Error("defaults import: the universes marker reports no entries; is -universe-root empty?");
  }
}

async function createFixtureChat(url: string): Promise<string> {
  const listed = await getJson(`${url}/universes`, "universe list");
  const universes = isRecord(listed) && Array.isArray(listed.universes) ? listed.universes : [];
  const first = universes[0];
  const name = isRecord(first) && typeof first.name === "string" ? first.name : "";
  if (!name) throw new Error("universes: no universe available to open a fixture chat");

  const created = await postJson(`${url}/chats`, { universe: name }, "create chat");
  const id = isRecord(created) ? created.id : undefined;
  const chatId = typeof id === "number" || typeof id === "string" ? String(id) : "";
  if (!chatId) throw new Error(`create chat: response has no id (${JSON.stringify(created)})`);
  return chatId;
}

async function putRow(url: string, uiId: string, row: StateRow): Promise<void> {
  const address = `${url}/ui-state/${encodeURIComponent(uiId)}/${row.namespace}/${row.key}?scope=ui`;
  await bodyOrThrow(
    await fetch(address, {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({ revision: 0, value: row.value, overwrite: true }),
    }),
    `ui-state ${row.namespace}/${row.key}`,
  );
}

/**
 * Template rows with this worker's `layout/shell` substituted. The template
 * owns the shape; only `wide.left` carries the per-worker isolation marker.
 */
function seedRows(layout: LayoutShellValue): StateRow[] {
  let replaced = false;
  const rows = loadStates().map((row) => {
    if (row.namespace !== "layout" || row.key !== "shell") return row;
    replaced = true;
    return { ...row, value: layout };
  });
  if (!replaced) throw new Error("e2e states: templates/states.json has no layout/shell row");
  return rows;
}

async function setupWorker(workerInfo: WorkerInfo): Promise<Seed> {
  const index = workerInfo.workerIndex;
  const port = portFor(index);
  const url = serverUrlFor(index);
  const dataDir = dataDirFor(index);
  const uiBase = normalizeUiBase();
  const uiId = uiIdFromBase(uiBase);

  await waitForHealth(url);
  await setupProfile(url, index);
  const chatId = await createFixtureChat(url);
  const layout = layoutShellValue(index);
  const rows = seedRows(layout);
  for (const row of rows) {
    await putRow(url, uiId, row);
  }

  const server: E2EServer = {
    index,
    port,
    url,
    dataDir,
    uiBase,
    expectedLayoutLeft: layout.wide.left,
    uiUrl: (path = "") => joinUi(url, uiBase, path),
  };
  console.log(
    `[e2e] w${index} seeded ${url} data=${dataDir} ui=${uiBase} chat=${chatId} ` +
      `rows=${rows.length} layoutLeft=${layout.wide.left}`,
  );
  return { server, chatId };
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  seed: [
    async ({}, use, workerInfo) => {
      await use(await setupWorker(workerInfo));
    },
    { scope: "worker" },
  ],
  server: [
    async ({ seed }, use) => {
      await use(seed.server);
    },
    { scope: "worker" },
  ],
  chatId: [
    async ({ seed }, use) => {
      await use(seed.chatId);
    },
    { scope: "worker" },
  ],
});

export { expect };
